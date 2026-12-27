/// <reference types="vite/client" />

import presenceTest from "@convex-dev/presence/test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { createVersionRecord } from "./videoStacks.testing";

const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function seed() {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  presenceTest.register(t);
  const seeded = await t.run(async (ctx) => {
    const teamId = await ctx.db.insert("teams", {
      name: "Garden",
      slug: "garden",
      ownerClerkId: "owner",
      plan: "basic",
    });
    await ctx.db.insert("teamMembers", {
      teamId,
      userClerkId: "owner",
      userEmail: "owner@example.com",
      userName: "Owner",
      role: "owner",
    });
    const projectId = await ctx.db.insert("projects", { teamId, name: "Campaign" });
    const v1 = await ctx.db.insert("videos", {
      projectId,
      uploadedByClerkId: "owner",
      uploaderName: "Owner",
      title: "Cut",
      visibility: "public",
      publicId: "cut-v1",
      status: "ready",
      workflowStatus: "review",
      s3Key: "videos/example/v1.mp4",
      bucketPlayback: {
        prefix: "review-output/example/one/",
        playlistKey: "review-output/example/one/playback.m3u8",
        posterKey: "review-output/example/one/poster.jpg",
      },
    });
    const { videoId: v2 } = await createVersionRecord(ctx, {
      sourceVideoId: v1,
      uploadedByClerkId: "owner",
      uploaderName: "Owner",
      publicId: "cut-v2",
    });
    await ctx.db.patch(v2, { status: "ready" });
    return { projectId, v1, v2 };
  });
  const insertLink = (allowDownload = false) =>
    t.run(async (ctx) => {
      const linkId = await ctx.db.insert("shareLinks", {
        videoId: seeded.v1,
        token: "link",
        createdByClerkId: "owner",
        createdByName: "Owner",
        allowDownload,
        viewCount: 0,
      });
      await insertGrant(ctx, linkId, "grant");
      return linkId;
    });
  const visibility = () =>
    t.run(async (ctx) => [
      (await ctx.db.get(seeded.v1))?.visibility,
      (await ctx.db.get(seeded.v2))?.visibility,
    ]);
  return { t, owner: t.withIdentity({ subject: "owner" }), ...seeded, insertLink, visibility };
}

type RunCtx = Parameters<Parameters<ReturnType<typeof convexTest>["run"]>[0]>[0];

function insertGrant(
  ctx: RunCtx,
  shareLinkId: Id<"shareLinks">,
  token: string,
  expiresAt = Date.now() + 60_000,
) {
  return ctx.db.insert("shareAccessGrants", {
    shareLinkId,
    token,
    createdAt: Date.now(),
    expiresAt,
  });
}

test("a link viewer can't get from the link, or the video's id, to the public link", async () => {
  // The video is public, as it can be with a link made before links turned it private.
  const { t, projectId, v1, insertLink } = await seed();
  await insertLink();

  const shared = await t.query(api.videos.getByShareGrant, { grantToken: "grant" });
  expect(shared?.allowDownload).toBe(false);
  expect(shared?.video).not.toHaveProperty("_id");
  expect(shared?.video).not.toHaveProperty("s3Key");
  await expect(
    t.action(api.videoActions.getSharedDownloadUrl, { grantToken: "grant" }),
  ).rejects.toThrow("Downloads are disabled");

  // Signed media URLs contain the video id, so assume the viewer knows it.
  for (const args of [
    { videoId: v1 },
    { videoId: v1, teamSlug: "garden" },
    { videoId: v1, projectId },
    { videoId: v1, projectId, teamSlug: "orchard" },
    { videoId: v1, projectId: "guess", teamSlug: "garden" },
  ]) {
    await expect(t.query(api.videos.getPublicIdByVideoId, args)).resolves.toBeNull();
  }
  await expect(
    t.query(api.videos.getPublicIdByVideoId, { videoId: v1, projectId, teamSlug: "garden" }),
  ).resolves.toBe("cut-v1");
});

test("creating a link turns every version's public URL off while the link plays", async () => {
  vi.stubEnv("CONVEX_SITE_URL", "https://cutroom.example.test");
  vi.stubEnv("REVIEW_MEDIA_SIGNING_KEY", "local-test-key");
  const { t, owner, v1, visibility } = await seed();
  expect(await visibility()).toEqual(["public", "public"]);

  const { token } = await owner.mutation(api.shareLinks.create, { videoId: v1 });

  expect(await visibility()).toEqual(["private", "private"]);
  for (const publicId of ["cut-v1", "cut-v2"]) {
    expect(await t.query(api.videos.getByPublicId, { publicId })).toBeNull();
    await expect(t.action(api.videoActions.getPublicDownloadUrl, { publicId })).rejects.toThrow(
      "Video not found",
    );
    expect(await t.query(api.comments.getThreadedForPublic, { publicId })).toEqual([]);
  }

  const { grantToken } = await t.mutation(api.shareLinks.issueAccessGrant, { token });
  const session = await t.action(api.videoActions.getSharedPlaybackSession, {
    grantToken: grantToken!,
  });
  expect(session.url).toContain("https://cutroom.example.test/review-media/");

  await owner.mutation(api.videos.setVisibility, { videoId: v1, visibility: "public" });
  expect(await visibility()).toEqual(["public", "public"]);
});

test.each([
  ["an expiry", "private", { expiresInDays: 7 }],
  ["a password", "private", { password: "secret" }],
  ["only the download option", "public", { allowDownload: true }],
  ["no expiry and no password", "public", { expiresInDays: null, password: null }],
] as const)(
  "updating a link with %s makes or leaves the video %s",
  async (_name, expected, changes) => {
    const { owner, insertLink, visibility } = await seed();
    await owner.mutation(api.shareLinks.update, { linkId: await insertLink(), ...changes });
    expect(await visibility()).toEqual([expected, expected]);
  },
);

test("neither made-up tokens nor other busy links use up a link's budget", async () => {
  vi.useFakeTimers();
  const { t, v2, insertLink } = await seed();
  await insertLink();
  await t.run(async (ctx) => {
    for (let link = 0; link < 6; link += 1) {
      await ctx.db.insert("shareLinks", {
        videoId: v2,
        token: `busy-${link}`,
        createdByClerkId: "owner",
        createdByName: "Owner",
        allowDownload: false,
        viewCount: 0,
      });
    }
  });
  const issue = (token: string) => t.mutation(api.shareLinks.issueAccessGrant, { token });
  for (let index = 0; index < 700; index += 1) await issue(`made-up-${index}`);
  for (let index = 0; index < 720; index += 1) {
    expect((await issue(`busy-${index % 6}`)).ok).toBe(true);
  }
  // The limit of one link still holds.
  expect((await issue("busy-0")).ok).toBe(false);
  for (let index = 0; index < 20; index += 1) {
    expect(await t.mutation(api.shareLinks.issueAccessGrant, { token: "link" })).toMatchObject({
      ok: true,
    });
  }
});

test("a new password ends every earlier grant but none issued after it", async () => {
  vi.useFakeTimers();
  const { t, owner, insertLink } = await seed();
  const linkId = await insertLink();
  await t.run(async (ctx) => {
    for (let index = 0; index < 450; index += 1) await insertGrant(ctx, linkId, `old-${index}`);
  });

  vi.advanceTimersByTime(1_000);
  await owner.mutation(api.shareLinks.update, { linkId, password: "secret" });
  expect(await t.query(api.videos.getByShareGrant, { grantToken: "grant" })).toBeNull();
  vi.advanceTimersByTime(1);
  const { grantToken } = await t.mutation(api.shareLinks.issueAccessGrant, {
    token: "link",
    password: "secret",
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);

  const left = await t.run((ctx) => ctx.db.query("shareAccessGrants").collect());
  expect(left.map((grant) => grant.token)).toEqual([grantToken]);
});

test("a link viewer is counted as watching through the grant alone", async () => {
  const { t, owner, projectId, v1, insertLink } = await seed();
  const linkId = await insertLink();
  await t.run((ctx) => insertGrant(ctx, linkId, "expired", Date.now() - 1));
  const beat = (args: { grantToken?: string; videoId?: Id<"videos"> }) =>
    t.mutation(api.videoPresence.heartbeat, { sessionId: "session", clientId: "guest", ...args });

  await beat({ grantToken: "grant" });
  await expect(
    owner.query(api.videoPresence.listProjectOnlineCounts, { projectId, videoIds: [v1] }),
  ).resolves.toEqual({ counts: { [v1]: 1 } });

  await expect(beat({ grantToken: "expired" })).rejects.toThrow("do not have access");
  await expect(beat({})).rejects.toThrow("do not have access");
  await expect(beat({ videoId: v1 })).rejects.toThrow("Not authenticated");
});

test("public and restricted links stop working as soon as the team is deleted", async () => {
  const { t, projectId, insertLink } = await seed();
  await insertLink();
  expect(await t.query(api.videos.getByPublicId, { publicId: "cut-v1" })).not.toBeNull();
  expect(await t.query(api.videos.getByShareGrant, { grantToken: "grant" })).not.toBeNull();

  await t.run(async (ctx) => {
    const project = await ctx.db.get(projectId);
    await ctx.db.delete(project!.teamId);
  });
  expect(await t.query(api.videos.getByPublicId, { publicId: "cut-v1" })).toBeNull();
  expect(await t.query(api.videos.listPublicVersions, { publicId: "cut-v1" })).toEqual([]);
  expect(await t.query(api.videos.getByShareGrant, { grantToken: "grant" })).toBeNull();
});

test("a private video opens only for its team and for holders of a valid grant", async () => {
  vi.stubEnv("CONVEX_SITE_URL", "https://site.example");
  vi.stubEnv("REVIEW_MEDIA_SIGNING_KEY", "k".repeat(32));
  const { t, owner, v1, projectId } = await seed();
  const { token } = await owner.mutation(api.shareLinks.create, { videoId: v1, expiresInDays: 1 });

  await owner.query(api.videos.get, { videoId: v1 });
  await owner.action(api.videoActions.getPlaybackSession, { videoId: v1 });

  // Someone signed in who isn't on the team, and someone who isn't signed in.
  const outsider = t.withIdentity({ subject: "outsider", name: "Outsider" });
  for (const viewer of [outsider, t]) {
    for (const attempt of [
      viewer.query(api.videos.get, { videoId: v1 }),
      viewer.query(api.videos.getVideoForPlayback, { videoId: v1 }),
      viewer.query(api.videos.list, { projectId, paginationOpts: { numItems: 5, cursor: null } }),
      viewer.query(api.videos.listVersions, { videoId: v1 }),
      viewer.query(api.comments.list, { videoId: v1 }),
      viewer.query(api.comments.getThreaded, { videoId: v1 }),
      viewer.query(api.shareLinks.list, { videoId: v1 }),
      viewer.action(api.videoActions.getPlaybackSession, { videoId: v1 }),
      viewer.action(api.videoActions.getOriginalPlaybackUrl, { videoId: v1 }),
      viewer.action(api.videoActions.getDownloadUrl, { videoId: v1 }),
      viewer.action(api.videoActions.getPublicPlaybackSession, { publicId: "cut-v1" }),
      viewer.action(api.videoActions.getPublicDownloadUrl, { publicId: "cut-v1" }),
      viewer.action(api.videoActions.getSharedPlaybackSession, { grantToken: "made-up" }),
      viewer.mutation(api.videoPresence.heartbeat, {
        videoId: v1,
        sessionId: "s",
        clientId: "c",
      }),
    ]) {
      await expect(attempt).rejects.toThrow();
    }
    expect(await viewer.query(api.videos.getByPublicId, { publicId: "cut-v1" })).toBeNull();
  }

  const { grantToken } = await t.mutation(api.shareLinks.issueAccessGrant, { token });
  if (!grantToken) throw new Error("The link gave no access");
  const play = () => t.action(api.videoActions.getSharedPlaybackSession, { grantToken });
  expect((await play()).url).toContain("https://site.example");

  // The access ends when the link expires.
  await t.run(async (ctx) => {
    const link = await ctx.db.query("shareLinks").first();
    await ctx.db.patch(link!._id, { expiresAt: Date.now() - 1 });
  });
  await expect(play()).rejects.toThrow();
  expect(await t.query(api.videos.getByShareGrant, { grantToken })).toBeNull();
});
