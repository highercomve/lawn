"use node";

// Getting a stored upload processed: handing it to Mux or an external provider,
// and following the job until the video is ready or failed.
import { ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { bucketPosterUrl } from "./videoPipeline/bucketDelivery";
import {
  externalProcessors,
  outputPrefix,
  ProviderRequestError,
  requiredSetting,
  verifyBucketPlayback,
} from "./videoPipeline/external";
import { muxProcessor } from "./videoPipeline/mux";
import { buildSignedBucketObjectUrl } from "./videoMedia";
import { uploadOverError } from "./videoUploadRules";
import {
  acceptStoredUpload,
  requireUploadKey,
  UPLOADED_FILE_MISSING_ERROR,
} from "./videoUploadStorage";

// Clients match this text to offer a retry that doesn't upload the file again.
const PROCESSING_RETRY_ERROR =
  "Video processing failed after upload. Retry processing without re-uploading.";

/** A new attempt with the configured external provider, or undefined for Mux. */
function externalAttempt() {
  const provider = process.env.VIDEO_PROCESSOR ?? "mux";
  if (provider === "mux") return undefined;
  if (provider !== "coconut" && provider !== "chunkify") {
    throw new Error(`Unknown VIDEO_PROCESSOR "${provider}".`);
  }
  requiredSetting("CONVEX_SITE_URL");
  requiredSetting("REVIEW_MEDIA_SIGNING_KEY");
  if (provider === "chunkify") {
    requiredSetting("CHUNKIFY_PROJECT_ACCESS_TOKEN");
    requiredSetting("CHUNKIFY_STORAGE_ID");
  } else {
    requiredSetting("COCONUT_API_KEY");
    requiredSetting("COCONUT_B2_BUCKET_ID");
    requiredSetting("COCONUT_B2_KEY_ID");
    requiredSetting("COCONUT_B2_APPLICATION_KEY");
  }
  return { provider, attempt: crypto.randomUUID() } as const;
}

// Signed URLs carry their permission in the query string; keep it out of logs.
function errorWithoutSignedUrls(error: unknown) {
  const cause =
    error instanceof Error && "cause" in error ? ` (cause: ${String(error.cause)})` : "";
  return `${String(error)}${cause}`.replace(/(https?:\/\/[^\s?"']+)\?[^\s"']+/g, "$1?…");
}

/** The retry message, with the reason when it is one the user can act on. */
function processingRetryError(error: unknown) {
  return new ConvexError(
    error instanceof ConvexError && typeof error.data === "string"
      ? `Video processing failed after upload. ${error.data} Retry processing without re-uploading.`
      : PROCESSING_RETRY_ERROR,
  );
}

/** Checks a finished upload and hands it to the video processor, once. */
export async function submitForProcessing(
  ctx: ActionCtx,
  video: Doc<"videos">,
): Promise<{ success: boolean }> {
  // Repeating this succeeds, so a client that lost the reply isn't told that a
  // good upload failed.
  if (video.status === "processing" || video.status === "ready") return { success: true };
  const upload = { videoId: video._id, s3Key: requireUploadKey(video) };

  // The provider hasn't been called yet, so whatever goes wrong here can be retried.
  const start = await claimForProcessing(ctx, upload, video.contentType).catch(async (error) => {
    console.error("Couldn't start video processing", {
      videoId: video._id,
      cause: errorWithoutSignedUrls(error),
    });
    const retryError = processingRetryError(error);
    await ctx.runMutation(internal.videoProcessing.markSubmissionFailed, {
      ...upload,
      status: "uploading",
      uploadError: retryError.data,
    });
    throw retryError;
  });
  // Nothing is stored: the video stays an unfinished upload, which can be
  // restarted or cancelled.
  if (start.kind === "missing") throw new ConvexError(UPLOADED_FILE_MISSING_ERROR);
  if (start.kind === "superseded" || start.kind === "rejected") throw uploadOverError(start);
  if (start.kind === "current") return { success: true }; // Another request started it.

  const { external, attempt, sourceUrl } = start;
  let muxAssetId: string | undefined;
  try {
    if (external) {
      const jobId = await externalProcessors[external.provider].submit(
        sourceUrl,
        outputPrefix(video._id, external.attempt),
      );
      if (!jobId) throw new Error("Processor did not return a job ID.");
      await ctx.runMutation(internal.videoProcessing.setExternalJob, {
        videoId: video._id,
        attempt: external.attempt,
        jobId,
      });
      return { success: true };
    }
    muxAssetId = (await muxProcessor.submit({ videoId: video._id, attempt, sourceUrl })).id;
    await ctx.runMutation(internal.videoProcessing.setMuxAssetReference, {
      videoId: video._id,
      attempt,
      muxAssetId,
    });
    return { success: true };
  } catch (error) {
    console.error("Video submission failed", {
      videoId: video._id,
      provider: external?.provider ?? "mux",
      attempt,
      cause: errorWithoutSignedUrls(error),
    });
    if (!external) {
      // Mux made the asset, but it couldn't be stored on the video.
      if (muxAssetId) {
        await ctx.scheduler.runAfter(0, internal.muxActions.deleteAsset, { assetId: muxAssetId });
      }
      await ctx.runMutation(internal.videoProcessing.markSubmissionFailed, {
        ...upload,
        status: "processing",
        uploadError: PROCESSING_RETRY_ERROR,
      });
      throw new ConvexError(PROCESSING_RETRY_ERROR);
    }
    if (
      error instanceof ProviderRequestError &&
      [400, 401, 403, 404, 422, 429].includes(error.status)
    ) {
      await ctx.runMutation(internal.videoProcessing.publishExternalJob, {
        videoId: video._id,
        attempt: external.attempt,
      });
      throw new ConvexError(PROCESSING_RETRY_ERROR);
    }
    // The provider may have the job even if its reply was lost, so the video keeps
    // processing until failUnconfirmedExternalJob ends the wait.
    return { success: true };
  }
}

/** Everything that has to work before the provider is called, the claim last. */
async function claimForProcessing(
  ctx: ActionCtx,
  upload: { videoId: Id<"videos">; s3Key: string },
  declaredContentType: string | undefined,
) {
  const external = externalAttempt();
  const accepted = await acceptStoredUpload(ctx, upload, declaredContentType);
  if (accepted.kind !== "current") return accepted;

  const sourceUrl = await buildSignedBucketObjectUrl(upload.s3Key, { expiresIn: 60 * 60 * 24 });
  const attempt = await ctx.runMutation(internal.videoProcessing.markAsProcessing, {
    ...upload,
    external,
  });
  if (attempt === null) return await ctx.runQuery(internal.videoUploads.getUploadVerdict, upload);
  return { kind: "claimed" as const, external, attempt, sourceUrl };
}

/** Asks the provider about a job, and asks again later until it is done. */
export async function checkExternalJob(
  ctx: ActionCtx,
  { videoId, attempt, remaining }: { videoId: Id<"videos">; attempt: string; remaining: number },
): Promise<void> {
  const job = await ctx.runQuery(internal.videoProcessing.getExternalJob, { videoId, attempt });
  if (!job?.jobId) return;
  try {
    const result = await externalProcessors[job.provider].check(
      job.jobId,
      outputPrefix(videoId, attempt),
    );
    if (result.status === "ready") {
      await verifyBucketPlayback(result.output);
      await ctx.runMutation(internal.videoProcessing.publishExternalJob, {
        videoId,
        attempt,
        output: result.output,
        duration: result.duration,
        thumbnailUrl: bucketPosterUrl(result.output.posterKey),
      });
      return;
    }
    if (result.status === "failed") {
      await ctx.runMutation(internal.videoProcessing.publishExternalJob, { videoId, attempt });
      return;
    }
  } catch (error) {
    console.warn("External video status check failed", {
      videoId,
      provider: job.provider,
      cause: errorWithoutSignedUrls(error),
    });
  }
  // Every 15 s for the first 2 hours, then every 5 minutes for a day.
  if (remaining <= -288) {
    await ctx.runMutation(internal.videoProcessing.publishExternalJob, {
      videoId,
      attempt,
      uploadError: "Video processing took too long. Retry without re-uploading.",
    });
    return;
  }
  await ctx.scheduler.runAfter(
    remaining > 0 ? 15_000 : 300_000,
    internal.videoActions.pollExternalJob,
    { videoId, attempt, remaining: remaining - 1 },
  );
}

export async function reconcileMuxAssetStatus(
  ctx: ActionCtx,
  params: {
    videoId: Id<"videos">;
    muxAssetId: string;
  },
): Promise<{ status: "preparing" | "ready" | "errored" | "skipped" }> {
  const processingVideo = await ctx.runQuery(internal.videoProcessing.getMuxProcessingState, {
    videoId: params.videoId,
  });
  if (!processingVideo || processingVideo.muxAssetId !== params.muxAssetId) {
    return { status: "skipped" as const };
  }

  const asset = await muxProcessor.check(params.muxAssetId);
  if (asset.status === "preparing") {
    return { status: "preparing" as const };
  }

  if (asset.status === "errored") {
    const updated = await ctx.runMutation(internal.videoProcessing.markMuxAssetAsFailed, {
      videoId: params.videoId,
      muxAssetId: params.muxAssetId,
      uploadError: asset.message,
    });
    return {
      status: updated ? ("errored" as const) : ("skipped" as const),
    };
  }

  const updated = await ctx.runMutation(internal.videoProcessing.markAsReady, {
    videoId: params.videoId,
    muxAssetId: params.muxAssetId,
    muxPlaybackId: asset.playbackReference,
    duration: asset.duration,
    thumbnailUrl: asset.posterUrl,
  });
  return {
    status: updated ? ("ready" as const) : ("skipped" as const),
  };
}

const MUX_STATUS_SWEEP_BATCH_SIZE = 10;
const MUX_STATUS_SWEEP_LOCK = "mux-status-sweep";
const MUX_STATUS_SWEEP_LOCK_TTL_MS = 5 * 60 * 1000;

/** Catches Mux assets whose webhook never arrived. */
export async function reconcileMuxAssets(
  ctx: ActionCtx,
): Promise<{ checked: number; reconciled: number }> {
  const lockOwner = crypto.randomUUID();
  const locked = await ctx.runMutation(internal.cronLocks.claimCronLock, {
    name: MUX_STATUS_SWEEP_LOCK,
    owner: lockOwner,
    ttlMs: MUX_STATUS_SWEEP_LOCK_TTL_MS,
  });
  if (!locked) {
    return { checked: 0, reconciled: 0 };
  }

  try {
    const candidates = await ctx.runMutation(
      internal.videoProcessing.claimMuxProcessingCandidates,
      {
        limit: MUX_STATUS_SWEEP_BATCH_SIZE,
      },
    );
    let checked = 0;
    let reconciled = 0;

    for (const candidate of candidates) {
      try {
        const result = await reconcileMuxAssetStatus(ctx, candidate);
        checked += 1;
        if (result.status === "ready" || result.status === "errored") {
          reconciled += 1;
        }
      } catch (error) {
        console.error("Failed to reconcile Mux asset status", {
          videoId: candidate.videoId,
          muxAssetId: candidate.muxAssetId,
          error,
        });
      }
    }

    return { checked, reconciled };
  } finally {
    await ctx.runMutation(internal.cronLocks.releaseCronLock, {
      name: MUX_STATUS_SWEEP_LOCK,
      owner: lockOwner,
    });
  }
}
