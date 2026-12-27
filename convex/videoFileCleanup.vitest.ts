/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

test("deleting a project schedules removal of its videos' files from the bucket", async () => {
  const t = convexTest(schema, modules);
  const { projectId, videoId } = await t.run(async (ctx) => {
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
    const projectId = await ctx.db.insert("projects", { teamId, name: "Spot" });
    const videoId = await ctx.db.insert("videos", {
      projectId,
      uploadedByClerkId: "owner",
      uploaderName: "Owner",
      title: "Cut",
      visibility: "private",
      publicId: "cleanup-cut",
      status: "ready",
      workflowStatus: "review",
      s3Key: "videos/placeholder/1.mp4",
    });
    return { projectId, videoId };
  });

  await t.withIdentity({ subject: "owner" }).mutation(api.projects.remove, { projectId });

  const scheduled = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  const cleanups = scheduled.filter((job) => job.name.includes("deleteVideoFiles"));
  expect(cleanups.map((job) => job.args[0])).toEqual([{ videoId }]);
  expect(await t.run((ctx) => ctx.db.get(videoId))).toBeNull();
});

test("the orphan sweep only treats missing videos, projects and asset keys as garbage", async () => {
  const t = convexTest(schema, modules);
  const seeded = await t.run(async (ctx) => {
    const teamId = await ctx.db.insert("teams", {
      name: "Garden",
      slug: "garden",
      ownerClerkId: "owner",
      plan: "basic",
    });
    const projectId = await ctx.db.insert("projects", { teamId, name: "Spot" });
    const gone = await ctx.db.insert("projects", { teamId, name: "Gone" });
    await ctx.db.delete(gone);
    const videoId = await ctx.db.insert("videos", {
      projectId,
      uploadedByClerkId: "owner",
      uploaderName: "Owner",
      title: "Cut",
      visibility: "private",
      publicId: "sweep-cut",
      status: "ready",
      workflowStatus: "review",
    });
    const deletedVideo = await ctx.db.insert("videos", {
      projectId,
      uploadedByClerkId: "owner",
      uploaderName: "Owner",
      title: "Old",
      visibility: "private",
      publicId: "sweep-old",
      status: "ready",
      workflowStatus: "review",
    });
    await ctx.db.delete(deletedVideo);
    await ctx.db.insert("projectAssets", {
      projectId,
      owner: "owner",
      filename: "logo.png",
      size: 10,
      key: `project-assets/${projectId}/a/final`,
      ready: true,
    });
    await ctx.db.insert("projectAssets", {
      projectId,
      owner: "owner",
      filename: "raw.mov",
      size: 10,
      key: `project-assets/${projectId}/b`,
      ready: false,
    });
    return { projectId, gone, videoId, deletedVideo };
  });

  expect(
    await t.query(internal.videoDeletion.existingVideoIds, {
      ids: [seeded.videoId, seeded.deletedVideo, "__cleanup-check__"],
    }),
  ).toEqual([seeded.videoId]);
  expect(
    await t.query(internal.projects.existingProjectIds, {
      ids: [seeded.projectId, seeded.gone, "not-an-id"],
    }),
  ).toEqual([seeded.projectId]);
  expect(
    (
      await t.query(internal.projectAssets.storageKeysForProject, { projectId: seeded.projectId })
    ).sort(),
  ).toEqual(
    [
      `project-assets/${seeded.projectId}/a/final`,
      `project-assets/${seeded.projectId}/a/final.incoming`,
      `project-assets/${seeded.projectId}/b`,
      `project-assets/${seeded.projectId}/b.incoming`,
    ].sort(),
  );
});
