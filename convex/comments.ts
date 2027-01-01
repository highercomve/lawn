import { ConvexError, v } from "convex/values";
import { query, MutationCtx } from "./_generated/server";
import { mutation } from "./functions";
import { identityAvatarUrl, identityName, requireVideoAccess, requireUser } from "./auth";
import { saveDrawing, strokesValidator } from "./drawings";
import { findReviewByLink, resolveActiveShareGrant } from "./shareAccess";
import { resolvePublicVideo } from "./videoPublicWatch";
import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { components } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";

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
  drawingId?: Id<"drawings">;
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
    drawingId: comment.drawingId,
  };
}

const COMMENT_TEXT_MAX = 5000;
// Threads are read whole. Reviewers stop well before the team does, so link
// holders can't use up the room the team needs to answer.
const REVIEWER_COMMENTS_MAX = 1000;
const TEAM_COMMENTS_MAX = 5000;
const GUEST_NAME_MAX = 60;

const commentRateLimiter = new RateLimiter(components.rateLimiter, {
  // Per share grant, or per signed-in person on a public video.
  commentByReviewer: { kind: "fixed window", rate: 20, period: MINUTE },
  commentByVideo: { kind: "fixed window", rate: 60, period: MINUTE },
});

function validateComment(text: string, timestampSeconds: number) {
  if (!text.trim()) throw new ConvexError("Enter a comment.");
  if (text.length > COMMENT_TEXT_MAX) {
    throw new ConvexError("Shorten your comment to 5,000 characters or fewer.");
  }
  if (!Number.isFinite(timestampSeconds) || timestampSeconds < 0) {
    throw new ConvexError("Choose a valid time in the video.");
  }
}

async function checkCommentCapacity(ctx: MutationCtx, video: Doc<"videos">, max: number) {
  const count =
    video.commentCount ??
    (
      await ctx.db
        .query("comments")
        .withIndex("by_video", (q) => q.eq("videoId", video._id))
        .take(max)
    ).length;
  if (count >= max) {
    throw new ConvexError(
      "This video has reached its comment limit. Delete an old comment to add another.",
    );
  }
}

async function checkReviewerLimits(ctx: MutationCtx, video: Doc<"videos">, reviewer: string) {
  for (const [name, key] of [
    ["commentByReviewer", reviewer],
    ["commentByVideo", video._id],
  ] as const) {
    const { ok } = await commentRateLimiter.limit(ctx, name, { key });
    if (!ok) throw new ConvexError("Wait a minute before commenting again.");
  }
  await checkCommentCapacity(ctx, video, REVIEWER_COMMENTS_MAX);
}

async function commentTeam(ctx: MutationCtx, video: Doc<"videos">) {
  const project = await ctx.db.get(video.projectId);
  if (!project || !(await ctx.db.get(project.teamId))) {
    throw new ConvexError("This video is no longer available.");
  }
  return project.teamId;
}

async function checkParent(ctx: MutationCtx, videoId: Id<"videos">, parentId?: Id<"comments">) {
  if (!parentId) return;
  const parent = await ctx.db.get(parentId);
  if (!parent || parent.videoId !== videoId) {
    throw new ConvexError("The comment you are replying to no longer exists.");
  }
}

async function requireOwnCommentAccess(ctx: MutationCtx, comment: Doc<"comments">) {
  const video = await ctx.db.get(comment.videoId);
  // Signed-in public reviewers can manage their notes while the cut is public.
  if (video && (await resolvePublicVideo(ctx, video.publicId))?._id === video._id) {
    await commentTeam(ctx, video);
    return;
  }
  await requireVideoAccess(ctx, comment.videoId);
}

// For web pages opened before they moved to getThreaded; no client calls it now.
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
    drawing: v.optional(strokesValidator),
  },
  handler: async (ctx, args) => {
    const { user, video, project } = await requireVideoAccess(ctx, args.videoId, "viewer");
    validateComment(args.text, args.timestampSeconds);
    await checkParent(ctx, video._id, args.parentId);
    await checkCommentCapacity(ctx, video, TEAM_COMMENTS_MAX);

    return await ctx.db.insert("comments", {
      videoId: args.videoId,
      teamId: project.teamId,
      userClerkId: user.subject,
      userName: identityName(user),
      userAvatarUrl: identityAvatarUrl(user),
      text: args.text,
      timestampSeconds: args.timestampSeconds,
      parentId: args.parentId,
      resolved: false,
      drawingId: await saveDrawing(ctx, args.drawing, { videoId: video._id }, "team"),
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
    const video = await resolvePublicVideo(ctx, args.publicId);

    if (!video) throw new ConvexError("This video is no longer public.");
    validateComment(args.text, args.timestampSeconds);
    await checkParent(ctx, video._id, args.parentId);
    const teamId = await commentTeam(ctx, video);
    await checkReviewerLimits(ctx, video, user.subject);

    return await ctx.db.insert("comments", {
      videoId: video._id,
      teamId,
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

// Share-link viewers can comment without an account: signed-in viewers comment
// as themselves, everyone else gives a name.
export const createForShareGrant = mutation({
  args: {
    grantToken: v.string(),
    text: v.string(),
    timestampSeconds: v.number(),
    parentId: v.optional(v.id("comments")),
    guestName: v.optional(v.string()),
    drawing: v.optional(strokesValidator),
  },
  handler: async (ctx, args) => {
    const user = await ctx.auth.getUserIdentity();
    const text = args.text.trim();
    validateComment(args.text, args.timestampSeconds);

    const guestName = args.guestName?.trim().replace(/\s+/g, " ") ?? "";
    const resolved = await resolveActiveShareGrant(ctx, args.grantToken);

    if (!resolved) {
      throw new ConvexError("Your access to this link has ended. Open the link again to comment.");
    }
    // A personal link already says who is writing, whatever account is signed in.
    const review = await findReviewByLink(ctx, resolved.shareLink);
    if (!user && !review && !guestName) throw new ConvexError("Add your name to comment.");
    if (!user && !review && guestName.length > GUEST_NAME_MAX)
      throw new ConvexError("Shorten your name to 60 characters or fewer.");

    const video = await ctx.db.get(resolved.shareLink.videoId);
    if (!video || video.status !== "ready") {
      throw new ConvexError("This video isn't ready to review yet.");
    }
    const teamId = await commentTeam(ctx, video);
    await checkParent(ctx, video._id, args.parentId);
    await checkReviewerLimits(ctx, video, review?._id ?? resolved.grant._id);

    const author = review
      ? {
          userClerkId: `reviewer:${review._id}`,
          userName: review.name ?? "Reviewer",
          isGuest: true,
          reviewId: review._id,
        }
      : user
        ? {
            userClerkId: user.subject,
            userName: identityName(user),
            userAvatarUrl: identityAvatarUrl(user),
          }
        : { userClerkId: `guest:${resolved.grant._id}`, userName: guestName, isGuest: true };

    return await ctx.db.insert("comments", {
      videoId: video._id,
      ...author,
      teamId,
      text,
      timestampSeconds: args.timestampSeconds,
      parentId: args.parentId,
      resolved: false,
      drawingId: await saveDrawing(ctx, args.drawing, { videoId: video._id }, "reviewer"),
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
    if (!comment) throw new ConvexError("This comment no longer exists.");

    if (comment.userClerkId !== user.subject) {
      throw new ConvexError("You can only edit your own comments.");
    }

    await requireOwnCommentAccess(ctx, comment);
    validateComment(args.text, comment.timestampSeconds);
    await ctx.db.patch(args.commentId, { text: args.text });
  },
});

export const remove = mutation({
  args: { commentId: v.id("comments") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);

    const comment = await ctx.db.get(args.commentId);
    if (!comment) throw new ConvexError("This comment no longer exists.");

    if (comment.userClerkId === user.subject) {
      await requireOwnCommentAccess(ctx, comment);
    } else {
      await requireVideoAccess(ctx, comment.videoId, "admin");
    }

    const replies = await ctx.db
      .query("comments")
      .withIndex("by_parent", (q) => q.eq("parentId", args.commentId))
      .collect();

    for (const reply of replies) {
      if (reply.drawingId) await ctx.db.delete(reply.drawingId);
      await ctx.db.delete(reply._id);
    }
    if (comment.drawingId) await ctx.db.delete(comment.drawingId);

    await ctx.db.delete(args.commentId);
  },
});

export const toggleResolved = mutation({
  args: { commentId: v.id("comments") },
  handler: async (ctx, args) => {
    const comment = await ctx.db.get(args.commentId);
    if (!comment) throw new ConvexError("This comment no longer exists.");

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
    const video = await resolvePublicVideo(ctx, args.publicId);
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

const INBOX_SCAN_PER_TEAM = 300;

function inboxItem(
  comment: Doc<"comments">,
  video: Doc<"videos">,
  project: Doc<"projects">,
  team: Doc<"teams">,
) {
  return {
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
  };
}

type Item = ReturnType<typeof inboxItem>;

/**
 * Open notes left by other people, newest first, across every team the user
 * belongs to: the desktop app's inbox. Notifications use `inboxSince`. `since`
 * (a _creationTime) stays for older desktop versions, which poll this one; drop
 * it once they have updated.
 */
export const inbox = query({
  args: { limit: v.optional(v.number()), since: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const requestedLimit = args.limit ?? 50;
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(Math.max(Math.floor(requestedLimit), 1), 100)
      : 50;
    const since = args.since ?? 0;

    const memberships = await ctx.db
      .query("teamMembers")
      .withIndex("by_user", (q) => q.eq("userClerkId", user.subject))
      .collect();

    const items: Item[] = [];

    for (const { teamId } of memberships) {
      const team = await ctx.db.get(teamId);
      if (!team) continue;
      const notes = ctx.db
        .query("comments")
        .withIndex("by_team_id_and_parent_id_and_resolved", (q) =>
          q
            .eq("teamId", teamId)
            .eq("parentId", undefined)
            .eq("resolved", false)
            .gt("_creationTime", since),
        )
        .order("desc");

      let accepted = 0;
      const iterator = notes[Symbol.asyncIterator]();
      for (let scanned = 0; scanned < INBOX_SCAN_PER_TEAM; scanned++) {
        const next = await iterator.next();
        if (next.done) break;
        const comment = next.value;
        if (comment.userClerkId === user.subject) continue;
        const video = await ctx.db.get(comment.videoId);
        const project = video && (await ctx.db.get(video.projectId));
        if (!video || project?.teamId !== teamId) continue;

        items.push(inboxItem(comment, video, project, team));
        if (++accepted === limit) break;
      }
    }

    items.sort((a, b) => b.createdAt - a.createdAt);
    return items.slice(0, limit);
  },
});

/** Read oldest first, advancing only through the portion scanned by every team. */
export const inboxSince = query({
  args: { since: v.number(), limit: v.optional(v.number()) },
  handler: async (ctx, { since, limit: requestedLimit = 50 }) => {
    if (!Number.isFinite(since)) throw new Error("Choose a valid inbox cursor");
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(Math.max(Math.floor(requestedLimit), 1), 100)
      : 50;
    const user = await requireUser(ctx);
    const memberships = await ctx.db
      .query("teamMembers")
      .withIndex("by_user", (q) => q.eq("userClerkId", user.subject))
      .collect();
    const candidates: Array<{ comment: Doc<"comments">; team: Doc<"teams"> }> = [];
    let firstUnread = Infinity;

    for (const { teamId } of memberships) {
      const team = await ctx.db.get(teamId);
      if (!team) continue;
      const openNotes = ctx.db
        .query("comments")
        .withIndex("by_team_id_and_parent_id_and_resolved", (q) =>
          q
            .eq("teamId", teamId)
            .eq("parentId", undefined)
            .eq("resolved", false)
            .gt("_creationTime", since)
            .lte("_creationTime", firstUnread),
        );
      let scanned = 0;
      let boundary: number | undefined;
      for await (const comment of openNotes) {
        // Drain the entire timestamp before moving a cursor past it.
        if (scanned >= INBOX_SCAN_PER_TEAM && comment._creationTime !== boundary) {
          firstUnread = Math.min(firstUnread, comment._creationTime);
          break;
        }
        scanned++;
        boundary = comment._creationTime;
        candidates.push({ comment, team });
      }
    }

    candidates.sort((a, b) => a.comment._creationTime - b.comment._creationTime);
    const items: Item[] = [];
    let next = since;
    for (const { comment, team } of candidates) {
      if (comment._creationTime >= firstUnread) break;
      if (items.length >= limit && comment._creationTime > next) {
        return { items, next, hasMore: true };
      }
      next = comment._creationTime;
      if (comment.userClerkId === user.subject) continue;
      const video = await ctx.db.get(comment.videoId);
      const project = video && (await ctx.db.get(video.projectId));
      if (video && project?.teamId === team._id) {
        items.push(inboxItem(comment, video, project, team));
      }
    }
    return { items, next, hasMore: firstUnread !== Infinity };
  },
});
