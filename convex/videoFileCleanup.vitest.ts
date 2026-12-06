/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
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
