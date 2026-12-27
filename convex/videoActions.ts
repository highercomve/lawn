"use node";

import { ConvexError, v, type Infer } from "convex/values";
import { ActionCtx, internalAction } from "./_generated/server";
import { action, agentReadAction } from "./functions";
import { api, internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import { bucketPosterUrl, loadBucketMedia } from "./videoPipeline/bucketDelivery";
import { deleteAllVersionsUnder, retryLater } from "./bucketCleanup";
import {
  abortMultipartUploadSession,
  listMultipartUploadsInitiatedBefore,
  signMultipartUploadParts,
} from "./s3Multipart";
import {
  MAX_SIGN_PARTS_BATCH,
  ORPHANED_MULTIPART_SWEEP_BATCH_SIZE,
  ORPHANED_MULTIPART_UPLOAD_THRESHOLD_MS,
  STALE_UPLOAD_SWEEP_BATCH_SIZE,
  STALE_UPLOAD_THRESHOLD_MS,
} from "./uploadLimits";
import {
  buildSignedBucketObjectUrl,
  buildVideoDownload,
  ORIGINAL_FILE_MISSING_ERROR,
  resolvePlaybackSession,
} from "./videoMedia";
import {
  checkExternalJob,
  reconcileMuxAssets,
  reconcileMuxAssetStatus,
  submitForProcessing,
} from "./videoSubmission";
import { assertUploadIsCurrent, validatePartNumbersOrThrow } from "./videoUploadRules";
import { completeVideoUpload, startVideoUpload } from "./videoUploadSessions";
import { abandonUpload, deleteUploadStorage } from "./videoUploadStorage";

async function requireVideoMemberAccess(
  ctx: ActionCtx,
  videoId: Id<"videos">,
): Promise<Doc<"videos">> {
  const video = (await ctx.runQuery(api.videos.get, { videoId })) as
    (Doc<"videos"> & { role?: string }) | null;
  if (!video || video.role === "viewer") {
    throw new ConvexError("Requires member role or higher");
  }
  return video;
}

// The `key` that initiateVideoUpload returned for the upload the client means.
// Released desktop apps and "Retry processing" leave it out: the file the video
// has now.
const namedUploadKey = v.optional(v.string());

const uploadedPartValidator = v.object({
  partNumber: v.number(),
  etag: v.string(),
});

const initiateVideoUploadReturns = v.union(
  v.object({
    strategy: v.literal("single"),
    url: v.string(),
    key: v.string(),
  }),
  v.object({
    strategy: v.literal("multipart"),
    key: v.string(),
    uploadId: v.string(),
    partSizeBytes: v.number(),
    partCount: v.number(),
    uploadedParts: v.array(uploadedPartValidator),
  }),
  v.object({
    strategy: v.literal("already_uploaded"),
    key: v.string(),
  }),
);

export const initiateVideoUpload = action({
  args: {
    videoId: v.id("videos"),
    filename: v.string(),
    fileSize: v.number(),
    contentType: v.string(),
  },
  returns: initiateVideoUploadReturns,
  handler: async (ctx, args): Promise<Infer<typeof initiateVideoUploadReturns>> => {
    const video = await requireVideoMemberAccess(ctx, args.videoId);
    return await startVideoUpload(ctx, video, args);
  },
});

export const signUploadParts = action({
  args: {
    videoId: v.id("videos"),
    s3Key: namedUploadKey,
    partNumbers: v.array(v.number()),
  },
  returns: v.object({
    parts: v.array(
      v.object({
        partNumber: v.number(),
        url: v.string(),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    const video = await requireVideoMemberAccess(ctx, args.videoId);
    assertUploadIsCurrent(video, args.s3Key);

    if (
      !video.s3Key ||
      !video.s3MultipartUploadId ||
      typeof video.s3MultipartPartCount !== "number"
    ) {
      throw new Error("Multipart upload has not been initiated for this video.");
    }

    validatePartNumbersOrThrow(args.partNumbers, video.s3MultipartPartCount, {
      maxBatchSize: MAX_SIGN_PARTS_BATCH,
    });

    const parts = await signMultipartUploadParts({
      key: video.s3Key,
      uploadId: video.s3MultipartUploadId,
      partNumbers: args.partNumbers,
    });
    await ctx.runMutation(internal.videoUploads.touchUploadActivity, {
      videoId: args.videoId,
      s3Key: video.s3Key,
    });

    return { parts };
  },
});

export const completeMultipartUpload = action({
  args: {
    videoId: v.id("videos"),
    s3Key: namedUploadKey,
    parts: v.array(uploadedPartValidator),
  },
  returns: v.object({
    success: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const video = await requireVideoMemberAccess(ctx, args.videoId);
    assertUploadIsCurrent(video, args.s3Key);
    return await completeVideoUpload(ctx, video, args.parts);
  },
});

export const abortVideoUpload = action({
  args: {
    videoId: v.id("videos"),
    s3Key: namedUploadKey,
  },
  returns: v.object({
    success: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireVideoMemberAccess(ctx, args.videoId);
    // Nothing happens to a video that is already processing or ready: a client
    // that missed the reply to its last upload step may still ask for this.
    await abandonUpload(ctx, args, "Upload cancelled.");

    return { success: true };
  },
});

export const markUploadComplete = action({
  args: {
    videoId: v.id("videos"),
    s3Key: namedUploadKey,
  },
  returns: v.object({
    success: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const video = await requireVideoMemberAccess(ctx, args.videoId);
    assertUploadIsCurrent(video, args.s3Key);
    return await submitForProcessing(ctx, video);
  },
});

export const pollExternalJob = internalAction({
  args: { videoId: v.id("videos"), attempt: v.string(), remaining: v.number() },
  handler: async (ctx, args): Promise<void> => await checkExternalJob(ctx, args),
});

// Removes a deleted video's files: the original upload and everything processed
// for it. Every key is namespaced by the video id, so nothing else is touched.
export const deleteVideoFiles = internalAction({
  args: { videoId: v.id("videos"), attempt: v.optional(v.number()) },
  handler: async (ctx, { videoId, attempt = 0 }): Promise<number> => {
    if (await ctx.runQuery(internal.videoDeletion.videoExists, { videoId })) return 0;
    try {
      let removed = 0;
      for (const prefix of [`videos/${videoId}/`, `review-output/${videoId}/`]) {
        removed += await deleteAllVersionsUnder(prefix);
      }
      return removed;
    } catch (error) {
      await retryLater(
        ctx,
        attempt,
        (delay, next) =>
          ctx.scheduler.runAfter(delay, internal.videoActions.deleteVideoFiles, {
            videoId,
            attempt: next,
          }),
        error,
        `delete the files of video ${videoId}`,
      );
      return 0;
    }
  },
});

// One-off: give bucket-processed videos that predate stored posters a thumbnail.
export const backfillBucketThumbnails = internalAction({
  args: {},
  handler: async (ctx): Promise<number> => {
    const missing = await ctx.runQuery(
      internal.videoProcessing.listBucketVideosWithoutThumbnail,
      {},
    );
    for (const { videoId, posterKey } of missing) {
      await ctx.runMutation(internal.videoProcessing.setBucketThumbnail, {
        videoId,
        thumbnailUrl: bucketPosterUrl(posterKey),
      });
    }
    return missing.length;
  },
});

export const getBucketMedia = internalAction({
  args: { path: v.string() },
  handler: async (_ctx, { path }) => await loadBucketMedia(path),
});

export const markUploadFailed = action({
  args: {
    videoId: v.id("videos"),
    s3Key: namedUploadKey,
  },
  returns: v.object({
    success: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const video = await requireVideoMemberAccess(ctx, args.videoId);

    if (video.status !== "uploading") return { success: true };

    await abandonUpload(ctx, args, "Upload failed before video processing started.");

    return { success: true };
  },
});

export const sweepStaleUploads = internalAction({
  args: {},
  returns: v.object({
    reclaimed: v.number(),
  }),
  handler: async (ctx) => {
    const cutoff = Date.now() - STALE_UPLOAD_THRESHOLD_MS;
    const candidates = await ctx.runQuery(internal.videoUploads.listStaleUploadCandidates, {
      cutoff,
      limit: STALE_UPLOAD_SWEEP_BATCH_SIZE,
    });
    let reclaimed = 0;

    for (const candidate of candidates) {
      const claimed = await ctx.runMutation(internal.videoUploads.claimStaleUpload, {
        videoId: candidate.videoId,
        cutoff,
      });
      if (!claimed) continue;

      try {
        await deleteUploadStorage(claimed.storage);
        reclaimed += 1;
      } catch (error) {
        console.error("Failed to reclaim stale upload", candidate.videoId, error);
      }
    }

    return { reclaimed };
  },
});

export const sweepOrphanedMultipartUploads = internalAction({
  args: {},
  returns: v.object({
    aborted: v.number(),
  }),
  handler: async () => {
    const uploads = await listMultipartUploadsInitiatedBefore({
      cutoff: Date.now() - ORPHANED_MULTIPART_UPLOAD_THRESHOLD_MS,
      limit: ORPHANED_MULTIPART_SWEEP_BATCH_SIZE,
    });
    let aborted = 0;

    for (const upload of uploads) {
      try {
        await abortMultipartUploadSession(upload);
        aborted += 1;
      } catch (error) {
        console.error("Failed to abort orphaned multipart upload", {
          key: upload.key,
          uploadId: upload.uploadId,
          error,
        });
      }
    }

    return { aborted };
  },
});

const muxAssetCheckResultValidator = v.object({
  status: v.union(
    v.literal("preparing"),
    v.literal("ready"),
    v.literal("errored"),
    v.literal("skipped"),
  ),
});

type MuxAssetCheckResult = {
  status: "preparing" | "ready" | "errored" | "skipped";
};

export const checkMuxAssetStatus = action({
  args: {
    videoId: v.id("videos"),
  },
  returns: muxAssetCheckResultValidator,
  handler: async (ctx, args): Promise<MuxAssetCheckResult> => {
    const video = await ctx.runQuery(api.videos.getVideoForPlayback, {
      videoId: args.videoId,
    });
    if (!video || video.status !== "processing" || !video.muxAssetId) {
      return { status: "skipped" as const };
    }

    return await reconcileMuxAssetStatus(ctx, {
      videoId: args.videoId,
      muxAssetId: video.muxAssetId,
    });
  },
});

export const sweepMuxAssetStatuses = internalAction({
  args: {},
  returns: v.object({
    checked: v.number(),
    reconciled: v.number(),
  }),
  handler: async (ctx) => await reconcileMuxAssets(ctx),
});

export const getPlaybackSession = agentReadAction({
  args: { videoId: v.id("videos") },
  returns: v.object({
    url: v.string(),
    posterUrl: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string; posterUrl: string }> => {
    const video = await ctx.runQuery(api.videos.getVideoForPlayback, {
      videoId: args.videoId,
    });

    if (!video || (!video.muxPlaybackId && !video.bucketPlayback) || video.status !== "ready") {
      throw new ConvexError("Video not found or not ready");
    }

    return resolvePlaybackSession(video);
  },
});

export const getPlaybackUrl = agentReadAction({
  args: { videoId: v.id("videos") },
  returns: v.object({
    url: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string }> => {
    const video = await ctx.runQuery(api.videos.getVideoForPlayback, {
      videoId: args.videoId,
    });

    if (!video || (!video.muxPlaybackId && !video.bucketPlayback) || video.status !== "ready") {
      throw new ConvexError("Video not found or not ready");
    }

    return { url: resolvePlaybackSession(video).url };
  },
});

export const getOriginalPlaybackUrl = agentReadAction({
  args: { videoId: v.id("videos") },
  returns: v.object({
    url: v.string(),
    contentType: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string; contentType: string }> => {
    const video = await ctx.runQuery(api.videos.getVideoForPlayback, {
      videoId: args.videoId,
    });

    if (!video || !video.s3Key) {
      throw new ConvexError(ORIGINAL_FILE_MISSING_ERROR);
    }

    const contentType = video.contentType ?? "video/mp4";
    return {
      url: await buildSignedBucketObjectUrl(video.s3Key, {
        expiresIn: 600,
        contentType,
      }),
      contentType,
    };
  },
});

export const getPublicPlaybackSession = action({
  args: { publicId: v.string() },
  returns: v.object({
    url: v.string(),
    posterUrl: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string; posterUrl: string }> => {
    const result = await ctx.runQuery(api.videos.getByPublicId, {
      publicId: args.publicId,
    });

    if (!result?.video || (!result.video.muxPlaybackId && !result.video.bucketPlayback)) {
      throw new ConvexError("Video not found or not ready");
    }

    return resolvePlaybackSession(result.video);
  },
});

export const getSharedPlaybackSession = action({
  args: { grantToken: v.string() },
  returns: v.object({
    url: v.string(),
    posterUrl: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string; posterUrl: string }> => {
    const result = await ctx.runQuery(internal.videos.getSharedVideo, {
      grantToken: args.grantToken,
    });

    if (
      result?.video.status !== "ready" ||
      (!result.video.muxPlaybackId && !result.video.bucketPlayback)
    ) {
      throw new ConvexError("Video not found or not ready");
    }

    return resolvePlaybackSession(result.video);
  },
});

export const getDownloadUrl = agentReadAction({
  args: { videoId: v.id("videos") },
  returns: v.object({
    url: v.string(),
    filename: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string; filename: string }> => {
    const video = await ctx.runQuery(api.videos.getVideoForPlayback, {
      videoId: args.videoId,
    });

    if (!video) {
      throw new ConvexError("Video not found");
    }

    return await buildVideoDownload(video);
  },
});

export const getPublicDownloadUrl = action({
  args: { publicId: v.string() },
  returns: v.object({
    url: v.string(),
    filename: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string; filename: string }> => {
    const result = await ctx.runQuery(api.videos.getByPublicIdForDownload, {
      publicId: args.publicId,
    });

    if (!result?.video) {
      throw new ConvexError("Video not found");
    }

    return await buildVideoDownload(result.video);
  },
});

export const getSharedDownloadUrl = action({
  args: { grantToken: v.string() },
  returns: v.object({
    url: v.string(),
    filename: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string; filename: string }> => {
    const result = await ctx.runQuery(internal.videos.getSharedVideo, {
      grantToken: args.grantToken,
    });

    if (!result?.video) {
      throw new ConvexError("Video not found");
    }

    if (!result.allowDownload) {
      throw new ConvexError("Downloads are disabled for this shared link.");
    }

    return await buildVideoDownload(result.video);
  },
});
