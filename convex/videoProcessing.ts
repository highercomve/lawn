// The processing half of a video's life: from a stored file to a playable one,
// through Mux or an external provider that writes into our bucket.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery } from "./_generated/server";
import { internalMutation } from "./functions";
import { uploadVerdict } from "./videoUploadRules";

// Longer than the submitting action can run (10 minutes), so by then its job or
// asset id is stored or will never arrive.
const UNCONFIRMED_JOB_TIMEOUT_MS = 30 * 60 * 1000;

// Which try at processing a video is on, so that a late reply to an earlier one is
// told apart. A Mux attempt is named by the time it was claimed: nothing else
// writes uploadUpdatedAt while a video is processing.
function currentAttempt(video: Doc<"videos">) {
  return video.externalProcessing?.attempt ?? String(video.uploadUpdatedAt);
}

/** Claims a video for processing. Returns the attempt, or null when it can't be claimed. */
export const markAsProcessing = internalMutation({
  args: {
    videoId: v.id("videos"),
    // The file that was checked. If the upload was cancelled or restarted since,
    // it is no longer this video's file.
    s3Key: v.optional(v.string()),
    external: v.optional(
      v.object({
        provider: v.union(v.literal("coconut"), v.literal("chunkify")),
        attempt: v.string(),
      }),
    ),
  },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const video = await ctx.db.get(args.videoId);
    if (!video || (video.status !== "uploading" && video.status !== "failed")) return null;
    if (args.s3Key !== undefined && uploadVerdict(video, args.s3Key).kind !== "current") {
      return null;
    }
    // Always later than the last claim, so two attempts never share a name.
    const claimedAt = Math.max(Date.now(), (video.uploadUpdatedAt ?? 0) + 1);
    const attempt = args.external?.attempt ?? String(claimedAt);
    await ctx.db.patch(args.videoId, {
      status: "processing",
      externalProcessing: args.external,
      muxAssetId: undefined,
      muxAssetStatus: args.external ? undefined : "preparing",
      uploadError: undefined,
      s3MultipartUploadId: undefined,
      s3MultipartPartSizeBytes: undefined,
      s3MultipartPartCount: undefined,
      uploadUpdatedAt: claimedAt,
      muxLastPolledAt: Date.now(),
    });
    await ctx.scheduler.runAfter(
      UNCONFIRMED_JOB_TIMEOUT_MS,
      internal.videoProcessing.failUnconfirmedExternalJob,
      { videoId: args.videoId, attempt },
    );
    return attempt;
  },
});

export const setExternalJob = internalMutation({
  args: { videoId: v.id("videos"), attempt: v.string(), jobId: v.string() },
  handler: async (ctx, { videoId, attempt, jobId }) => {
    const video = await ctx.db.get(videoId);
    if (video?.status !== "processing" || video.externalProcessing?.attempt !== attempt) return;
    await ctx.db.patch(videoId, {
      externalProcessing: { ...video.externalProcessing, jobId },
      uploadError: undefined,
    });
    await ctx.scheduler.runAfter(15_000, internal.videoActions.pollExternalJob, {
      videoId,
      attempt,
      remaining: 480,
    });
  },
});

// Ends a submission the provider never confirmed: its reply was lost, or the
// action stopped halfway. Without a job or asset id there is nothing to ask about.
// Covers Mux too; the name stays because calls to it are scheduled.
export const failUnconfirmedExternalJob = internalMutation({
  args: { videoId: v.id("videos"), attempt: v.string() },
  handler: async (ctx, { videoId, attempt }) => {
    const video = await ctx.db.get(videoId);
    if (video?.status !== "processing" || currentAttempt(video) !== attempt) return;
    if (video.externalProcessing?.jobId || video.muxAssetId) return;
    await ctx.db.patch(videoId, {
      status: "failed",
      muxAssetStatus: video.externalProcessing ? undefined : "errored",
      uploadError: "Video processing didn't start. Retry processing without re-uploading.",
    });
  },
});

export const getExternalJob = internalQuery({
  args: { videoId: v.id("videos"), attempt: v.string() },
  handler: async (ctx, { videoId, attempt }) => {
    const video = await ctx.db.get(videoId);
    if (video?.status !== "processing" || video.externalProcessing?.attempt !== attempt)
      return null;
    return video.externalProcessing;
  },
});

export const publishExternalJob = internalMutation({
  args: {
    videoId: v.id("videos"),
    attempt: v.string(),
    duration: v.optional(v.number()),
    output: v.optional(
      v.object({ prefix: v.string(), playlistKey: v.string(), posterKey: v.string() }),
    ),
    thumbnailUrl: v.optional(v.string()),
    uploadError: v.optional(v.string()),
  },
  handler: async (ctx, { videoId, attempt, duration, output, thumbnailUrl, uploadError }) => {
    const video = await ctx.db.get(videoId);
    if (video?.status !== "processing" || video.externalProcessing?.attempt !== attempt) return;
    await ctx.db.patch(
      videoId,
      output
        ? {
            status: "ready",
            bucketPlayback: output,
            duration,
            thumbnailUrl,
            uploadError: undefined,
          }
        : {
            status: "failed",
            uploadError: uploadError ?? "Video processing failed. Retry without re-uploading.",
          },
    );
  },
});

// Videos processed before posters were stored as thumbnails.
export const listBucketVideosWithoutThumbnail = internalQuery({
  args: {},
  handler: async (ctx) => {
    const videos = await ctx.db.query("videos").take(2000);
    return videos.flatMap((video) =>
      video.status === "ready" && video.bucketPlayback && !video.thumbnailUrl
        ? [{ videoId: video._id, posterKey: video.bucketPlayback.posterKey }]
        : [],
    );
  },
});

export const setBucketThumbnail = internalMutation({
  args: { videoId: v.id("videos"), thumbnailUrl: v.string() },
  handler: async (ctx, { videoId, thumbnailUrl }) => {
    const video = await ctx.db.get(videoId);
    if (video?.bucketPlayback && !video.thumbnailUrl) await ctx.db.patch(videoId, { thumbnailUrl });
  },
});

// Stores the asset Mux made for one attempt. The submission and Mux's webhook both
// report it, and either can be late. An asset the video doesn't take, because it
// was deleted, gave up waiting or is on a newer attempt, is deleted at Mux.
export const setMuxAssetReference = internalMutation({
  args: {
    videoId: v.id("videos"),
    muxAssetId: v.string(),
    attempt: v.string(),
  },
  handler: async (ctx, args) => {
    const video = await ctx.db.get(args.videoId);
    if (video?.muxAssetId === args.muxAssetId) return;
    if (
      video?.status !== "processing" ||
      video.muxAssetId ||
      currentAttempt(video) !== args.attempt
    ) {
      await ctx.scheduler.runAfter(0, internal.muxActions.deleteAsset, {
        assetId: args.muxAssetId,
      });
      return;
    }
    await ctx.db.patch(args.videoId, {
      muxAssetId: args.muxAssetId,
      muxAssetStatus: "preparing",
      muxLastPolledAt: Date.now(),
    });
  },
});

export const markAsReady = internalMutation({
  args: {
    videoId: v.id("videos"),
    muxAssetId: v.string(),
    muxPlaybackId: v.string(),
    duration: v.optional(v.number()),
    thumbnailUrl: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const video = await ctx.db.get(args.videoId);
    if (!video || video.status !== "processing" || video.muxAssetId !== args.muxAssetId) {
      return false;
    }

    await ctx.db.patch(args.videoId, {
      muxAssetId: args.muxAssetId,
      muxPlaybackId: args.muxPlaybackId,
      muxAssetStatus: "ready",
      duration: args.duration,
      thumbnailUrl: args.thumbnailUrl,
      uploadError: undefined,
      status: "ready",
      s3MultipartUploadId: undefined,
      s3MultipartPartSizeBytes: undefined,
      s3MultipartPartCount: undefined,
      uploadUpdatedAt: Date.now(),
    });
    return true;
  },
});

export const markMuxAssetAsFailed = internalMutation({
  args: {
    videoId: v.id("videos"),
    muxAssetId: v.string(),
    uploadError: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const video = await ctx.db.get(args.videoId);
    if (!video || video.status !== "processing" || video.muxAssetId !== args.muxAssetId) {
      return false;
    }

    await ctx.db.patch(args.videoId, {
      muxAssetStatus: "errored",
      uploadError: args.uploadError,
      status: "failed",
      uploadUpdatedAt: Date.now(),
    });
    return true;
  },
});

// Fails a video whose file couldn't be handed to the processor. The file stays,
// and nothing happens if the video has moved on: another request may have started
// processing it, or a newer upload replaced the file.
export const markSubmissionFailed = internalMutation({
  args: {
    videoId: v.id("videos"),
    s3Key: v.string(),
    status: v.union(v.literal("uploading"), v.literal("processing")),
    uploadError: v.string(),
  },
  handler: async (ctx, args) => {
    const video = await ctx.db.get(args.videoId);
    if (video?.status !== args.status) return;
    if (uploadVerdict(video, args.s3Key).kind !== "current") return;
    await ctx.db.patch(args.videoId, {
      muxAssetStatus: "errored",
      uploadError: args.uploadError,
      status: "failed",
      s3MultipartUploadId: undefined,
      s3MultipartPartSizeBytes: undefined,
      s3MultipartPartCount: undefined,
      uploadUpdatedAt: Date.now(),
    });
  },
});

export const getVideoByMuxAssetId = internalQuery({
  args: {
    muxAssetId: v.string(),
  },
  returns: v.union(
    v.object({
      videoId: v.id("videos"),
    }),
    v.null(),
  ),
  handler: async (ctx, args): Promise<{ videoId: Id<"videos"> } | null> => {
    const video = await ctx.db
      .query("videos")
      .withIndex("by_mux_asset_id", (q) => q.eq("muxAssetId", args.muxAssetId))
      .unique();

    if (!video) return null;
    return { videoId: video._id };
  },
});

export const getMuxProcessingState = internalQuery({
  args: {
    videoId: v.id("videos"),
  },
  handler: async (ctx, args) => {
    const video = await ctx.db.get(args.videoId);
    if (!video || video.status !== "processing" || !video.muxAssetId) {
      return null;
    }

    return {
      muxAssetId: video.muxAssetId,
    };
  },
});

export const claimMuxProcessingCandidates = internalMutation({
  args: {
    limit: v.number(),
  },
  handler: async (ctx, args) => {
    // Order by muxLastPolledAt so the oldest-polled processing videos are
    // checked first, giving fair round-robin distribution across the queue.
    // Take extra headroom because some processing videos may not have a
    // muxAssetId yet (the brief window between markAsProcessing and
    // setMuxAssetReference); those are skipped by the guard below.
    const videos = await ctx.db
      .query("videos")
      .withIndex("by_status_and_mux_last_polled_at", (q) => q.eq("status", "processing"))
      .take(args.limit * 3);

    const claimedAt = Date.now();
    const candidates = [];
    for (const video of videos) {
      if (!video.muxAssetId) {
        // Rotate interrupted processing rows to the back of the queue. Without
        // this write, enough asset-less rows can permanently hide valid work
        // beyond the bounded scan window.
        await ctx.db.patch(video._id, { muxLastPolledAt: claimedAt });
        continue;
      }
      await ctx.db.patch(video._id, { muxLastPolledAt: claimedAt });
      candidates.push({
        videoId: video._id,
        muxAssetId: video.muxAssetId,
      });
      if (candidates.length === args.limit) break;
    }
    return candidates;
  },
});
