/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import schema from "./schema";

vi.mock("./mux", () => ({
  verifyMuxWebhookSignature: () => {},
  deleteMuxAsset: async () => {},
  buildMuxThumbnailUrl: (playbackId: string) => `https://image.test/${playbackId}`,
}));

const modules = import.meta.glob("./**/*.ts");

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

async function seed(fields: Partial<Doc<"videos">>) {
  const t = convexTest(schema, modules);
  const videoId = await t.run(async (ctx) => {
    const teamId = await ctx.db.insert("teams", {
      name: "Garden",
      slug: "garden",
      ownerClerkId: "owner",
      plan: "basic",
    });
    const projectId = await ctx.db.insert("projects", { teamId, name: "Campaign" });
    return await ctx.db.insert("videos", {
      projectId,
      uploadedByClerkId: "owner",
      uploaderName: "Owner",
      title: "Cut",
      visibility: "private",
      publicId: "cut",
      status: "processing",
      workflowStatus: "review",
      uploadUpdatedAt: 1, // names the Mux attempt
      ...fields,
    });
  });
  return {
    video: () => t.run((ctx) => ctx.db.get(videoId)),
    receive: (type: string, assetId: string) =>
      t.action(internal.muxActions.processWebhook, {
        rawBody: JSON.stringify({
          type: `video.asset.${type}`,
          data: { id: assetId, passthrough: `${videoId}:1`, errors: [{ message: "Bad input" }] },
        }),
      }),
  };
}

test.each(["created", "errored"])(
  "a late %s event doesn't touch a finished video or a newer asset",
  async (type) => {
    for (const fields of [
      { status: "ready", muxAssetId: "asset", muxPlaybackId: "playback" },
      { status: "processing", muxAssetId: "asset" },
    ] as const) {
      const { receive, video } = await seed(fields);
      const before = await video();
      await expect(receive(type, "old-asset")).resolves.toMatchObject({ status: 200 });
      expect(await video()).toEqual(before);
    }
  },
);

test("the events of the current asset still count", async () => {
  const { receive, video } = await seed({});
  await receive("created", "asset");
  expect((await video())?.muxAssetId).toBe("asset");
  await receive("errored", "asset");
  expect(await video()).toMatchObject({ status: "failed", uploadError: "Bad input" });
});
