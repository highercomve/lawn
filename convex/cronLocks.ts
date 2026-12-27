// Keeps two runs of the same cron job from overlapping. A lock expires by itself
// if its owner never releases it.
import { v } from "convex/values";
import { internalMutation } from "./functions";

export const claimCronLock = internalMutation({
  args: {
    name: v.string(),
    owner: v.string(),
    ttlMs: v.number(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("cronLocks")
      .withIndex("by_name", (q) => q.eq("name", args.name))
      .unique();
    const now = Date.now();
    if (existing && existing.expiresAt > now) {
      return false;
    }

    if (existing) {
      await ctx.db.patch(existing._id, {
        owner: args.owner,
        expiresAt: now + args.ttlMs,
      });
    } else {
      await ctx.db.insert("cronLocks", {
        name: args.name,
        owner: args.owner,
        expiresAt: now + args.ttlMs,
      });
    }
    return true;
  },
});

export const releaseCronLock = internalMutation({
  args: {
    name: v.string(),
    owner: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("cronLocks")
      .withIndex("by_name", (q) => q.eq("name", args.name))
      .unique();
    if (existing?.owner === args.owner) {
      await ctx.db.delete(existing._id);
    }
  },
});
