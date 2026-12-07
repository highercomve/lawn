/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { assetType, canMakePreview, previewOwnerKey, previewPrefix } from "./assetTypes";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

async function seed(
  t: ReturnType<typeof convexTest>,
  { comped = true, filename = "Interview.mov" } = {},
) {
  return await t.run(async (ctx) => {
    const teamId = await ctx.db.insert("teams", {
      name: "Garden",
      slug: "garden",
      ownerClerkId: "owner",
      plan: "basic",
      ...(comped ? { compPlan: "basic" as const } : {}),
    });
    for (const [user, role] of [
      ["owner", "owner"],
      ["viewer", "viewer"],
    ] as const) {
      await ctx.db.insert("teamMembers", {
        teamId,
        userClerkId: user,
        userEmail: `${user}@example.com`,
        userName: user,
        role,
      });
    }
    const projectId = await ctx.db.insert("projects", { teamId, name: "Spot" });
    const assetId = await ctx.db.insert("projectAssets", {
      projectId,
      owner: "owner",
      filename,
      size: 1000,
      key: `project-assets/${projectId}/a/b`,
      ready: true,
    });
    return { projectId, assetId };
  });
}

const owner = { subject: "owner" };

test("file types: kind, served type and which files can get a preview", () => {
  expect(assetType("Cut v2.MOV")).toEqual({ kind: "video", contentType: "video/quicktime" });
  expect(assetType("brief.pdf").kind).toBe("pdf");
  expect(assetType("photo.HEIC").kind).toBe("image");
  expect(assetType("no-extension")).toEqual({
    kind: "other",
    contentType: "application/octet-stream",
  });
  expect(canMakePreview("clip.mxf")).toBe(true);
  expect(canMakePreview("song.wav")).toBe(false);
  expect(previewOwnerKey(previewPrefix("project-assets/p/a/b") + "playback.m3u8")).toBe(
    "project-assets/p/a/b",
  );
  expect(previewOwnerKey("project-assets/p/a/b")).toBeNull();
});

test("a file gets one preview job however many times it's requested", async () => {
  const t = convexTest(schema, modules);
  const { assetId } = await seed(t);
  const as = t.withIdentity(owner);

  const first = await as.mutation(internal.assetPreviews.claim, { assetId, provider: "chunkify" });
  expect(first).not.toBeNull();
  // While it's preparing, and once it's ready, nobody starts another.
  expect(
    await as.mutation(internal.assetPreviews.claim, { assetId, provider: "chunkify" }),
  ).toBeNull();
  await t.mutation(internal.assetPreviews.publish, {
    previewId: first!.previewId,
    output: { prefix: "p/", playlistKey: "p/playback.m3u8", posterKey: "p/poster.jpg" },
  });
  expect(
    await as.mutation(internal.assetPreviews.claim, { assetId, provider: "chunkify" }),
  ).toBeNull();

  const { preview } = await as.query(internal.assetPreviews.getForAsset, { assetId });
  expect(preview?.status).toBe("ready");
  expect(await t.run((ctx) => ctx.db.query("assetPreviews").collect())).toHaveLength(1);
});

test("a failed preview can be retried once, then it stays failed", async () => {
  const t = convexTest(schema, modules);
  const { assetId } = await seed(t);
  const as = t.withIdentity(owner);
  const claim = () => as.mutation(internal.assetPreviews.claim, { assetId, provider: "chunkify" });

  const first = await claim();
  await t.mutation(internal.assetPreviews.publish, { previewId: first!.previewId });
  const retry = await claim();
  expect(retry?.previewId).toBe(first!.previewId);
  await t.mutation(internal.assetPreviews.publish, { previewId: retry!.previewId });
  await expect(claim()).rejects.toThrow(/couldn't be made/);
});

test("only members of a team with a plan can start a preview, and only for videos", async () => {
  const t = convexTest(schema, modules);
  const { assetId } = await seed(t);
  await expect(
    t
      .withIdentity({ subject: "viewer" })
      .mutation(internal.assetPreviews.claim, { assetId, provider: "chunkify" }),
  ).rejects.toThrow();

  const unpaid = convexTest(schema, modules);
  const { assetId: unpaidAsset } = await seed(unpaid, { comped: false });
  await expect(
    unpaid
      .withIdentity(owner)
      .mutation(internal.assetPreviews.claim, { assetId: unpaidAsset, provider: "chunkify" }),
  ).rejects.toThrow(/subscription/);

  const audio = convexTest(schema, modules);
  const { assetId: song } = await seed(audio, { filename: "song.wav" });
  await expect(
    audio
      .withIdentity(owner)
      .mutation(internal.assetPreviews.claim, { assetId: song, provider: "chunkify" }),
  ).rejects.toThrow(/video files/);
});

test("deleting the file forgets its preview", async () => {
  const t = convexTest(schema, modules);
  const { assetId } = await seed(t);
  await t
    .withIdentity(owner)
    .mutation(internal.assetPreviews.claim, { assetId, provider: "chunkify" });
  const key = (await t.run((ctx) => ctx.db.get(assetId as Id<"projectAssets">)))!.key;
  await t.mutation(internal.assetPreviews.removeBySourceKey, { sourceKey: key });
  expect(await t.run((ctx) => ctx.db.query("assetPreviews").collect())).toHaveLength(0);
});
