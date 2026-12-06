import { v } from "convex/values";
import { query, MutationCtx, QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import { identityAvatarUrl, identityName, requireVideoAccess, requireUser } from "./auth";
import { resolveActiveShareGrant } from "./shareAccess";
import { resolvePublicVideo } from "./videos";
import type { Id } from "./_generated/dataModel";

function toThreadedComments<
  T extends { _id: string; parentId?: string; timestampSeconds: number; _creationTime: number },
>(comments: T[]) {
  const topLevel: T[] = [];
  const repliesByParent = new Map<string, T[]>();

  for (const comment of comments) {
    if (!comment.parentId) {
      topLevel.push(comment);
      continue;
    }

    const replies = repliesByParent.get(comment.parentId);
    if (replies) {
      replies.push(comment);
    } else {
      repliesByParent.set(comment.parentId, [comment]);
    }
  }

  topLevel.sort((a, b) => a.timestampSeconds - b.timestampSeconds);
  for (const replies of repliesByParent.values()) {
    replies.sort((a, b) => a._creationTime - b._creationTime);
  }

  return topLevel.map((comment) => ({
    ...comment,
    replies: repliesByParent.get(comment._id) ?? [],
  }));
}

function toPublicCommentPayload(comment: {
  _id: string;
  _creationTime: number;
  text: string;
  timestampSeconds: number;
  parentId?: string;
  resolved: boolean;
  userName: string;
  userAvatarUrl?: string;
}) {
  return {
    _id: comment._id,
    _creationTime: comment._creationTime,
    text: comment.text,
    timestampSeconds: comment.timestampSeconds,
    parentId: comment.parentId,
    resolved: comment.resolved,
    userName: comment.userName,
    userAvatarUrl: comment.userAvatarUrl,
  };
}

async function getPublicVideoByPublicId(ctx: QueryCtx | MutationCtx, publicId: string) {
  // Resolve to the same version the public watch page serves so comments are
  // read from and written to the cut the viewer is actually watching.
  return await resolvePublicVideo(ctx, publicId);
}

export const list = query({
  args: { videoId: v.id("videos") },
  handler: async (ctx, args) => {
    await requireVideoAccess(ctx, args.videoId);

    const comments = await ctx.db
      .query("comments")
      .withIndex("by_video_and_timestamp", (q) => q.eq("videoId", args.videoId))
      .collect();

    return comments;
  },
});

export const create = mutation({
  args: {
    videoId: v.id("videos"),
    text: v.string(),
    timestampSeconds: v.number(),
    parentId: v.optional(v.id("comments")),
  },
  handler: async (ctx, args) => {
    const { user } = await requireVideoAccess(ctx, args.videoId, "viewer");

    if (args.parentId) {
      const parent = await ctx.db.get(args.parentId);
      if (!parent || parent.videoId !== args.videoId) {
        throw new Error("Invalid parent comment");
      }
    }

    return await ctx.db.insert("comments", {
      videoId: args.videoId,
      userClerkId: user.subject,
      userName: identityName(user),
      userAvatarUrl: identityAvatarUrl(user),
      text: args.text,
      timestampSeconds: args.timestampSeconds,
      parentId: args.parentId,
      resolved: false,
    });
  },
});

export const createForPublic = mutation({
  args: {
    publicId: v.string(),
    text: v.string(),
    timestampSeconds: v.number(),
    parentId: v.optional(v.id("comments")),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const video = await getPublicVideoByPublicId(ctx, args.publicId);

    if (!video) {
      throw new Error("Video not found");
    }

    if (args.parentId) {
      const parent = await ctx.db.get(args.parentId);
      if (!parent || parent.videoId !== video._id) {
        throw new Error("Invalid parent comment");
      }
    }

    return await ctx.db.insert("comments", {
      videoId: video._id,
      userClerkId: user.subject,
      userName: identityName(user),
      userAvatarUrl: identityAvatarUrl(user),
      text: args.text,
      timestampSeconds: args.timestampSeconds,
      parentId: args.parentId,
      resolved: false,
    });
  },
});

const GUEST_NAME_MAX = 60;
const COMMENT_TEXT_MAX = 5000;

// Share-link viewers can comment without an account: signed-in viewers comment
// as themselves, everyone else gives a name.
export const createForShareGrant = mutation({
  args: {
    grantToken: v.string(),
    text: v.string(),
    timestampSeconds: v.number(),
    parentId: v.optional(v.id("comments")),
    guestName: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await ctx.auth.getUserIdentity();
    const text = args.text.trim();
    if (!text) throw new Error("Comment is empty");
    if (text.length > COMMENT_TEXT_MAX) throw new Error("Comment is too long");

    const guestName = args.guestName?.trim().replace(/\s+/g, " ") ?? "";
    if (!user && !guestName) throw new Error("Add your name to comment");
    if (!user && guestName.length > GUEST_NAME_MAX) throw new Error("Name is too long");

    const resolved = await resolveActiveShareGrant(ctx, args.grantToken);

    if (!resolved) {
      throw new Error("Invalid share grant");
    }

    const video = await ctx.db.get(resolved.shareLink.videoId);
    if (!video || video.status !== "ready") {
      throw new Error("Video not found");
    }

    if (args.parentId) {
      const parent = await ctx.db.get(args.parentId);
      if (!parent || parent.videoId !== video._id) {
        throw new Error("Invalid parent comment");
      }
    }

    const author = user
      ? {
          userClerkId: user.subject,
          userName: identityName(user),
          userAvatarUrl: identityAvatarUrl(user),
        }
      : { userClerkId: `guest:${resolved.grant._id}`, userName: guestName, isGuest: true };

    return await ctx.db.insert("comments", {
      videoId: video._id,
      ...author,
      text,
      timestampSeconds: args.timestampSeconds,
      parentId: args.parentId,
      resolved: false,
    });
  },
});

export const update = mutation({
  args: {
    commentId: v.id("comments"),
    text: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);

    const comment = await ctx.db.get(args.commentId);
    if (!comment) throw new Error("Comment not found");

    if (comment.userClerkId !== user.subject) {
      throw new Error("You can only edit your own comments");
    }

    await ctx.db.patch(args.commentId, { text: args.text });
  },
});

export const remove = mutation({
  args: { commentId: v.id("comments") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);

    const comment = await ctx.db.get(args.commentId);
    if (!comment) throw new Error("Comment not found");

    if (comment.userClerkId !== user.subject) {
      await requireVideoAccess(ctx, comment.videoId, "admin");
    }

    const replies = await ctx.db
      .query("comments")
      .withIndex("by_parent", (q) => q.eq("parentId", args.commentId))
      .collect();

    for (const reply of replies) {
      await ctx.db.delete(reply._id);
    }

    await ctx.db.delete(args.commentId);
  },
});

export const toggleResolved = mutation({
  args: { commentId: v.id("comments") },
  handler: async (ctx, args) => {
    const comment = await ctx.db.get(args.commentId);
    if (!comment) throw new Error("Comment not found");

    await requireVideoAccess(ctx, comment.videoId, "member");

    await ctx.db.patch(args.commentId, { resolved: !comment.resolved });
  },
});

export const getThreaded = query({
  args: { videoId: v.id("videos") },
  handler: async (ctx, args) => {
    await requireVideoAccess(ctx, args.videoId);

    const comments = await ctx.db
      .query("comments")
      .withIndex("by_video", (q) => q.eq("videoId", args.videoId))
      .collect();

    return toThreadedComments(comments);
  },
});

export const getThreadedForPublic = query({
  args: { publicId: v.string() },
  handler: async (ctx, args) => {
    const video = await getPublicVideoByPublicId(ctx, args.publicId);
    if (!video) {
      return [];
    }

    const comments = await ctx.db
      .query("comments")
      .withIndex("by_video", (q) => q.eq("videoId", video._id))
      .collect();

    return toThreadedComments(comments.map(toPublicCommentPayload));
  },
});

export const getThreadedForShareGrant = query({
  args: { grantToken: v.string() },
  handler: async (ctx, args) => {
    const resolved = await resolveActiveShareGrant(ctx, args.grantToken);
    if (!resolved) {
      return [];
    }

    const video = await ctx.db.get(resolved.shareLink.videoId);
    if (!video || video.status !== "ready") {
      return [];
    }

    const comments = await ctx.db
      .query("comments")
      .withIndex("by_video", (q) => q.eq("videoId", video._id))
      .collect();

    return toThreadedComments(comments.map(toPublicCommentPayload));
  },
});

// Bounds for the inbox: it reads across every project the user can see, so it
// looks at the most recent videos and comments only.
const INBOX_MAX_PROJECTS = 300;
const INBOX_VIDEOS_PER_PROJECT = 50;
const INBOX_MAX_VIDEOS = 600;
const INBOX_COMMENTS_PER_VIDEO = 200;

/**
 * Open notes left by other people, newest first, across every team the user
 * belongs to. The desktop app shows it as an inbox and polls it with `since`
 * (a _creationTime) for notifications.
 */
export const inbox = query({
  args: { limit: v.optional(v.number()), since: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const limit = Math.min(Math.max(Math.floor(args.limit ?? 50), 1), 100);
    const since = args.since ?? 0;

    const memberships = await ctx.db
      .query("teamMembers")
      .withIndex("by_user", (q) => q.eq("userClerkId", user.subject))
      .collect();

    type Item = {
      commentId: Id<"comments">;
      videoId: Id<"videos">;
      videoTitle: string;
      projectId: Id<"projects">;
      projectName: string;
      teamName: string;
      teamSlug: string;
      authorName: string;
      isGuest: boolean;
      text: string;
      timestampSeconds: number;
      createdAt: number;
      webPath: string;
    };
    const items: Item[] = [];
    let projectsSeen = 0;
    let videosSeen = 0;

    for (const membership of memberships) {
      const team = await ctx.db.get(membership.teamId);
      if (!team) continue;
      const projects = await ctx.db
        .query("projects")
        .withIndex("by_team", (q) => q.eq("teamId", team._id))
        .take(INBOX_MAX_PROJECTS - projectsSeen);
      projectsSeen += projects.length;

      for (const project of projects) {
        if (videosSeen >= INBOX_MAX_VIDEOS) break;
        const videos = await ctx.db
          .query("videos")
          .withIndex("by_project", (q) => q.eq("projectId", project._id))
          .order("desc")
          .take(Math.min(INBOX_VIDEOS_PER_PROJECT, INBOX_MAX_VIDEOS - videosSeen));
        videosSeen += videos.length;

        for (const video of videos) {
          const comments = await ctx.db
            .query("comments")
            .withIndex("by_video", (q) => q.eq("videoId", video._id))
            .order("desc")
            .take(INBOX_COMMENTS_PER_VIDEO);
          for (const comment of comments) {
            if (comment.parentId || comment.resolved) continue;
            if (comment.userClerkId === user.subject) continue;
            if (comment._creationTime <= since) continue;
            items.push({
              commentId: comment._id,
              videoId: video._id,
              videoTitle: video.title,
              projectId: project._id,
              projectName: project.name,
              teamName: team.name,
              teamSlug: team.slug,
              authorName: comment.userName,
              isGuest: comment.isGuest === true,
              text: comment.text,
              timestampSeconds: comment.timestampSeconds,
              createdAt: comment._creationTime,
              webPath: `/dashboard/${team.slug}/${project._id}/${video._id}`,
            });
          }
        }
      }
      if (projectsSeen >= INBOX_MAX_PROJECTS) break;
    }

    items.sort((a, b) => b.createdAt - a.createdAt);
    return items.slice(0, limit);
  },
});
