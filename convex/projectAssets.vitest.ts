/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { getTeamStorageUsedBytes } from "./billingHelpers";

const modules = import.meta.glob("./**/*.ts");

test("raw asset reservations count toward storage and only project members can see published files", async () => {
  const t = convexTest(schema, modules);
  const { teamId, projectId } = await t.run(async (ctx) => {
    const teamId = await ctx.db.insert("teams", {
      name: "Production",
      slug: "production",
      ownerClerkId: "editor",
      plan: "basic",
      compPlan: "basic",
    });
    for (const { subject, role } of [
      { subject: "editor", role: "admin" },
      { subject: "reviewer", role: "viewer" },
    ] as const) {
      await ctx.db.insert("teamMembers", {
        teamId,
        userClerkId: subject,
        userEmail: subject + "@example.test",
        userName: subject,
        role,
      });
    }
    return { teamId, projectId: await ctx.db.insert("projects", { teamId, name: "Cut" }) };
  });
  const editor = t.withIdentity({ subject: "editor" });
  const reviewer = t.withIdentity({ subject: "reviewer" });
  const outsider = t.withIdentity({ subject: "outsider" });
  const list = { projectId, paginationOpts: { cursor: null, numItems: 25 } };
  const input = { projectId, filename: "Audio.wav", size: 42 };

  await expect(reviewer.mutation(internal.projectAssets.create, input)).rejects.toThrow("member");
  const { assetId, key } = await editor.mutation(internal.projectAssets.create, input);
  expect(await t.run((ctx) => getTeamStorageUsedBytes(ctx, teamId))).toBe(42);
  expect((await reviewer.query(api.projectAssets.list, list)).page).toEqual([]);
  await expect(outsider.query(api.projectAssets.list, list)).rejects.toThrow("Not a team member");
  await expect(
    reviewer.query(internal.projectAssets.get, { assetId, upload: false }),
  ).rejects.toThrow("Asset unavailable");

  await editor.mutation(internal.projectAssets.complete, {
    assetId,
    size: 42,
    key: key + "/final",
  });
  expect((await reviewer.query(api.projectAssets.list, list)).page).toEqual([
    { _id: assetId, filename: "Audio.wav", size: 42 },
  ]);
  expect(
    await reviewer.query(internal.projectAssets.get, { assetId, upload: false }),
  ).toMatchObject({
    key: key + "/final",
  });
  expect(await t.run((ctx) => ctx.db.query("videos").collect())).toEqual([]);
});

test("processing is claimed once and older attempts cannot publish over a new provider", async () => {
  const t = convexTest(schema, modules);
  const videoId = await t.run(async (ctx) => {
    const teamId = await ctx.db.insert("teams", {
      name: "Team",
      slug: "team",
      ownerClerkId: "editor",
      plan: "basic",
    });
    const projectId = await ctx.db.insert("projects", { teamId, name: "Review" });
    return ctx.db.insert("videos", {
      projectId,
      uploadedByClerkId: "editor",
      uploaderName: "Editor",
      title: "Edited cut",
      visibility: "private",
      publicId: "private-cut",
      status: "uploading",
      workflowStatus: "review",
      s3Key: "originals/edited.mp4",
    });
  });
  const coconut = { videoId, external: { provider: "coconut" as const, attempt: "one" } };
  const chunkify = { videoId, external: { provider: "chunkify" as const, attempt: "two" } };
  expect(await t.mutation(internal.videos.markAsProcessing, coconut)).toBe(true);
  expect(await t.mutation(internal.videos.markAsProcessing, chunkify)).toBe(false);
  await t.mutation(internal.videos.publishExternalJob, { videoId, attempt: "one" });
  expect(await t.mutation(internal.videos.markAsProcessing, chunkify)).toBe(true);
  const output = {
    prefix: "review-output/example/two/",
    playlistKey: "review-output/example/two/master.m3u8",
    posterKey: "review-output/example/two/poster.jpg",
  };
  await t.mutation(internal.videos.publishExternalJob, { videoId, attempt: "one", output });
  expect(await t.run((ctx) => ctx.db.get(videoId))).toMatchObject({ status: "processing" });
  await t.mutation(internal.videos.publishExternalJob, { videoId, attempt: "two", output });
  expect(await t.run((ctx) => ctx.db.get(videoId))).toMatchObject({
    status: "ready",
    bucketPlayback: output,
    s3Key: "originals/edited.mp4",
  });
});
