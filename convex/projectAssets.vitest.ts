/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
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
    { _id: assetId, _creationTime: expect.any(Number), filename: "Audio.wav", size: 42 },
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
  expect(await t.mutation(internal.videoProcessing.markAsProcessing, coconut)).toBe("one");
  expect(await t.mutation(internal.videoProcessing.markAsProcessing, chunkify)).toBeNull();
  await t.mutation(internal.videoProcessing.publishExternalJob, { videoId, attempt: "one" });
  expect(await t.mutation(internal.videoProcessing.markAsProcessing, chunkify)).toBe("two");
  const output = {
    prefix: "review-output/example/two/",
    playlistKey: "review-output/example/two/master.m3u8",
    posterKey: "review-output/example/two/poster.jpg",
  };
  await t.mutation(internal.videoProcessing.publishExternalJob, {
    videoId,
    attempt: "one",
    output,
  });
  expect(await t.run((ctx) => ctx.db.get(videoId))).toMatchObject({ status: "processing" });
  await t.mutation(internal.videoProcessing.publishExternalJob, {
    videoId,
    attempt: "two",
    output,
    thumbnailUrl: "https://app.example.test/review-media/poster/abc.def",
  });
  expect(await t.run((ctx) => ctx.db.get(videoId))).toMatchObject({
    status: "ready",
    bucketPlayback: output,
    thumbnailUrl: "https://app.example.test/review-media/poster/abc.def",
    s3Key: "originals/edited.mp4",
  });
});

test("asset folders nest like a drive, move safely and download as a tree", async () => {
  const t = convexTest(schema, modules);
  const projectId = await t.run(async (ctx) => {
    const teamId = await ctx.db.insert("teams", {
      name: "Studio",
      slug: "studio",
      ownerClerkId: "editor",
      plan: "basic",
      compPlan: "studio",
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
    return await ctx.db.insert("projects", { teamId, name: "Doc" });
  });
  const editor = t.withIdentity({ subject: "editor" });
  const reviewer = t.withIdentity({ subject: "reviewer" });

  const footage = await editor.mutation(api.projectAssets.createFolder, {
    projectId,
    name: "Footage",
  });
  await expect(
    editor.mutation(api.projectAssets.createFolder, { projectId, name: "footage" }),
  ).rejects.toThrow("already exists");
  await expect(
    reviewer.mutation(api.projectAssets.createFolder, { projectId, name: "Audio" }),
  ).rejects.toThrow("member");
  await expect(
    editor.mutation(api.projectAssets.createFolder, { projectId, name: "a/b" }),
  ).rejects.toThrow("Invalid folder name");

  // Folder uploads reuse existing folders and create the missing ones.
  const day1 = await editor.mutation(api.projectAssets.ensureFolderPath, {
    projectId,
    path: ["Footage", "Day 1"],
  });
  expect(
    await editor.mutation(api.projectAssets.ensureFolderPath, {
      projectId,
      parentId: footage,
      path: ["Day 1"],
    }),
  ).toBe(day1);
  if (!day1) throw new Error("expected a folder");

  async function upload(
    folderId: Id<"projectAssetFolders"> | undefined,
    filename: string,
    size: number,
  ) {
    const { assetId, key } = await editor.mutation(internal.projectAssets.create, {
      projectId,
      folderId,
      filename,
      size,
    });
    await editor.mutation(internal.projectAssets.complete, { assetId, size, key: key + "/v" });
    return assetId;
  }
  const clip = await upload(day1, "A001.mov", 10);
  await upload(footage, "notes.txt", 2);
  await upload(undefined, "brief.pdf", 3);

  const page = { cursor: null, numItems: 25 };
  const names = async (folderId?: Id<"projectAssetFolders">) =>
    (
      await reviewer.query(api.projectAssets.list, { projectId, folderId, paginationOpts: page })
    ).page.map((asset) => asset.filename);
  expect(await names()).toEqual(["brief.pdf"]);
  expect(await names(footage)).toEqual(["notes.txt"]);
  expect(await names(day1)).toEqual(["A001.mov"]);
  expect(
    await reviewer.query(api.projectAssets.getFolder, { projectId, folderId: day1 }),
  ).toMatchObject({ path: [{ name: "Footage" }, { name: "Day 1" }], folders: [] });

  expect(
    await reviewer.query(api.projectAssets.folderManifest, { projectId, folderId: footage }),
  ).toMatchObject({
    name: "Footage",
    folders: ["Day 1"],
    files: [
      { path: "notes.txt", size: 2 },
      { path: "Day 1/A001.mov", size: 10 },
    ],
    totalBytes: 12,
  });

  await expect(
    editor.mutation(api.projectAssets.moveFolder, { folderId: footage, parentId: day1 }),
  ).rejects.toThrow("into itself");
  await editor.mutation(api.projectAssets.move, { assetId: clip });
  expect(await names()).toEqual(["A001.mov", "brief.pdf"]);

  // A file still uploading into a folder that gets deleted is dropped.
  const pending = await editor.mutation(internal.projectAssets.create, {
    projectId,
    folderId: day1,
    filename: "late.mov",
    size: 5,
  });
  await expect(
    reviewer.mutation(api.projectAssets.deleteFolder, { folderId: footage }),
  ).rejects.toThrow("admin");
  await editor.mutation(api.projectAssets.deleteFolder, { folderId: footage });
  await t.finishAllScheduledFunctions(() => {});
  expect(
    await editor.mutation(internal.projectAssets.complete, {
      assetId: pending.assetId,
      size: 5,
      key: pending.key + "/v",
    }),
  ).toBe(false);
  expect(await t.run((ctx) => ctx.db.query("projectAssetFolders").collect())).toEqual([]);
  expect(
    (await t.run((ctx) => ctx.db.query("projectAssets").collect())).map((a) => a.filename).sort(),
  ).toEqual(["A001.mov", "brief.pdf"]);
});
