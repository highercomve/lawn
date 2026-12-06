/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

async function seedSharedVideo(t: ReturnType<typeof convexTest>) {
  return await t.run(async (ctx) => {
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
      title: "Cut",
      visibility: "private",
      publicId: "shared-cut",
      status: "ready",
      workflowStatus: "review",
    });
    const shareLinkId = await ctx.db.insert("shareLinks", {
      videoId,
      token: "share-link",
      createdByClerkId: "owner",
      createdByName: "Owner",
      allowDownload: false,
      viewCount: 0,
    });
    const grantId = await ctx.db.insert("shareAccessGrants", {
      shareLinkId,
      token: "share-grant",
      expiresAt: Date.now() + 60_000,
      createdAt: Date.now(),
    });
    return { videoId, grantId };
  });
}

test("a share-link viewer can comment with just a name", async () => {
  const t = convexTest(schema, modules);
  const { videoId, grantId } = await seedSharedVideo(t);

  const commentId = await t.mutation(api.comments.createForShareGrant, {
    grantToken: "share-grant",
    text: "  Hold this shot a beat longer.  ",
    timestampSeconds: 72,
    guestName: "  Ana   Client ",
  });

  const comment = await t.run((ctx) => ctx.db.get(commentId));
  expect(comment).toMatchObject({
    videoId,
    userClerkId: `guest:${grantId}`,
    userName: "Ana Client",
    isGuest: true,
    text: "Hold this shot a beat longer.",
    timestampSeconds: 72,
  });
});

test("a guest comment needs a name", async () => {
  const t = convexTest(schema, modules);
  await seedSharedVideo(t);

  await expect(
    t.mutation(api.comments.createForShareGrant, {
      grantToken: "share-grant",
      text: "Looks great",
      timestampSeconds: 3,
      guestName: "   ",
    }),
  ).rejects.toThrow("Add your name to comment");
});

test("a signed-in viewer comments as themselves, not as a guest", async () => {
  const t = convexTest(schema, modules);
  await seedSharedVideo(t);

  const commentId = await t
    .withIdentity({ subject: "user_9", name: "Leo Editor" })
    .mutation(api.comments.createForShareGrant, {
      grantToken: "share-grant",
      text: "Done in v3",
      timestampSeconds: 10,
      guestName: "Someone else",
    });

  const comment = await t.run((ctx) => ctx.db.get(commentId));
  expect(comment?.userClerkId).toBe("user_9");
  expect(comment?.isGuest).toBeUndefined();
});

test("an expired share grant can't be used to comment", async () => {
  const t = convexTest(schema, modules);
  const { grantId } = await seedSharedVideo(t);
  await t.run((ctx) => ctx.db.patch(grantId, { expiresAt: Date.now() - 1 }));

  await expect(
    t.mutation(api.comments.createForShareGrant, {
      grantToken: "share-grant",
      text: "Late note",
      timestampSeconds: 1,
      guestName: "Ana",
    }),
  ).rejects.toThrow("Invalid share grant");
});
