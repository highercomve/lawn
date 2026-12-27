// Personal API keys for AI agents (the MCP service, docs/mcp.md).
//
// A key is created on the website, shown once, and stored only as a SHA-256
// hash. The agent trades it at POST /http/agent/token (agentHttp.ts) for a
// short-lived access token limited to the key's scopes.
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { action, internalMutation, mutation } from "./functions";
import { internalQuery, query, type QueryCtx } from "./_generated/server";
import { identityAvatarUrl, identityEmail, identityName, requireWebsiteUser } from "./auth";
import { randomToken, sha256Hex } from "./accessTokens";
import { API_KEY_PREFIX, ENABLED_AGENT_SCOPES, isAgentScope, type AgentScope } from "./agentScopes";

const MAX_KEY_NAME = 60;
const MAX_ACTIVE_KEYS_PER_USER = 20;
// lastUsedAt is only rewritten when it is older than this, so a busy agent
// doesn't write on every token it asks for.
const LAST_USED_RESOLUTION_MS = 5 * 60 * 1000;
// Characters of the key kept for display: "cr_live_" plus four.
const DISPLAY_PREFIX_LENGTH = API_KEY_PREFIX.length + 4;

const scopeValidator = v.union(
  v.literal("comments:read"),
  v.literal("comments:write"),
  v.literal("versions:write"),
);

/**
 * Creates a key and returns it. This is the only time it can be read: only its
 * hash is stored. An action, not a mutation, so the secret comes from real
 * randomness (mutations are replayed deterministically).
 */
export const create = action({
  args: { name: v.string(), scopes: v.array(scopeValidator) },
  handler: async (ctx, args): Promise<{ key: string; keyId: string }> => {
    const user = await requireWebsiteUser(ctx, "API keys");

    const name = args.name.trim().slice(0, MAX_KEY_NAME);
    if (!name) throw new ConvexError("Give the key a name.");
    const scopes = [...new Set(args.scopes)];
    if (scopes.length === 0) throw new ConvexError("Choose at least one scope.");
    for (const scope of scopes) {
      if (!isAgentScope(scope) || !ENABLED_AGENT_SCOPES.includes(scope)) {
        throw new ConvexError(`The ${scope} scope isn't available yet.`);
      }
    }

    const key = `${API_KEY_PREFIX}${randomToken(32)}`;
    const keyId: string = await ctx.runMutation(internal.apiKeys.insertKey, {
      userClerkId: user.subject,
      userName: identityName(user),
      userEmail: identityEmail(user),
      userPictureUrl: identityAvatarUrl(user),
      name,
      scopes: scopes as AgentScope[],
      keyHash: await sha256Hex(key),
      prefix: key.slice(0, DISPLAY_PREFIX_LENGTH),
    });
    return { key, keyId };
  },
});

export const insertKey = internalMutation({
  args: {
    userClerkId: v.string(),
    userName: v.string(),
    userEmail: v.string(),
    userPictureUrl: v.optional(v.string()),
    name: v.string(),
    scopes: v.array(scopeValidator),
    keyHash: v.string(),
    prefix: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("apiKeys")
      .withIndex("by_user", (q) => q.eq("userClerkId", args.userClerkId))
      .collect();
    if (existing.filter((key) => key.revokedAt === undefined).length >= MAX_ACTIVE_KEYS_PER_USER) {
      throw new ConvexError(
        `You can have up to ${MAX_ACTIVE_KEYS_PER_USER} API keys. Revoke one you no longer use.`,
      );
    }
    return await ctx.db.insert("apiKeys", args);
  },
});

/** The current user's active keys. Never includes the key itself. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireWebsiteUser(ctx, "API keys");
    const keys = await ctx.db
      .query("apiKeys")
      .withIndex("by_user", (q) => q.eq("userClerkId", user.subject))
      .collect();
    return keys
      .filter((key) => key.revokedAt === undefined)
      .sort((a, b) => b._creationTime - a._creationTime)
      .map((key) => ({
        _id: key._id,
        name: key.name,
        prefix: key.prefix,
        scopes: key.scopes,
        createdAt: key._creationTime,
        lastUsedAt: key.lastUsedAt,
      }));
  },
});

export const revoke = mutation({
  args: { keyId: v.id("apiKeys") },
  handler: async (ctx, args) => {
    const user = await requireWebsiteUser(ctx, "API keys");
    const key = await ctx.db.get(args.keyId);
    if (!key || key.userClerkId !== user.subject) {
      throw new ConvexError("API key not found");
    }
    // Access tokens already issued for the key keep working until they expire
    // (AGENT_TOKEN_TTL_SECONDS); the token endpoint refuses it from now on.
    if (key.revokedAt === undefined) {
      await ctx.db.patch(args.keyId, { revokedAt: Date.now() });
    }
  },
});

async function findActiveKey(ctx: QueryCtx, keyHash: string) {
  const key = await ctx.db
    .query("apiKeys")
    .withIndex("by_key_hash", (q) => q.eq("keyHash", keyHash))
    .unique();
  return key?.revokedAt === undefined ? key : null;
}

export const isActiveKey = internalQuery({
  args: { keyHash: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => (await findActiveKey(ctx, args.keyHash)) !== null,
});

/**
 * Trades a key (by hash) for the user it belongs to, for the token endpoint.
 * Returns null for unknown and revoked keys alike.
 */
export const redeemKey = internalMutation({
  args: { keyHash: v.string() },
  handler: async (ctx, args) => {
    const key = await findActiveKey(ctx, args.keyHash);
    if (!key) return null;
    const now = Date.now();
    if (key.lastUsedAt === undefined || key.lastUsedAt < now - LAST_USED_RESOLUTION_MS) {
      await ctx.db.patch(key._id, { lastUsedAt: now });
    }
    return {
      keyId: key._id,
      userClerkId: key.userClerkId,
      name: key.userName,
      email: key.userEmail,
      pictureUrl: key.userPictureUrl,
      scopes: key.scopes,
    };
  },
});
