// Which version of a script each cut follows, so an editor can tell whether a
// cut is still what the client agreed to. A link belongs to the cut's whole
// version stack: uploading cut v2 keeps it.
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { requireVideoAccess } from "./auth";
import { mutation } from "./functions";
import { findVersion, requireScriptAccess, versionRequests, versionStatus } from "./scriptModel";

const MAX_CUTS = 50;

const stackOf = (video: Doc<"videos">) => video.versionStackId ?? video._id;

function findCut(ctx: QueryCtx, stackId: Id<"videos">) {
  return ctx.db
    .query("scriptCuts")
    .withIndex("by_stack", (q) => q.eq("stackId", stackId))
    .unique();
}

async function newestCut(ctx: QueryCtx, stackId: Id<"videos">) {
  const newest = await ctx.db
    .query("videos")
    .withIndex("by_version_stack_id_and_version_number", (q) => q.eq("versionStackId", stackId))
    .order("desc")
    .first();
  return newest ?? (await ctx.db.get(stackId));
}

/** The cuts made from a script. */
export const list = query({
  args: { scriptId: v.id("scripts") },
  handler: async (ctx, { scriptId }) => {
    const { script } = await requireScriptAccess(ctx, scriptId, "viewer");
    const cuts = await ctx.db
      .query("scriptCuts")
      .withIndex("by_script", (q) => q.eq("scriptId", scriptId))
      .take(MAX_CUTS);
    const rows = await Promise.all(
      cuts.map(async (cut) => {
        const video = await newestCut(ctx, cut.stackId);
        // Deleted since, or moved to another project.
        if (video?.projectId !== script.projectId) return [];
        return [
          {
            videoId: video._id,
            title: video.title,
            cutNumber: video.versionNumber ?? 1,
            thumbnailUrl: video.thumbnailUrl ?? null,
            scriptVersion: cut.versionNumber,
          },
        ];
      }),
    );
    return rows.flat();
  },
});

/** The script a cut follows, and whether it changed since. */
export const forVideo = query({
  args: { videoId: v.id("videos") },
  handler: async (ctx, { videoId }) => {
    const { video } = await requireVideoAccess(ctx, videoId);
    const cut = await findCut(ctx, stackOf(video));
    const script = cut ? await ctx.db.get(cut.scriptId) : null;
    if (!cut || !script || script.deletingAt !== undefined) return null;
    if (script.projectId !== video.projectId) return null;
    return {
      scriptId: script._id,
      title: script.title,
      scriptVersion: cut.versionNumber,
      latestVersion: script.latestVersion,
      status: versionStatus(await versionRequests(ctx, script._id, cut.versionNumber)),
    };
  },
});

/** Says that a cut follows a version of a script. Also moves it to a newer version. */
export const link = mutation({
  args: { scriptId: v.id("scripts"), videoId: v.id("videos"), versionNumber: v.number() },
  returns: v.null(),
  handler: async (ctx, { scriptId, videoId, versionNumber }) => {
    const { script } = await requireScriptAccess(ctx, scriptId, "member");
    const { video } = await requireVideoAccess(ctx, videoId, "member");
    if (video.projectId !== script.projectId) {
      throw new ConvexError("Choose a video from the same project.");
    }
    if (!(await findVersion(ctx, scriptId, versionNumber))) {
      throw new ConvexError("Send the script for review before you link a cut to it.");
    }
    const stackId = stackOf(video);
    const existing = await findCut(ctx, stackId);
    if (existing?.scriptId === scriptId) {
      await ctx.db.patch(existing._id, { versionNumber });
      return null;
    }
    if (existing) {
      const other = await ctx.db.get(existing.scriptId);
      if (other && other.deletingAt === undefined && other.projectId === script.projectId) {
        throw new ConvexError(`That cut already follows "${other.title}". Unlink it there first.`);
      }
      await ctx.db.delete(existing._id);
    }
    const cuts = await ctx.db
      .query("scriptCuts")
      .withIndex("by_script", (q) => q.eq("scriptId", scriptId))
      .take(MAX_CUTS);
    if (cuts.length >= MAX_CUTS) {
      // Links outlive a deleted or moved cut, unseen. Clear those before refusing.
      let cleared = 0;
      for (const cut of cuts) {
        const linked = await newestCut(ctx, cut.stackId);
        if (linked?.projectId === script.projectId) continue;
        await ctx.db.delete(cut._id);
        cleared++;
      }
      if (cleared === 0) throw new ConvexError("This script has reached its cut limit.");
    }
    await ctx.db.insert("scriptCuts", { scriptId, stackId, versionNumber });
    return null;
  },
});

export const unlink = mutation({
  args: { videoId: v.id("videos") },
  returns: v.null(),
  handler: async (ctx, { videoId }) => {
    const { video } = await requireVideoAccess(ctx, videoId, "member");
    const cut = await findCut(ctx, stackOf(video));
    if (cut) await ctx.db.delete(cut._id);
    return null;
  },
});
