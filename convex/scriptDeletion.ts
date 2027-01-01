// Deleting a script with everything that hangs from it, in small batches, and
// clearing uploaded pictures that no script took.
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import type { MutationCtx } from "./_generated/server";
import { internalMutation } from "./functions";

// Bodies are up to 200 KB each, so bytes limit that batch more than rows do.
const BODIES_PER_BATCH = 8;
const ROWS_PER_BATCH = 50;

/** Deletes part of a script. True once the script itself is gone. */
export async function deleteScriptBatch(ctx: MutationCtx, scriptId: Id<"scripts">) {
  const script = await ctx.db.get(scriptId);
  if (!script) return true;
  if (script.deletingAt === undefined) await ctx.db.patch(scriptId, { deletingAt: Date.now() });

  const bodies = await ctx.db
    .query("scriptBodies")
    .withIndex("by_script", (q) => q.eq("scriptId", scriptId))
    .take(BODIES_PER_BATCH);
  for (const body of bodies) await ctx.db.delete(body._id);
  if (bodies.length === BODIES_PER_BATCH) return false;

  const frames = await ctx.db
    .query("scriptFrames")
    .withIndex("by_script", (q) => q.eq("scriptId", scriptId))
    .take(ROWS_PER_BATCH);
  for (const frame of frames) {
    if (await ctx.db.system.get(frame.storageId)) await ctx.storage.delete(frame.storageId);
    await ctx.db.delete(frame._id);
  }
  if (frames.length > 0) {
    const freed = frames.reduce((sum, { size }) => sum + size, 0);
    await ctx.db.patch(scriptId, { pictureBytes: Math.max(0, script.pictureBytes - freed) });
  }
  if (frames.length === ROWS_PER_BATCH) return false;

  const reviewer = await ctx.db
    .query("scriptReviewers")
    .withIndex("by_script_and_email", (q) => q.eq("scriptId", scriptId))
    .first();
  if (reviewer) {
    const links = await ctx.db
      .query("scriptReviewLinks")
      .withIndex("by_reviewer", (q) => q.eq("reviewerId", reviewer._id))
      .take(ROWS_PER_BATCH);
    for (const link of links) await ctx.db.delete(link._id);
    if (links.length < ROWS_PER_BATCH) await ctx.db.delete(reviewer._id);
    return false;
  }

  const rows = [
    ...(await ctx.db
      .query("drawings")
      .withIndex("by_script", (q) => q.eq("scriptId", scriptId))
      .take(ROWS_PER_BATCH)),
    ...(await ctx.db
      .query("scriptCuts")
      .withIndex("by_script", (q) => q.eq("scriptId", scriptId))
      .take(ROWS_PER_BATCH)),
    ...(await ctx.db
      .query("scriptNotes")
      .withIndex("by_script", (q) => q.eq("scriptId", scriptId))
      .take(ROWS_PER_BATCH)),
    ...(await ctx.db
      .query("scriptRequests")
      .withIndex("by_script_and_version", (q) => q.eq("scriptId", scriptId))
      .take(ROWS_PER_BATCH)),
    ...(await ctx.db
      .query("scriptVersions")
      .withIndex("by_script_and_number", (q) => q.eq("scriptId", scriptId))
      .take(ROWS_PER_BATCH)),
  ];
  for (const row of rows) await ctx.db.delete(row._id);
  if (rows.length > 0) return false;

  await ctx.db.delete(scriptId);
  return true;
}

export const continueDelete = internalMutation({
  args: { scriptId: v.id("scripts") },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!(await deleteScriptBatch(ctx, args.scriptId))) {
      await ctx.scheduler.runAfter(0, internal.scriptDeletion.continueDelete, args);
    }
    return null;
  },
});

const UNUSED_AFTER_MS = 24 * 60 * 60 * 1000;
const SWEEP_BATCH = 100;

/**
 * Pictures stored over a day ago that never reached a script: the action that
 * stores them stopped halfway. Scripts are the only user of Convex file storage.
 */
export const sweepUnusedPictures = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { cursor }) => {
    const result = await ctx.db.system
      .query("_storage")
      .paginate({ cursor: cursor ?? null, numItems: SWEEP_BATCH });
    const limit = Date.now() - UNUSED_AFTER_MS;
    for (const file of result.page) {
      if (file._creationTime > limit) continue;
      const frame = await ctx.db
        .query("scriptFrames")
        .withIndex("by_storage_id", (q) => q.eq("storageId", file._id))
        .first();
      if (!frame) await ctx.storage.delete(file._id);
    }
    if (!result.isDone) {
      await ctx.scheduler.runAfter(0, internal.scriptDeletion.sweepUnusedPictures, {
        cursor: result.continueCursor,
      });
    }
    return null;
  },
});
