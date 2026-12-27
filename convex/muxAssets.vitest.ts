/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";

const KEY = "videos/example/cut.mp4";

const mux = vi.hoisted(() => {
  class NotFoundError extends Error {}
  return {
    NotFoundError,
    clients: 0,
    deleted: [] as string[],
    deleteError: null as Error | null,
    passthroughs: [] as string[],
    // Runs while Mux is making the asset: what happens to the video meanwhile.
    duringCreate: null as (() => Promise<unknown>) | null,
  };
});

vi.mock("@mux/mux-node", () => ({
  default: class {
    static NotFoundError = mux.NotFoundError;
    constructor() {
      mux.clients += 1;
    }
    webhooks = { verifySignature: () => {} };
    video = {
      assets: {
        create: async ({ passthrough }: { passthrough: string }) => {
          mux.passthroughs.push(passthrough);
          await mux.duringCreate?.();
          return { id: `asset-${mux.passthroughs.length}` };
        },
        delete: async (assetId: string) => {
          if (mux.deleteError) throw mux.deleteError;
          mux.deleted.push(assetId);
        },
      },
    };
  },
}));

vi.mock("./s3", () => ({
  BUCKET_NAME: "videos",
  getS3Client: () => ({
    send: async ({ constructor }: { constructor: { name: string } }) =>
      constructor.name === "HeadObjectCommand"
        ? { ContentLength: 10, ContentType: "video/mp4" }
        : {},
  }),
}));
vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: async () => "https://s3.test/cut.mp4",
}));

const modules = import.meta.glob("./**/*.ts");

beforeEach(() => {
  mux.clients = 0;
  mux.deleted.length = 0;
  mux.deleteError = null;
  mux.passthroughs.length = 0;
  mux.duringCreate = null;
  vi.useFakeTimers();
  for (const name of ["log", "warn", "error"] as const) {
    vi.spyOn(console, name).mockImplementation(() => {});
  }
  for (const name of ["MUX_TOKEN_ID", "MUX_TOKEN_SECRET", "MUX_WEBHOOK_SECRET"]) {
    vi.stubEnv(name, "test");
  }
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function seed(fields: Partial<Doc<"videos">>) {
  const t = convexTest(schema, modules);
  const seeded = await t.run(async (ctx) => {
    const teamId = await ctx.db.insert("teams", {
      name: "Garden",
      slug: "garden",
      ownerClerkId: "owner",
      plan: "basic",
      compPlan: "basic",
    });
    await ctx.db.insert("teamMembers", {
      teamId,
      userClerkId: "owner",
      userEmail: "owner@example.com",
      userName: "Owner",
      role: "owner",
    });
    const projectId = await ctx.db.insert("projects", { teamId, name: "Campaign" });
    const videoId = await ctx.db.insert("videos", {
      projectId,
      uploadedByClerkId: "owner",
      uploaderName: "Owner",
      title: "Cut",
      visibility: "private",
      publicId: "cut",
      status: "uploading",
      workflowStatus: "review",
      s3Key: KEY,
      fileSize: 10,
      contentType: "video/mp4",
      ...fields,
    });
    return { teamId, projectId, videoId };
  });
  return {
    ...seeded,
    t,
    owner: t.withIdentity({ subject: "owner" }),
    video: () => t.run((ctx) => ctx.db.get(seeded.videoId)),
    process: () =>
      t
        .withIdentity({ subject: "owner" })
        .action(api.videoActions.markUploadComplete, { videoId: seeded.videoId }),
    settle: () => t.finishAllScheduledFunctions(() => vi.runAllTimers()),
    created: (assetId: string, passthrough: string) =>
      t.action(internal.muxActions.processWebhook, {
        signature: "signed",
        rawBody: JSON.stringify({
          type: "video.asset.created",
          data: { id: assetId, passthrough },
        }),
      }),
    deletions: () =>
      t.run(async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect())
          .filter((job) => job.name.includes("deleteAsset"))
          .map((job) => job.args[0]),
      ),
  };
}
type Seeded = Awaited<ReturnType<typeof seed>>;

const lettingGo: [string, Partial<Doc<"videos">>, (seeded: Seeded) => Promise<unknown>][] = [
  [
    "deleting the video",
    { status: "ready" },
    ({ owner, videoId }) => owner.mutation(api.videos.remove, { videoId }),
  ],
  [
    "deleting its versions",
    { status: "ready" },
    ({ owner, videoId }) => owner.mutation(api.videos.removeStack, { videoId }),
  ],
  [
    "deleting its folder",
    { status: "ready" },
    ({ owner, projectId }) => owner.mutation(api.projects.remove, { projectId }),
  ],
  [
    "deleting its team",
    { status: "ready" },
    async ({ t, owner, teamId }) => {
      await t.run((ctx) => ctx.db.patch(teamId, { compPlan: undefined }));
      await owner.mutation(api.teams.deleteTeam, { teamId });
    },
  ],
  [
    "a new upload",
    { status: "failed" },
    ({ t, videoId }) =>
      t.mutation(internal.videoUploads.setUploadInfo, {
        videoId,
        s3Key: "videos/example/other.mp4",
        fileSize: 1,
        contentType: "video/mp4",
      }),
  ],
  [
    "a new processing attempt",
    { status: "failed" },
    ({ t, videoId }) => t.mutation(internal.videoProcessing.markAsProcessing, { videoId }),
  ],
];

test.each(lettingGo)("%s deletes the asset at Mux", async (_name, fields, act) => {
  const seeded = await seed({ ...fields, muxAssetId: "asset" });
  await act(seeded);
  await seeded.settle();
  expect(mux.deleted).toEqual(["asset"]);
});

test.each(lettingGo)("%s without an asset never asks Mux", async (_name, fields, act) => {
  vi.stubEnv("MUX_TOKEN_ID", undefined);
  const seeded = await seed(fields);
  await act(seeded);
  await seeded.settle();
  expect(await seeded.deletions()).toEqual([]);
  expect(mux.clients).toBe(0);
});

test("a failed asset deletion is tried again, and an asset already gone is a success", async () => {
  const { t, deletions } = await seed({});
  mux.deleteError = new Error("503");
  await t.action(internal.muxActions.deleteAsset, { assetId: "asset" });
  expect(await deletions()).toEqual([{ assetId: "asset", attempt: 1 }]);
  await t.action(internal.muxActions.deleteAsset, { assetId: "asset", attempt: 6 });
  mux.deleteError = new mux.NotFoundError();
  await t.action(internal.muxActions.deleteAsset, { assetId: "asset" });
  expect(await deletions()).toHaveLength(1);
});

test("an asset made for a video that was deleted meanwhile is deleted", async () => {
  const seeded = await seed({});
  mux.duringCreate = () => seeded.owner.mutation(api.videos.remove, { videoId: seeded.videoId });
  await seeded.process();
  await seeded.settle();
  expect(mux.deleted).toEqual(["asset-1"]);
});

// The submitting action stops after its claim, so nothing stores the asset id.
const claim = async ({ t, videoId }: { t: Seeded["t"]; videoId: Id<"videos"> }) =>
  `${videoId}:${await t.mutation(internal.videoProcessing.markAsProcessing, { videoId, s3Key: KEY })}`;

test("a Mux attempt whose asset id never arrives fails, and can be retried", async () => {
  const seeded = await seed({});
  const first = await claim(seeded);
  await seeded.settle();
  expect(await seeded.video()).toMatchObject({
    status: "failed",
    s3Key: KEY,
    uploadError: "Video processing didn't start. Retry processing without re-uploading.",
  });

  await seeded.process();
  expect(await seeded.video()).toMatchObject({ status: "processing", muxAssetId: "asset-1" });
  expect(mux.passthroughs[0]).not.toBe(first);
  // The wait of a confirmed attempt ends without touching it.
  await seeded.settle();
  expect((await seeded.video())?.status).toBe("processing");
});

test("an old attempt's asset and timeout don't touch a newer attempt", async () => {
  // The clock stands still, which must not give both attempts the same name.
  const seeded = await seed({});
  const { t, videoId, video, created } = seeded;
  const first = await claim(seeded);
  await t.mutation(internal.videoProcessing.markSubmissionFailed, {
    videoId,
    s3Key: KEY,
    status: "processing",
    uploadError: "Failed.",
  });
  const second = await claim(seeded);
  expect(second).not.toBe(first);

  await t.mutation(internal.videoProcessing.failUnconfirmedExternalJob, {
    videoId,
    attempt: first.split(":")[1],
  });
  await created("late-asset", first);
  expect(await video()).toMatchObject({ status: "processing" });
  expect((await video())?.muxAssetId).toBeUndefined();
  expect(await seeded.deletions()).toEqual([{ assetId: "late-asset" }]);

  await created("asset", second);
  await created("asset", second);
  expect((await video())?.muxAssetId).toBe("asset");
  await seeded.settle();
  expect(mux.deleted).toEqual(["late-asset"]);
});

test("an asset that names no video of ours is left alone", async () => {
  const { created, deletions } = await seed({ status: "processing" });
  await expect(created("foreign", "someone-elses-id")).resolves.toMatchObject({ status: 200 });
  await expect(created("foreign", "someone-elses-id:1")).resolves.toMatchObject({ status: 200 });
  expect(await deletions()).toEqual([]);
});

test("playback uses the stored playback id without asking Mux", async () => {
  const { owner, videoId } = await seed({
    status: "ready",
    muxAssetId: "asset",
    muxPlaybackId: "playback",
  });
  const session = await owner.action(api.videoActions.getPlaybackSession, { videoId });
  expect(new URL(session.url).pathname).toBe("/playback.m3u8");
  expect(session.posterUrl).toContain("/playback/");
  expect(mux.clients).toBe(0);
});

test("the server says why a video can't be downloaded", async () => {
  const { owner, videoId } = await seed({ status: "processing" });
  await expect(owner.action(api.videoActions.getDownloadUrl, { videoId })).rejects.toMatchObject({
    data: expect.stringContaining("still processing"),
  });
});
