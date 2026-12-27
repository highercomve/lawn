// Desktop app sign-in. The app starts a link request and shows its user code;
// a user signed in on the website approves it; the app then claims a session
// and trades its refresh token for short-lived access tokens (desktopHttp.ts).
// Every code and token is stored only as a SHA-256 hash.
import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { components, internal } from "./_generated/api";
import { ConvexError, v } from "convex/values";
import { internalMutation, mutation } from "./functions";
import { query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { identityAvatarUrl, identityEmail, identityName, requireWebsiteUser } from "./auth";

export const LINK_TTL_MS = 10 * 60 * 1000;
// A session that hasn't asked for a token in this long has to sign in again.
export const SESSION_IDLE_MS = 90 * 24 * 60 * 60 * 1000;
// lastUsedAt is only rewritten when it is older than this, to keep token
// refreshes from writing on every call.
const LAST_USED_RESOLUTION_MS = 5 * 60 * 1000;
const MAX_DEVICE_NAME = 80;

/** Normalizes what a person types: "abcd efgh", "ABCD-EFGH" → "ABCD-EFGH". */
export function normalizeUserCode(input: string) {
  const compact = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return compact.length === 8 ? `${compact.slice(0, 4)}-${compact.slice(4)}` : compact;
}

async function findRequestByUserCode(ctx: QueryCtx | MutationCtx, userCode: string) {
  const requests = await ctx.db
    .query("desktopLinkRequests")
    .withIndex("by_user_code", (q) => q.eq("userCode", normalizeUserCode(userCode)))
    .collect();
  // A code is reused only after its request expired; the newest one counts.
  return requests.sort((a, b) => b._creationTime - a._creationTime)[0] ?? null;
}

const desktopRateLimiter = new RateLimiter(components.rateLimiter, {
  // Per client address, so one client can't stop everyone else from signing in.
  desktopLinkStart: { kind: "fixed window", rate: 20, period: MINUTE },
});

export const createLinkRequest = internalMutation({
  args: {
    deviceCodeHash: v.string(),
    userCode: v.string(),
    deviceName: v.string(),
    clientAddress: v.string(),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const existing = await findRequestByUserCode(ctx, args.userCode);
    if (existing && existing.status === "pending" && existing.expiresAt > now) {
      return { created: false as const };
    }
    const { ok } = await desktopRateLimiter.limit(ctx, "desktopLinkStart", {
      key: args.clientAddress,
    });
    if (!ok) return { created: false as const, rateLimited: true as const };
    const deviceName = args.deviceName.trim().slice(0, MAX_DEVICE_NAME) || "Desktop app";
    await ctx.db.insert("desktopLinkRequests", {
      deviceCodeHash: args.deviceCodeHash,
      userCode: normalizeUserCode(args.userCode),
      deviceName,
      expiresAt: now + LINK_TTL_MS,
      status: "pending",
    });
    return { created: true as const, expiresAt: now + LINK_TTL_MS };
  },
});

/** What the approval page shows for a code. */
export const getLinkRequest = query({
  args: { userCode: v.string() },
  handler: async (ctx, args) => {
    await requireWebsiteUser(ctx, "desktop apps");
    const request = await findRequestByUserCode(ctx, args.userCode);
    if (!request) return null;
    const expired = request.expiresAt <= Date.now();
    return {
      deviceName: request.deviceName,
      status: expired && request.status === "pending" ? ("expired" as const) : request.status,
    };
  },
});

export const approveLink = mutation({
  args: { userCode: v.string() },
  handler: async (ctx, args) => {
    const user = await requireWebsiteUser(ctx, "desktop apps");
    const request = await findRequestByUserCode(ctx, args.userCode);
    if (!request || request.status !== "pending") {
      throw new ConvexError("That code isn't waiting for approval. Check it and try again.");
    }
    if (request.expiresAt <= Date.now()) {
      throw new ConvexError("That code has expired. Start the sign-in again in the app.");
    }
    await ctx.db.patch(request._id, {
      status: "approved",
      userClerkId: user.subject,
      userName: identityName(user),
      userEmail: identityEmail(user),
      userPictureUrl: identityAvatarUrl(user),
    });
    return { deviceName: request.deviceName };
  },
});

export const denyLink = mutation({
  args: { userCode: v.string() },
  handler: async (ctx, args) => {
    await requireWebsiteUser(ctx, "desktop apps");
    const request = await findRequestByUserCode(ctx, args.userCode);
    if (request && request.status === "pending") {
      await ctx.db.patch(request._id, { status: "denied" });
    }
  },
});

type ClaimResult =
  | { status: "pending" | "denied" | "expired" | "invalid" }
  | {
      status: "approved";
      user: { name: string; email: string; pictureUrl?: string };
    };

/** The app polls this with its device code; on approval it gets a session. */
export const claimLink = internalMutation({
  args: { deviceCodeHash: v.string(), refreshTokenHash: v.string() },
  handler: async (ctx, args): Promise<ClaimResult> => {
    const request = await ctx.db
      .query("desktopLinkRequests")
      .withIndex("by_device_code_hash", (q) => q.eq("deviceCodeHash", args.deviceCodeHash))
      .unique();
    if (!request || request.status === "claimed") return { status: "invalid" };
    if (request.status === "denied") return { status: "denied" };
    if (request.expiresAt <= Date.now()) return { status: "expired" };
    if (request.status === "pending") return { status: "pending" };

    const { userClerkId, userName, userEmail, userPictureUrl } = request;
    if (!userClerkId) return { status: "invalid" };
    await ctx.db.insert("desktopSessions", {
      userClerkId,
      userName: userName ?? "",
      userEmail: userEmail ?? "",
      userPictureUrl,
      deviceName: request.deviceName,
      refreshTokenHash: args.refreshTokenHash,
      lastUsedAt: Date.now(),
    });
    await ctx.db.patch(request._id, { status: "claimed" });
    return {
      status: "approved",
      user: { name: userName ?? "", email: userEmail ?? "", pictureUrl: userPictureUrl },
    };
  },
});

/** Looks up a live session by its refresh token for a new access token. */
export const sessionForRefreshToken = internalMutation({
  args: { refreshTokenHash: v.string() },
  handler: async (ctx, args) => {
    const session = await ctx.db
      .query("desktopSessions")
      .withIndex("by_refresh_token_hash", (q) => q.eq("refreshTokenHash", args.refreshTokenHash))
      .unique();
    const now = Date.now();
    if (!session || session.revokedAt !== undefined) return null;
    if (session.lastUsedAt < now - SESSION_IDLE_MS) return null;
    if (session.lastUsedAt < now - LAST_USED_RESOLUTION_MS) {
      await ctx.db.patch(session._id, { lastUsedAt: now });
    }
    return {
      sessionId: session._id,
      userClerkId: session.userClerkId,
      name: session.userName,
      email: session.userEmail,
      pictureUrl: session.userPictureUrl,
    };
  },
});

/** Signs a session out from the app itself (it proves itself with the refresh token). */
export const revokeByRefreshToken = internalMutation({
  args: { refreshTokenHash: v.string() },
  handler: async (ctx, args) => {
    const session = await ctx.db
      .query("desktopSessions")
      .withIndex("by_refresh_token_hash", (q) => q.eq("refreshTokenHash", args.refreshTokenHash))
      .unique();
    if (session && session.revokedAt === undefined) {
      await ctx.db.patch(session._id, { revokedAt: Date.now() });
    }
  },
});

export const listSessions = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireWebsiteUser(ctx, "desktop apps");
    const sessions = await ctx.db
      .query("desktopSessions")
      .withIndex("by_user", (q) => q.eq("userClerkId", user.subject))
      .collect();
    const cutoff = Date.now() - SESSION_IDLE_MS;
    return sessions
      .filter((session) => session.revokedAt === undefined && session.lastUsedAt >= cutoff)
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
      .map((session) => ({
        _id: session._id,
        deviceName: session.deviceName,
        createdAt: session._creationTime,
        lastUsedAt: session.lastUsedAt,
      }));
  },
});

export const revokeSession = mutation({
  args: { sessionId: v.id("desktopSessions") },
  handler: async (ctx, args) => {
    const user = await requireWebsiteUser(ctx, "desktop apps");
    const session = await ctx.db.get(args.sessionId);
    if (!session || session.userClerkId !== user.subject) {
      throw new ConvexError("Desktop app not found");
    }
    if (session.revokedAt === undefined) {
      await ctx.db.patch(args.sessionId, { revokedAt: Date.now() });
    }
  },
});

/** Daily: drop link requests that expired over a day ago. */
export const deleteExpiredLinkRequests = internalMutation({
  args: {},
  handler: async (ctx) => {
    const old = await ctx.db
      .query("desktopLinkRequests")
      .withIndex("by_expires_at", (q) => q.lt("expiresAt", Date.now() - 24 * 60 * 60 * 1000))
      .take(500);
    for (const request of old) await ctx.db.delete(request._id);
    if (old.length === 500) {
      await ctx.scheduler.runAfter(0, internal.desktopAuth.deleteExpiredLinkRequests, {});
    }
    return old.length;
  },
});
