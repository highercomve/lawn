/// <reference types="vite/client" />

import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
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
  rateLimiterTest.register(t);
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
  rateLimiterTest.register(t);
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
  rateLimiterTest.register(t);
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
  rateLimiterTest.register(t);
  const { grantId } = await seedSharedVideo(t);
  await t.run((ctx) => ctx.db.patch(grantId, { expiresAt: Date.now() - 1 }));

  await expect(
    t.mutation(api.comments.createForShareGrant, {
      grantToken: "share-grant",
      text: "Late note",
      timestampSeconds: 1,
      guestName: "Ana",
    }),
  ).rejects.toThrow("access to this link has ended");
});

test("the same share grant cannot create more than twenty comments in a minute", async () => {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  await seedSharedVideo(t);
  const post = () =>
    t.mutation(api.comments.createForShareGrant, {
      grantToken: "share-grant",
      text: "Note",
      timestampSeconds: 1,
      guestName: "Ana",
    });
  for (let i = 0; i < 20; i++) await post();
  await expect(post()).rejects.toThrow("Wait a minute");
});

test("different grants still share the video rate limit", async () => {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  const { grantId } = await seedSharedVideo(t);
  const tokens = await t.run(async (ctx) => {
    const grant = await ctx.db.get(grantId);
    if (!grant) throw new Error("Missing fixture grant");
    const tokens = [];
    for (let i = 0; i < 7; i++) {
      const token = `grant-${i}`;
      await ctx.db.insert("shareAccessGrants", {
        shareLinkId: grant.shareLinkId,
        token,
        createdAt: grant.createdAt,
        expiresAt: grant.expiresAt,
      });
      tokens.push(token);
    }
    return tokens;
  });
  const post = (grantToken: string) =>
    t.mutation(api.comments.createForShareGrant, {
      grantToken,
      text: "Note",
      timestampSeconds: 1,
      guestName: "Ana",
    });
  for (const token of tokens.slice(0, 6)) {
    for (let i = 0; i < 10; i++) await post(token);
  }
  await expect(post(tokens[6])).rejects.toThrow("Wait a minute");
});

test("the stored video comment count caps share comments", async () => {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  const { videoId } = await seedSharedVideo(t);
  await t.run((ctx) => ctx.db.patch(videoId, { commentCount: 1000 }));
  await expect(
    t.mutation(api.comments.createForShareGrant, {
      grantToken: "share-grant",
      text: "Note",
      timestampSeconds: 1,
      guestName: "Ana",
    }),
  ).rejects.toThrow("comment limit");

  // The team can still answer.
  await t.run(async (ctx) => {
    const project = await ctx.db.get((await ctx.db.get(videoId))!.projectId);
    await ctx.db.insert("teamMembers", {
      teamId: project!.teamId,
      userClerkId: "member",
      userEmail: "member@example.com",
      userName: "Member",
      role: "member",
    });
  });
  await t
    .withIdentity({ subject: "member", name: "Member" })
    .mutation(api.comments.create, { videoId, text: "Answer", timestampSeconds: 1 });
});

test("threads follow the video's time, and replies the order they were written in", async () => {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  const { videoId } = await seedSharedVideo(t);
  await t.run(async (ctx) => {
    const add = (text: string, timestampSeconds: number, parentId?: Id<"comments">) =>
      ctx.db.insert("comments", {
        videoId,
        userClerkId: "guest:1",
        userName: "Ana",
        text,
        timestampSeconds,
        parentId,
        resolved: false,
      });
    const late = await add("late", 20);
    await add("first reply", 30, late);
    await add("early", 5);
    await add("second reply", 1, late);
  });

  const threads = await t.query(api.comments.getThreadedForShareGrant, {
    grantToken: "share-grant",
  });
  expect(threads.map((thread) => thread.text)).toEqual(["early", "late"]);
  expect(threads[1]?.replies.map((reply) => reply.text)).toEqual(["first reply", "second reply"]);
});
