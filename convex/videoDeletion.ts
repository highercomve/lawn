// Deleting videos with everything that depends on them: comments, share links
// and their grants, and the files in the bucket.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, type MutationCtx } from "./_generated/server";
import { getOrderedStackVersions, VIDEO_STACK_CHAIN_ERROR } from "./videoStacks";

export const VIDEO_DEPENDENT_DELETE_BATCH_DOCS = 8;

async function getPredecessor(ctx: MutationCtx, videoId: Id<"videos">) {
  return await ctx.db
    .query("videos")
    .withIndex("by_superseded_by_video_id", (q) => q.eq("supersededByVideoId", videoId))
    .unique();
}

async function rewireStackBeforeDelete(ctx: MutationCtx, video: Doc<"videos">) {
  if (!video.versionStackId) return;

  const predecessor = await getPredecessor(ctx, video._id);
  if (predecessor) {
    await ctx.db.patch(predecessor._id, {
      supersededByVideoId: video.supersededByVideoId,
    });
  }
}

// Deleting a video record also deletes its files from the bucket, once the
// deletion has committed.
async function scheduleVideoFileCleanup(ctx: MutationCtx, videoId: Id<"videos">) {
  await ctx.scheduler.runAfter(0, internal.videoActions.deleteVideoFiles, { videoId });
}

export async function deleteVideoDependentsBatch(
  ctx: MutationCtx,
  videoId: Id<"videos">,
  maxDocuments: number,
) {
  let remaining = maxDocuments;
  let deleted = 0;

  const comments = await ctx.db
    .query("comments")
    .withIndex("by_video", (q) => q.eq("videoId", videoId))
    .take(remaining);
  for (const comment of comments) {
    await ctx.db.delete(comment._id);
  }
  deleted += comments.length;
  remaining -= comments.length;
  if (remaining === 0) return { deleted, done: false };

  // Before the links: a review whose access ended has none left to be found by.
  for (const table of ["videoReviews", "drawings"] as const) {
    const rows = await ctx.db
      .query(table)
      .withIndex("by_video", (q) => q.eq("videoId", videoId))
      .take(remaining);
    for (const row of rows) await ctx.db.delete(row._id);
    deleted += rows.length;
    remaining -= rows.length;
    if (remaining === 0) return { deleted, done: false };
  }

  while (remaining > 0) {
    const link = await ctx.db
      .query("shareLinks")
      .withIndex("by_video", (q) => q.eq("videoId", videoId))
      .first();
    if (!link) {
      return { deleted, done: true };
    }

    const grants = await ctx.db
      .query("shareAccessGrants")
      .withIndex("by_share_link", (q) => q.eq("shareLinkId", link._id))
      .take(remaining);
    for (const grant of grants) {
      await ctx.db.delete(grant._id);
    }
    deleted += grants.length;
    remaining -= grants.length;
    if (remaining === 0) return { deleted, done: false };

    await ctx.db.delete(link._id);
    deleted++;
    remaining--;
  }

  return { deleted, done: false };
}

/**
 * Deletes up to `maxDocuments` records belonging to a video. The video itself
 * is removed only after its comments, share links, and access grants are gone.
 */
export async function deleteVideoAndDependentsBatch(
  ctx: MutationCtx,
  videoId: Id<"videos">,
  maxDocuments: number,
): Promise<{ deleted: number; done: boolean }> {
  const video = await ctx.db.get(videoId);
  if (!video) return { deleted: 0, done: true };

  // `done` means there was budget left over, so the video itself still fits.
  const dependents = await deleteVideoDependentsBatch(ctx, videoId, maxDocuments);
  if (!dependents.done) return dependents;

  await rewireStackBeforeDelete(ctx, video);
  await ctx.db.delete(videoId);
  await scheduleVideoFileCleanup(ctx, videoId);
  return { deleted: dependents.deleted + 1, done: true };
}

export async function deleteVersionAndRenumberStack(ctx: MutationCtx, video: Doc<"videos">) {
  const { oldestToNewest } = await getOrderedStackVersions(ctx, video);
  const targetIndex = oldestToNewest.findIndex((stackVersion) => stackVersion._id === video._id);
  if (targetIndex === -1) {
    throw new Error(VIDEO_STACK_CHAIN_ERROR);
  }

  const replacementVideoId =
    oldestToNewest[targetIndex + 1]?._id ?? oldestToNewest[targetIndex - 1]?._id ?? null;
  const survivors = oldestToNewest.filter((stackVersion) => stackVersion._id !== video._id);

  if (video.versionStackId) {
    await Promise.all(
      survivors.map((survivor, index) =>
        ctx.db.patch(survivor._id, {
          versionStackId: video.versionStackId,
          versionNumber: index + 1,
          supersededByVideoId: survivors[index + 1]?._id,
        }),
      ),
    );
  }

  await ctx.db.delete(video._id);
  await scheduleVideoFileCleanup(ctx, video._id);
  const dependents = await deleteVideoDependentsBatch(
    ctx,
    video._id,
    VIDEO_DEPENDENT_DELETE_BATCH_DOCS,
  );
  if (!dependents.done) {
    await ctx.scheduler.runAfter(0, internal.videos.continueVideoDelete, { videoId: video._id });
  }
  return replacementVideoId;
}

export async function deleteStackVersions(ctx: MutationCtx, versionIds: Id<"videos">[]) {
  for (const versionId of versionIds) {
    await ctx.db.delete(versionId);
    await scheduleVideoFileCleanup(ctx, versionId);
    await ctx.scheduler.runAfter(0, internal.videos.continueVideoDelete, { videoId: versionId });
  }
}

// Of the given strings, the ones that are ids of existing videos.
export const existingVideoIds = internalQuery({
  args: { ids: v.array(v.string()) },
  handler: async (ctx, { ids }) => {
    const live: string[] = [];
    for (const id of ids) {
      const videoId = ctx.db.normalizeId("videos", id);
      if (videoId && (await ctx.db.get(videoId))) live.push(id);
    }
    return live;
  },
});

export const videoExists = internalQuery({
  args: { videoId: v.id("videos") },
  handler: async (ctx, { videoId }) => (await ctx.db.get(videoId)) !== null,
});
