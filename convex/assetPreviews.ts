// On-demand preview copies of video assets (see the assetPreviews table). The
// website and the desktop app first try to play the original; only when that
// fails do they ask for a preview, and only then is a transcoding job run. A
// file gets at most one job (plus one retry after a failure), however many
// people open it.

import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, type QueryCtx } from "./_generated/server";
import { requireProjectAccess } from "./auth";
import { canMakePreview } from "./assetTypes";
import { assertTeamHasActiveSubscription } from "./billingHelpers";
import { internalMutation } from "./functions";

const provider = v.union(v.literal("chunkify"), v.literal("coconut"));
const output = v.object({ prefix: v.string(), playlistKey: v.string(), posterKey: v.string() });

/** A failed preview may be tried again once, so a provider hiccup isn't final. */
export const MAX_PREVIEW_ATTEMPTS = 2;

async function previewFor(
  ctx: Pick<QueryCtx, "db">,
  sourceKey: string,
): Promise<Doc<"assetPreviews"> | null> {
  return await ctx.db
    .query("assetPreviews")
    .withIndex("by_sourceKey", (q) => q.eq("sourceKey", sourceKey))
    .unique();
}

/** The asset and its preview, for anyone who can see the project. */
export const getForAsset = internalQuery({
  args: { assetId: v.id("projectAssets") },
  handler: async (ctx, { assetId }) => {
    const asset = await ctx.db.get(assetId);
    if (!asset || !asset.ready) throw new ConvexError("Asset not found.");
    await requireProjectAccess(ctx, asset.projectId, "viewer");
    return { asset, preview: await previewFor(ctx, asset.key) };
  },
});

/**
 * Claims the right to start a preview job for an asset. Returns null when one
 * is already preparing or ready (nothing to start), else the preview row to
 * submit. Members only, and the team needs an active plan: a job costs money.
 */
export const claim = internalMutation({
  args: { assetId: v.id("projectAssets"), provider },
  handler: async (
    ctx,
    { assetId, provider },
  ): Promise<{ previewId: Id<"assetPreviews">; sourceKey: string } | null> => {
    const asset = await ctx.db.get(assetId);
    if (!asset || !asset.ready) throw new ConvexError("Asset not found.");
    const { project, user } = await requireProjectAccess(ctx, asset.projectId, "member");
    if (!canMakePreview(asset.filename)) {
      throw new ConvexError("A preview can only be made for video files.");
    }
    const existing = await previewFor(ctx, asset.key);
    if (existing && existing.status !== "failed") return null;
    if (existing && existing.attempts >= MAX_PREVIEW_ATTEMPTS) {
      throw new ConvexError("A preview couldn't be made for this file. Download it to watch it.");
    }
    await assertTeamHasActiveSubscription(ctx, project.teamId);
    if (existing) {
      await ctx.db.patch(existing._id, {
        status: "preparing",
        provider,
        jobId: undefined,
        output: undefined,
        attempts: existing.attempts + 1,
        requestedBy: user.subject,
      });
      return { previewId: existing._id, sourceKey: asset.key };
    }
    const previewId = await ctx.db.insert("assetPreviews", {
      sourceKey: asset.key,
      projectId: asset.projectId,
      provider,
      status: "preparing",
      attempts: 1,
      requestedBy: user.subject,
    });
    return { previewId, sourceKey: asset.key };
  },
});

export const get = internalQuery({
  args: { previewId: v.id("assetPreviews") },
  handler: async (ctx, { previewId }) => await ctx.db.get(previewId),
});

export const setJob = internalMutation({
  args: { previewId: v.id("assetPreviews"), jobId: v.string() },
  handler: async (ctx, { previewId, jobId }) => {
    const preview = await ctx.db.get(previewId);
    if (preview?.status === "preparing") await ctx.db.patch(previewId, { jobId });
  },
});

/** Records the job's outcome: its output when ready, or a failure. */
export const publish = internalMutation({
  args: { previewId: v.id("assetPreviews"), output: v.optional(output) },
  handler: async (ctx, { previewId, output }) => {
    const preview = await ctx.db.get(previewId);
    if (!preview || preview.status !== "preparing") return;
    await ctx.db.patch(previewId, output ? { status: "ready", output } : { status: "failed" });
  },
});

/** Forgets the preview of a deleted asset file (its objects go with the file's). */
export const removeBySourceKey = internalMutation({
  args: { sourceKey: v.string() },
  handler: async (ctx, { sourceKey }) => {
    const preview = await previewFor(ctx, sourceKey);
    if (preview) await ctx.db.delete(preview._id);
  },
});
