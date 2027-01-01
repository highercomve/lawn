import { v } from "convex/values";
import { Doc, Id } from "./_generated/dataModel";
import { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation } from "./functions";
import { internal } from "./_generated/api";
import { generateUniqueToken } from "./security";

type ReadCtx = QueryCtx | MutationCtx;

export const SHARE_ACCESS_GRANT_TTL_MS = 24 * 60 * 60 * 1000;
const GRANT_DELETE_BATCH_SIZE = 200;

/**
 * Whether the team behind a video still exists. Deleting a team removes its
 * videos and links in the background; until then they must not open any more.
 */
export async function videoTeamExists(ctx: Pick<QueryCtx, "db">, video: Doc<"videos">) {
  const project = await ctx.db.get(video.projectId);
  return project !== null && (await ctx.db.get(project.teamId)) !== null;
}

export async function findShareLinkByToken(ctx: ReadCtx, token: string) {
  return await ctx.db
    .query("shareLinks")
    .withIndex("by_token", (q) => q.eq("token", token))
    .unique();
}

/** The request a personal link answers; null for an ordinary link, or one that was replaced. */
export async function findReviewByLink(ctx: ReadCtx, link: Doc<"shareLinks">) {
  const review = link.reviewId ? await ctx.db.get(link.reviewId) : null;
  return review?.shareLinkId === link._id ? review : null;
}

/**
 * Ends the access of everyone who opened a link so far, in bounded batches. The
 * continuation stops at `before`, so it never ends a grant issued afterwards.
 */
export async function endShareAccessGrants(
  ctx: MutationCtx,
  shareLinkId: Id<"shareLinks">,
  before?: number,
) {
  const grants = await ctx.db
    .query("shareAccessGrants")
    .withIndex("by_share_link", (q) => {
      const ofLink = q.eq("shareLinkId", shareLinkId);
      return before === undefined ? ofLink : ofLink.lt("_creationTime", before);
    })
    .take(GRANT_DELETE_BATCH_SIZE);
  for (const grant of grants) {
    await ctx.db.delete(grant._id);
  }
  if (grants.length === GRANT_DELETE_BATCH_SIZE) {
    await ctx.scheduler.runAfter(0, internal.shareAccess.continueEndingGrants, {
      shareLinkId,
      before: before ?? Date.now(),
    });
  }
}

export const continueEndingGrants = internalMutation({
  args: { shareLinkId: v.id("shareLinks"), before: v.number() },
  returns: v.null(),
  handler: async (ctx, { shareLinkId, before }) => {
    await endShareAccessGrants(ctx, shareLinkId, before);
    return null;
  },
});

export async function issueShareAccessGrant(
  ctx: MutationCtx,
  shareLinkId: Id<"shareLinks">,
  ttlMs = SHARE_ACCESS_GRANT_TTL_MS,
) {
  // Expired grants are reaped by a periodic cron (sweepExpiredShareAccessGrants)
  // and when a share link is deleted (endShareAccessGrants), so we
  // don't scan + delete on every single access grant issuance.

  const token = await generateUniqueToken(
    40,
    async (candidate) =>
      (await ctx.db
        .query("shareAccessGrants")
        .withIndex("by_token", (q) => q.eq("token", candidate))
        .unique()) !== null,
    5,
  );

  const now = Date.now();
  await ctx.db.insert("shareAccessGrants", {
    shareLinkId,
    token,
    createdAt: now,
    expiresAt: now + ttlMs,
  });

  return token;
}

export async function resolveActiveShareGrant(
  ctx: ReadCtx,
  grantToken: string,
): Promise<{
  grant: Doc<"shareAccessGrants">;
  shareLink: Doc<"shareLinks">;
  video: Doc<"videos">;
} | null> {
  const grant = await ctx.db
    .query("shareAccessGrants")
    .withIndex("by_token", (q) => q.eq("token", grantToken))
    .unique();

  if (!grant || grant.expiresAt <= Date.now()) {
    return null;
  }

  const shareLink = await ctx.db.get(grant.shareLinkId);
  if (!shareLink) {
    return null;
  }

  if (shareLink.expiresAt && shareLink.expiresAt <= Date.now()) {
    return null;
  }

  const video = await ctx.db.get(shareLink.videoId);
  if (!video || !(await videoTeamExists(ctx, video))) {
    return null;
  }

  return { grant, shareLink, video };
}

/**
 * Deletes a bounded batch of expired share access grants across all links.
 * Reschedules itself when more remain so each invocation stays within Convex's
 * per-transaction limits. Driven by an hourly cron so the hot access-grant
 * path never pays the cleanup cost.
 */
export const sweepExpiredShareAccessGrants = internalMutation({
  args: {},
  returns: v.object({ deleted: v.number() }),
  handler: async (ctx) => {
    const now = Date.now();
    const expired = await ctx.db
      .query("shareAccessGrants")
      .withIndex("by_expires_at", (q) => q.lt("expiresAt", now))
      .take(GRANT_DELETE_BATCH_SIZE);

    for (const grant of expired) {
      await ctx.db.delete(grant._id);
    }

    if (expired.length === GRANT_DELETE_BATCH_SIZE) {
      await ctx.scheduler.runAfter(0, internal.shareAccess.sweepExpiredShareAccessGrants, {});
    }

    return { deleted: expired.length };
  },
});
