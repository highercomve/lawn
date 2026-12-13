/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const DAY = 24 * 60 * 60 * 1000;

test("usage counts rows, bytes and recent activity per team", async () => {
  const t = convexTest(schema, modules);
  const now = Date.now();
  await t.run(async (ctx) => {
    const teamId = await ctx.db.insert("teams", {
      name: "Garden",
      slug: "garden",
      ownerClerkId: "owner",
      plan: "basic",
    });
    const projectId = await ctx.db.insert("projects", { teamId, name: "Campaign" });
    const videoId = await ctx.db.insert("videos", {
      projectId,
      uploadedByClerkId: "owner",
      uploaderName: "Owner",
      title: "Cut 1",
      visibility: "public",
      publicId: "cut-1",
      status: "ready",
      workflowStatus: "review",
      fileSize: 1_000,
      duration: 30,
    });
    await ctx.db.insert("projectAssets", {
      projectId,
      owner: "owner",
      filename: "logo.png",
      size: 500,
      key: "k1",
      ready: true,
    });
    // Not ready yet: not counted.
    await ctx.db.insert("projectAssets", {
      projectId,
      owner: "owner",
      filename: "upload.mov",
      size: 9_999,
      key: "k2",
      ready: false,
    });
    await ctx.db.insert("comments", {
      videoId,
      userClerkId: "owner",
      userName: "Owner",
      text: "Team note",
      timestampSeconds: 1,
      resolved: false,
    });
    await ctx.db.insert("comments", {
      videoId,
      userClerkId: "guest:1",
      userName: "Client",
      text: "Client note",
      timestampSeconds: 2,
      resolved: false,
      isGuest: true,
    });
    const shareLinkId = await ctx.db.insert("shareLinks", {
      videoId,
      token: "tok",
      createdByClerkId: "owner",
      createdByName: "Owner",
      allowDownload: false,
      viewCount: 4,
    });
    await ctx.db.insert("shareAccessGrants", {
      shareLinkId,
      token: "g1",
      expiresAt: now + DAY,
      createdAt: now - DAY,
    });
    await ctx.db.insert("shareAccessGrants", {
      shareLinkId,
      token: "g2",
      expiresAt: now,
      createdAt: now - 40 * DAY,
    });
    await ctx.db.insert("lifecycleEmails", {
      userClerkId: "owner",
      kind: "first_upload",
      email: "owner@example.com",
      sentAt: now - 2 * DAY,
      status: "sent",
      resendId: "r1",
    });
    await ctx.db.insert("lifecycleEmails", {
      userClerkId: "owner",
      kind: "first_share",
      email: "owner@example.com",
      sentAt: now - 10 * DAY,
      status: "failed",
      error: "Resend 403",
    });
  });

  const usage = await t.query(internal.opsStats.usage, { now });

  expect(usage.truncated).toEqual([]);
  expect(usage.teams.total).toBe(1);
  expect(usage.videos).toEqual({ total: 1, last7: 1, last30: 1 });
  expect(usage.videoBytes.total).toBe(1_000);
  expect(usage.videoSeconds.total).toBe(30);
  expect(usage.videosByStatus).toEqual({ ready: 1 });
  expect(usage.assets.total).toBe(1);
  expect(usage.assetBytes.total).toBe(500);
  expect(usage.comments.total).toBe(2);
  expect(usage.clientComments.total).toBe(1);
  expect(usage.shareLinkViews).toBe(4);
  expect(usage.linkOpens).toEqual({ total: 2, last7: 1, last30: 1 });
  expect(usage.emails.sent).toEqual({ total: 1, last7: 1, last30: 1 });
  expect(usage.emails.failed).toEqual({ total: 1, last7: 0, last30: 1 });
  expect(usage.emails.byKind).toEqual({ first_upload: 1 });
  expect(usage.topTeamsByStorage).toEqual([
    { name: "Garden", bytes: 1_500, videos: 1, assets: 1 },
  ]);
});
