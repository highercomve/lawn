// Sending a script for review: freezing a version, asking people about it, and
// the emails that carry their links. See "Sending and email" in docs/plans/scripts.md.
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type MutationCtx } from "./_generated/server";
import { randomToken, sha256Hex } from "./accessTokens";
import { identityEmail, identityName } from "./auth";
import { assertTeamHasActiveSubscription } from "./billingHelpers";
import { internalMutation, mutation } from "./functions";
import { appOrigin, emailConfigured, sendEmail } from "./resend";
import { decisionEmail, reviewRequestEmail } from "./scriptEmails";
import {
  cleanEmail,
  cleanText,
  findVersion,
  LINK_LIFETIME_MS,
  MAX_REVIEWERS_PER_SEND,
  MAX_VERSIONS,
  requireScriptAccess,
  scriptLimits,
} from "./scriptModel";

const EMAIL_TIMEOUT_MS = 10_000;
export const DELIVERY_TIMEOUT_MS = 2 * 60_000;
const attempt = { requestId: v.id("scriptRequests"), queuedAt: v.number() };

export async function checkSending(ctx: MutationCtx, teamId: Id<"teams">, count: number) {
  await assertTeamHasActiveSubscription(ctx, teamId);
  if (!emailConfigured()) {
    throw new ConvexError("Email isn't set up on this server, so nothing was sent.");
  }
  const { ok } = await scriptLimits.limit(ctx, "sendByTeam", { key: teamId, count });
  if (!ok) throw new ConvexError("Your team has sent a lot of reviews. Try again in an hour.");
}

export const reviewersValidator = v.array(
  v.object({ email: v.string(), name: v.optional(v.string()) }),
);

/** The people to ask, by address, each once. */
export function cleanReviewers(reviewers: Infer<typeof reviewersValidator>) {
  const people = new Map<string, string | undefined>();
  for (const { email, name } of reviewers) {
    people.set(cleanEmail(email), name?.trim().replace(/\s+/g, " ").slice(0, 80) || undefined);
  }
  if (people.size === 0) throw new ConvexError("Add at least one email address.");
  if (people.size > MAX_REVIEWERS_PER_SEND) {
    throw new ConvexError(`Send to up to ${MAX_REVIEWERS_PER_SEND} people at a time.`);
  }
  return people;
}

/** Freezes the draft as the next version and emails everyone who should read it. */
export const send = mutation({
  args: {
    scriptId: v.id("scripts"),
    // Both must still be current: what is sent is what was on screen, once.
    draftRevision: v.number(),
    expectedLatestVersion: v.number(),
    reviewers: reviewersValidator,
    message: v.optional(v.string()),
  },
  returns: v.object({ number: v.number() }),
  handler: async (ctx, args) => {
    const { user, script } = await requireScriptAccess(ctx, args.scriptId, "member");
    if (
      script.draftRevision !== args.draftRevision ||
      script.latestVersion !== args.expectedLatestVersion
    ) {
      throw new ConvexError(
        "The script changed while this was open. Cancel to read it first, or send it as it is now.",
      );
    }
    const body = await ctx.db.get(script.draftBodyId);
    if (
      !body?.scenes.some((scene) => scene.picture.trim() || scene.sound.trim() || scene.frameId)
    ) {
      throw new ConvexError("Write at least one scene before sending.");
    }
    const people = cleanReviewers(args.reviewers);
    const number = script.latestVersion + 1;
    if (number > MAX_VERSIONS) throw new ConvexError("This script has reached its version limit.");
    await checkSending(ctx, script.teamId, people.size);

    const bodyId = await ctx.db.insert("scriptBodies", {
      scriptId: script._id,
      scenes: body.scenes,
    });
    await ctx.db.insert("scriptVersions", {
      scriptId: script._id,
      number,
      title: script.title,
      bodyId,
      message: cleanText(args.message ?? "", "message") || undefined,
      sentByClerkId: user.subject,
      sentByName: identityName(user),
      sentByEmail: identityEmail(user),
      sentAt: Date.now(),
    });
    await ctx.db.patch(script._id, {
      latestVersion: number,
      sentRevision: script.draftRevision,
    });
    for (const [email, name] of people) {
      const reviewerId = await upsertReviewer(ctx, script._id, email, name);
      const requestId = await ctx.db.insert("scriptRequests", {
        scriptId: script._id,
        versionNumber: number,
        reviewerId,
        deliveryState: "queued",
        deliveryAt: Date.now(),
      });
      await queueDelivery(ctx, requestId);
    }
    return { number };
  },
});

/**
 * Sends a request's email now, and gives up on it if its action never reports back.
 * `queuedAt` names this attempt: one that was replaced since stops, or is ignored.
 */
export async function queueDelivery(ctx: MutationCtx, requestId: Id<"scriptRequests">) {
  const previous = await ctx.db.get(requestId);
  const queuedAt = Math.max(Date.now(), (previous?.deliveryAt ?? 0) + 1);
  await ctx.db.patch(requestId, { deliveryState: "queued", deliveryAt: queuedAt });
  await ctx.scheduler.runAfter(0, internal.scriptSending.deliver, { requestId, queuedAt });
  await ctx.scheduler.runAfter(DELIVERY_TIMEOUT_MS, internal.scriptSending.giveUpDelivery, {
    requestId,
    queuedAt,
  });
}

export const giveUpDelivery = internalMutation({
  args: attempt,
  returns: v.null(),
  handler: async (ctx, { requestId, queuedAt }) => {
    const request = await ctx.db.get(requestId);
    if (request?.deliveryState === "queued" && request.deliveryAt === queuedAt) {
      await ctx.db.patch(requestId, { deliveryState: "failed" });
    }
    return null;
  },
});

async function upsertReviewer(
  ctx: MutationCtx,
  scriptId: Id<"scripts">,
  email: string,
  name: string | undefined,
) {
  const existing = await ctx.db
    .query("scriptReviewers")
    .withIndex("by_script_and_email", (q) => q.eq("scriptId", scriptId).eq("email", email))
    .unique();
  if (!existing) return await ctx.db.insert("scriptReviewers", { scriptId, email, name });
  await ctx.db.patch(existing._id, { name: name ?? existing.name, removedAt: undefined });
  return existing._id;
}

/** Emails a fresh link for a version someone was already asked about. */
export const resend = mutation({
  args: { requestId: v.id("scriptRequests") },
  returns: v.null(),
  handler: async (ctx, { requestId }) => {
    const request = await ctx.db.get(requestId);
    if (!request) throw new ConvexError("That reviewer is no longer on this script.");
    const { script } = await requireScriptAccess(ctx, request.scriptId, "member");
    const reviewer = await ctx.db.get(request.reviewerId);
    if (request.cancelledAt !== undefined || !reviewer || reviewer.removedAt !== undefined) {
      throw new ConvexError("That reviewer is no longer on this script.");
    }
    if (request.deliveryState === "queued") {
      throw new ConvexError("That email is already on its way. Give it a minute.");
    }
    await checkSending(ctx, script.teamId, 1);
    await queueDelivery(ctx, requestId);
    return null;
  },
});

/** Ends someone's access. What they already decided and wrote stays. */
export const removeReviewer = mutation({
  args: { reviewerId: v.id("scriptReviewers") },
  returns: v.null(),
  handler: async (ctx, { reviewerId }) => {
    const reviewer = await ctx.db.get(reviewerId);
    if (!reviewer) return null;
    await requireScriptAccess(ctx, reviewer.scriptId, "member");
    const now = Date.now();
    await ctx.db.patch(reviewerId, { removedAt: now });
    const links = await ctx.db
      .query("scriptReviewLinks")
      .withIndex("by_reviewer", (q) => q.eq("reviewerId", reviewerId))
      .collect();
    for (const link of links) await ctx.db.delete(link._id);
    const requests = await ctx.db
      .query("scriptRequests")
      .withIndex("by_reviewer_and_version", (q) => q.eq("reviewerId", reviewerId))
      .collect();
    for (const request of requests) {
      if (!request.outcome && request.cancelledAt === undefined) {
        await ctx.db.patch(request._id, { cancelledAt: now });
      }
    }
    return null;
  },
});

/**
 * Stores a link for a request and returns what its email says, or null when the
 * person was removed or the script deleted since. Links that ended are cleared.
 */
export const issueLink = internalMutation({
  args: { ...attempt, tokenDigest: v.string() },
  handler: async (ctx, { requestId, queuedAt, tokenDigest }) => {
    const request = await ctx.db.get(requestId);
    if (!request || request.cancelledAt !== undefined) return null;
    if (request.deliveryAt !== queuedAt || request.deliveryState !== "queued") return null;
    const [reviewer, script, version] = await Promise.all([
      ctx.db.get(request.reviewerId),
      ctx.db.get(request.scriptId),
      findVersion(ctx, request.scriptId, request.versionNumber),
    ]);
    if (!reviewer || reviewer.removedAt !== undefined) return null;
    if (!script || script.deletingAt !== undefined || !version) return null;
    const now = Date.now();
    const links = await ctx.db
      .query("scriptReviewLinks")
      .withIndex("by_reviewer", (q) => q.eq("reviewerId", reviewer._id))
      .collect();
    // Keep recently ended ones: they can still ask for a new email.
    for (const link of links) {
      if (link.expiresAt + LINK_LIFETIME_MS < now) await ctx.db.delete(link._id);
    }
    await ctx.db.insert("scriptReviewLinks", {
      reviewerId: reviewer._id,
      tokenDigest,
      expiresAt: now + LINK_LIFETIME_MS,
    });
    return {
      to: reviewer.email,
      senderName: version.sentByName,
      senderEmail: version.sentByEmail,
      title: version.title,
      versionNumber: version.number,
      message: version.message ?? null,
    };
  },
});

export const recordDelivery = internalMutation({
  args: {
    ...attempt,
    state: v.union(v.literal("sent"), v.literal("failed")),
  },
  returns: v.null(),
  handler: async (ctx, { requestId, queuedAt, state }) => {
    const request = await ctx.db.get(requestId);
    if (request?.deliveryAt === queuedAt) {
      await ctx.db.patch(requestId, { deliveryState: state });
    }
    return null;
  },
});

export const deliver = internalAction({
  args: attempt,
  returns: v.null(),
  handler: async (ctx, { requestId, queuedAt }): Promise<null> => {
    // Made here and mailed: the database only ever sees its digest.
    const token = randomToken();
    const mail = await ctx.runMutation(internal.scriptSending.issueLink, {
      requestId,
      queuedAt,
      tokenDigest: await sha256Hex(token),
    });
    if (!mail) return null;
    const sent = await trySend({
      to: mail.to,
      replyTo: mail.senderEmail || undefined,
      email: reviewRequestEmail({ ...mail, url: `${appOrigin()}/review/${token}` }),
    });
    await ctx.runMutation(internal.scriptSending.recordDelivery, {
      requestId,
      queuedAt,
      state: sent ? "sent" : "failed",
    });
    return null;
  },
});

export async function trySend(mail: Omit<Parameters<typeof sendEmail>[0], "signal">) {
  try {
    const result = await sendEmail({ ...mail, signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS) });
    if (!result.ok) console.error("Script email refused", result.error);
    return result.ok;
  } catch (error) {
    console.error("Script email failed", error instanceof Error ? error.name : "unknown");
    return false;
  }
}

/** Tells the person who sent a version what its reviewer decided, if they're still on the team. */
export const notifyDecision = internalAction({
  args: { requestId: v.id("scriptRequests") },
  returns: v.null(),
  handler: async (ctx, { requestId }): Promise<null> => {
    const decision = await ctx.runQuery(internal.scriptReview.decisionForEmail, { requestId });
    if (!decision || !emailConfigured()) return null;
    const { to, path, ...content } = decision;
    await trySend({ to, email: decisionEmail({ ...content, url: appOrigin() + path }) });
    return null;
  },
});
