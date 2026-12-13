// Counts first visits per channel per day. The site sends one anonymous
// channel key (src/lib/signupSource.ts channelKey) on a browser's first visit
// to POST /http/visit; nothing identifies the visitor. Anyone can call the
// endpoint, so keys are validated strictly and the numbers are indicative,
// not audited.
import { v } from "convex/values";
import { internalMutation } from "./functions";

const KEY_PATTERN = /^(ref|utm|site|direct):[a-z0-9._/-]{0,80}$/;

export function isChannelKey(key: string): boolean {
  return KEY_PATTERN.test(key);
}

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export const record = internalMutation({
  args: { key: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const key = args.key.trim();
    if (!isChannelKey(key)) return false;
    const day = utcDay(Date.now());
    const existing = await ctx.db
      .query("visitCounts")
      .withIndex("by_day_and_key", (q) => q.eq("day", day).eq("key", key))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { count: existing.count + 1 });
    } else {
      await ctx.db.insert("visitCounts", { day, key, count: 1 });
    }
    return true;
  },
});
