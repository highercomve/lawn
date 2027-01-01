// Asking a client to approve a cut by email. Each person gets a personal share
// link, so watching, notes and ending access work as for any link; this file
// adds who was asked and what they answered. See docs/plans/client-review.md.
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalAction,
  internalQuery,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { identityEmail, identityName, requireVideoAccess } from "./auth";
import { internalMutation, mutation } from "./functions";
import { appOrigin, emailConfigured } from "./resend";
import { cutReviewEmail, decisionEmail } from "./scriptEmails";
import {
  cleanText,
  LINK_LIFETIME_MS,
  outcomeValidator,
  scriptLimits,
  versionStatus,
} from "./scriptModel";
import {
  checkSending,
  cleanReviewers,
  DELIVERY_TIMEOUT_MS,
  reviewersValidator,
  trySend,
} from "./scriptSending";
import {
  endShareAccessGrants,
  findReviewByLink,
  findShareLinkByToken,
  resolveActiveShareGrant,
} from "./shareAccess";
import { generateShareToken } from "./shareLinks";
import { normalizeVersionNumber, readStackVersions } from "./videoStacks";

const MAX_REVIEWS_PER_CUT = 50;
const attempt = { reviewId: v.id("videoReviews"), queuedAt: v.number() };

/** The newest cut that can be watched. One still uploading doesn't replace it yet. */
async function newestReady(ctx: QueryCtx, video: Doc<"videos">) {
  const versions = await readStackVersions(ctx, video);
  return versions.filter(({ status }) => status === "ready").at(-1) ?? video;
}

async function cutReviews(ctx: QueryCtx, videoId: Id<"videos">) {
  return await ctx.db
    .query("videoReviews")
    .withIndex("by_video", (q) => q.eq("videoId", videoId))
    .take(MAX_REVIEWS_PER_CUT);
}

const counts = (review: Doc<"videoReviews">) => review.cancelledAt === undefined;

/** Keeps the team's own status in step with the answers. */
async function syncWorkflowStatus(ctx: MutationCtx, videoId: Id<"videos">) {
  const status = versionStatus((await cutReviews(ctx, videoId)).filter(counts));
  if (status === "no_reviewers") return;
  const workflowStatus = {
    changes_requested: "rework",
    in_review: "review",
    approved: "done",
  } as const;
  await ctx.db.patch(videoId, { workflowStatus: workflowStatus[status] });
}

/** Who was asked about a cut and what they said, for the team. */
export const list = query({
  args: { videoId: v.id("videos") },
  handler: async (ctx, { videoId }) => {
    const { video } = await requireVideoAccess(ctx, videoId);
    const reviews = await cutReviews(ctx, videoId);
    const newest = await newestReady(ctx, video);
    // Offered again when a new version is sent.
    const before = (await readStackVersions(ctx, video)).filter(
      (version) => normalizeVersionNumber(version) < normalizeVersionNumber(video),
    );
    let previous: Doc<"videoReviews">[] = [];
    for (const version of before.reverse()) {
      previous = (await cutReviews(ctx, version._id)).filter(counts);
      if (previous.length) break;
    }
    return {
      status: versionStatus(reviews.filter(counts)),
      canSend: video.status === "ready" && newest._id === video._id,
      reviews: reviews.filter(counts).map((review) => ({
        requestId: review._id,
        reviewerId: review._id,
        name: review.name ?? null,
        email: review.email,
        removed: review.shareLinkId === undefined,
        lastOpenedAt: review.lastOpenedAt ?? null,
        delivery: review.deliveryState,
        outcome: review.outcome ?? null,
        note: review.note ?? null,
        decidedAt: review.decidedAt ?? null,
        sentAt: review.sentAt,
        sentByName: review.sentByName,
      })),
      previous: previous.map(({ name, email }) => ({ name: name ?? null, email })),
    };
  },
});

export const send = mutation({
  args: {
    videoId: v.id("videos"),
    reviewers: reviewersValidator,
    message: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user, video, project } = await requireVideoAccess(ctx, args.videoId, "member");
    if (video.status !== "ready") throw new ConvexError("This video isn't ready to send yet.");
    if ((await newestReady(ctx, video))._id !== video._id) {
      throw new ConvexError("There's a newer version. Send that one.");
    }
    const people = cleanReviewers(args.reviewers);
    const message = cleanText(args.message ?? "", "message") || undefined;
    const existing = await cutReviews(ctx, video._id);
    for (const { email, shareLinkId } of existing) {
      if (shareLinkId && people.has(email)) {
        throw new ConvexError(`${email} already has this version. Send the email again instead.`);
      }
    }
    if (existing.length + people.size > MAX_REVIEWS_PER_CUT) {
      throw new ConvexError("Too many people were asked about this version.");
    }
    await checkSending(ctx, project.teamId, people.size);
    const now = Date.now();
    // Asking someone again, after their access ended, replaces what they said before.
    for (const review of existing) {
      if (people.has(review.email) && counts(review)) {
        await ctx.db.patch(review._id, { cancelledAt: now });
      }
    }
    for (const [email, name] of people) {
      const reviewId = await ctx.db.insert("videoReviews", {
        videoId: video._id,
        email,
        name,
        message,
        sentByClerkId: user.subject,
        sentByName: identityName(user),
        sentByEmail: identityEmail(user),
        sentAt: now,
        deliveryState: "queued",
        deliveryAt: 0,
      });
      await giveNewLink(ctx, (await ctx.db.get(reviewId))!);
      await queueDelivery(ctx, reviewId);
    }
    await syncWorkflowStatus(ctx, video._id);
    return null;
  },
});

/** Gives a request a fresh link. Any link it had before stops answering it. */
async function giveNewLink(ctx: MutationCtx, review: Doc<"videoReviews">) {
  const token = await generateShareToken(ctx);
  const shareLinkId = await ctx.db.insert("shareLinks", {
    videoId: review.videoId,
    token,
    createdByClerkId: review.sentByClerkId,
    createdByName: review.sentByName,
    expiresAt: Date.now() + LINK_LIFETIME_MS,
    allowDownload: false,
    viewCount: 0,
    reviewer: { email: review.email, name: review.name },
    reviewId: review._id,
  });
  await ctx.db.patch(review._id, { shareLinkId });
  return token;
}

/** See queueDelivery in scriptSending.ts: one attempt at a time, named by its time. */
async function queueDelivery(ctx: MutationCtx, reviewId: Id<"videoReviews">) {
  const review = await ctx.db.get(reviewId);
  const queuedAt = Math.max(Date.now(), (review?.deliveryAt ?? 0) + 1);
  await ctx.db.patch(reviewId, { deliveryState: "queued", deliveryAt: queuedAt });
  await ctx.scheduler.runAfter(0, internal.videoReviews.deliver, { reviewId, queuedAt });
  await ctx.scheduler.runAfter(DELIVERY_TIMEOUT_MS, internal.videoReviews.recordDelivery, {
    reviewId,
    queuedAt,
    state: "failed",
  });
}

async function requireReview(ctx: MutationCtx, reviewId: Id<"videoReviews">) {
  const review = await ctx.db.get(reviewId);
  if (!review) throw new ConvexError("That person is no longer on this video.");
  const access = await requireVideoAccess(ctx, review.videoId, "member");
  return { ...access, review };
}

export const resend = mutation({
  args: { reviewId: v.id("videoReviews") },
  returns: v.null(),
  handler: async (ctx, { reviewId }) => {
    const { review, project } = await requireReview(ctx, reviewId);
    if (!review.shareLinkId) throw new ConvexError("That person is no longer on this video.");
    if (review.deliveryState === "queued") {
      throw new ConvexError("That email is already on its way. Give it a minute.");
    }
    await checkSending(ctx, project.teamId, 1);
    await queueDelivery(ctx, reviewId);
    return null;
  },
});

/** Ends someone's access. An answer they already gave stays and still counts. */
export const cancel = mutation({
  args: { reviewId: v.id("videoReviews") },
  returns: v.null(),
  handler: async (ctx, { reviewId }) => {
    const { review } = await requireReview(ctx, reviewId);
    if (review.shareLinkId) {
      await endShareAccessGrants(ctx, review.shareLinkId);
      await ctx.db.delete(review.shareLinkId);
    }
    await ctx.db.patch(reviewId, {
      shareLinkId: undefined,
      ...(review.outcome ? {} : { cancelledAt: Date.now() }),
    });
    await syncWorkflowStatus(ctx, review.videoId);
    return null;
  },
});

/**
 * What the email says, or null when this attempt, the person or the video is gone.
 * A link that ran out is replaced, never revived: an old email, or whoever it was
 * forwarded to, must not get its access back.
 */
export const startDelivery = internalMutation({
  args: attempt,
  handler: async (ctx, { reviewId, queuedAt }) => {
    const review = await ctx.db.get(reviewId);
    if (!review?.shareLinkId || review.deliveryAt !== queuedAt) return null;
    if (review.deliveryState !== "queued") return null; // Given up on, and shown as failed.
    const [link, video] = await Promise.all([
      ctx.db.get(review.shareLinkId),
      ctx.db.get(review.videoId),
    ]);
    if (!link || !video) return null;
    let { token } = link;
    if (link.expiresAt && link.expiresAt <= Date.now()) {
      token = await giveNewLink(ctx, review);
    } else {
      await ctx.db.patch(link._id, { expiresAt: Date.now() + LINK_LIFETIME_MS });
    }
    return {
      to: review.email,
      token,
      senderName: review.sentByName,
      senderEmail: review.sentByEmail,
      title: video.title,
      versionNumber: normalizeVersionNumber(video),
      message: review.message ?? null,
    };
  },
});

/** Also the timeout: after an attempt reported back, or was replaced, it does nothing. */
export const recordDelivery = internalMutation({
  args: { ...attempt, state: v.union(v.literal("sent"), v.literal("failed")) },
  returns: v.null(),
  handler: async (ctx, { reviewId, queuedAt, state }) => {
    const review = await ctx.db.get(reviewId);
    if (review?.deliveryState === "queued" && review.deliveryAt === queuedAt) {
      await ctx.db.patch(reviewId, { deliveryState: state });
    }
    return null;
  },
});

export const deliver = internalAction({
  args: attempt,
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const mail = await ctx.runMutation(internal.videoReviews.startDelivery, args);
    if (!mail) return null;
    const sent = await trySend({
      to: mail.to,
      replyTo: mail.senderEmail || undefined,
      email: cutReviewEmail({ ...mail, url: `${appOrigin()}/share/${mail.token}` }),
    });
    await ctx.runMutation(internal.videoReviews.recordDelivery, {
      ...args,
      state: sent ? "sent" : "failed",
    });
    return null;
  },
});

/** For the share page: who this link belongs to. Null on an ordinary link. */
export const forGrant = query({
  args: { grantToken: v.string() },
  handler: async (ctx, { grantToken }) => {
    const shared = await resolveActiveShareGrant(ctx, grantToken);
    const review = shared && (await findReviewByLink(ctx, shared.shareLink));
    if (!shared || !review) return null;
    const comments = await ctx.db
      .query("comments")
      .withIndex("by_video", (q) => q.eq("videoId", shared.video._id))
      .collect();
    return {
      email: review.email,
      name: review.name ?? null,
      message: review.message ?? null,
      sentByName: review.sentByName.includes("@") ? "The team" : review.sentByName,
      versionNumber: normalizeVersionNumber(shared.video),
      isNewest: (await newestReady(ctx, shared.video))._id === shared.video._id,
      noteCount: comments.filter((comment) => comment.reviewId === review._id).length,
      decision: review.outcome ? { outcome: review.outcome } : null,
    };
  },
});

export const decide = mutation({
  args: { grantToken: v.string(), outcome: outcomeValidator, note: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const shared = await resolveActiveShareGrant(ctx, args.grantToken);
    const review = shared && (await findReviewByLink(ctx, shared.shareLink));
    if (!shared || !review) {
      throw new ConvexError("This link has ended. Open the newest email you got.");
    }
    if ((await newestReady(ctx, shared.video))._id !== shared.video._id) {
      throw new ConvexError("There's a newer version. This one can't be answered any more.");
    }
    if (review.outcome === args.outcome) return null; // The same answer, sent twice.
    if (review.outcome) throw new ConvexError("You already answered this version.");
    const note = cleanText(args.note ?? "", "note");
    if (args.outcome === "changes_requested" && !note) {
      const comments = await ctx.db
        .query("comments")
        .withIndex("by_video", (q) => q.eq("videoId", shared.video._id))
        .collect();
      if (!comments.some((comment) => comment.reviewId === review._id)) {
        throw new ConvexError("Say what should change, here or in a note.");
      }
    }
    await ctx.db.patch(review._id, {
      outcome: args.outcome,
      note: note || undefined,
      decidedAt: Date.now(),
    });
    await syncWorkflowStatus(ctx, shared.video._id);
    await ctx.scheduler.runAfter(0, internal.videoReviews.notifyDecision, {
      reviewId: review._id,
    });
    return null;
  },
});

/** Emails a new link to the address an ended personal link belongs to, and nowhere else. */
export const renew = mutation({
  args: { token: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { token }) => {
    const link = await findShareLinkByToken(ctx, token);
    // Also from a link that was replaced since: the new one goes to the same inbox.
    const review = link?.reviewId ? await ctx.db.get(link.reviewId) : null;
    if (!review?.shareLinkId || !(link?.expiresAt && link.expiresAt <= Date.now())) return false;
    if (!emailConfigured()) {
      throw new ConvexError("We can't send email right now. Ask the person who sent the video.");
    }
    const { ok } = await scriptLimits.limit(ctx, "renewByReviewer", { key: review._id });
    if (!ok) {
      throw new ConvexError("We already sent a few links. Check your inbox and spam folder.");
    }
    if (review.deliveryState !== "queued") await queueDelivery(ctx, review._id);
    return true;
  },
});

export const decisionForEmail = internalQuery({
  args: { reviewId: v.id("videoReviews") },
  handler: async (ctx, { reviewId }) => {
    const review = await ctx.db.get(reviewId);
    if (!review?.outcome || !review.sentByEmail) return null;
    const video = await ctx.db.get(review.videoId);
    const project = video && (await ctx.db.get(video.projectId));
    const team = project && (await ctx.db.get(project.teamId));
    if (!video || !team) return null;
    const membership = await ctx.db
      .query("teamMembers")
      .withIndex("by_team_and_user", (q) =>
        q.eq("teamId", team._id).eq("userClerkId", review.sentByClerkId),
      )
      .unique();
    if (!membership) return null;
    return {
      to: review.sentByEmail,
      reviewerName: review.name ?? review.email,
      title: video.title,
      versionNumber: normalizeVersionNumber(video),
      outcome: review.outcome,
      note: review.note ?? null,
      path: `/dashboard/${team.slug}/${project._id}/${video._id}`,
    };
  },
});

export const notifyDecision = internalAction({
  args: { reviewId: v.id("videoReviews") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const decision = await ctx.runQuery(internal.videoReviews.decisionForEmail, args);
    if (!decision || !emailConfigured()) return null;
    const { to, path, ...content } = decision;
    await trySend({
      to,
      email: decisionEmail({ ...content, kind: "video", url: appOrigin() + path }),
    });
    return null;
  },
});
