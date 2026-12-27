// The upload half of a video's life, from an empty row to a stored file. The
// actions that talk to the bucket are in videoActions.ts.
import { ConvexError, v, type Infer } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalQuery, type MutationCtx } from "./_generated/server";
import {
  assertTeamCanStoreBytes,
  assertTeamHasActiveSubscription,
  videoStorageBytes,
} from "./billingHelpers";
import { internalMutation } from "./functions";
import { assertVideoFileSizeAllowed } from "./uploadLimits";
import { deleteVersionAndRenumberStack } from "./videoDeletion";
import {
  hasStoredFile,
  uploadVerdict,
  uploadVerdictValidator,
  type UploadVerdict,
} from "./videoUploadRules";

// A video that is processing, ready or has played can't be uploaded again: its
// playback reference shows the last one when it is "failed".
function canRestartUpload(video: Doc<"videos">) {
  return (
    video.status === "uploading" ||
    (video.status === "failed" && !video.muxPlaybackId && !video.bucketPlayback)
  );
}

// A stored file is what "Retry processing" uses, so a late abort must not remove it.
function isUnfinishedUpload(video: Doc<"videos">) {
  return canRestartUpload(video) && !hasStoredFile(video);
}

function assertCanRestartUpload(video: Doc<"videos">) {
  if (!canRestartUpload(video)) {
    throw new ConvexError("This video is already uploaded. Upload a new version instead.");
  }
}

// What an upload left in the bucket, for the caller to remove once the
// mutation that gave it up has committed.
function uploadStorage(video: Doc<"videos">): UploadStorage {
  if (!video.s3Key) return { kind: "none" };
  if (video.s3MultipartUploadId) {
    return {
      kind: "multipart",
      key: video.s3Key,
      uploadId: video.s3MultipartUploadId,
    };
  }
  return { kind: "object", key: video.s3Key };
}

const uploadStorageValidator = v.union(
  v.object({ kind: v.literal("none") }),
  v.object({ kind: v.literal("object"), key: v.string() }),
  v.object({ kind: v.literal("multipart"), key: v.string(), uploadId: v.string() }),
);

export type UploadStorage = Infer<typeof uploadStorageValidator>;

async function failOrRollbackUpload(ctx: MutationCtx, video: Doc<"videos">, uploadError: string) {
  if (
    video.versionStackId &&
    video.versionNumber !== undefined &&
    video.status !== "ready" &&
    !video.muxAssetId
  ) {
    await deleteVersionAndRenumberStack(ctx, video);
    return true;
  }

  await ctx.db.patch(video._id, {
    muxAssetStatus: "errored",
    uploadError,
    status: "failed",
    s3Key: undefined,
    s3MultipartUploadId: undefined,
    s3MultipartPartSizeBytes: undefined,
    s3MultipartPartCount: undefined,
    fileSize: undefined,
    contentType: undefined,
    uploadUpdatedAt: Date.now(),
  });
  return false;
}

const uploadInfoValidator = v.object({
  videoId: v.id("videos"),
  s3Key: v.string(),
  fileSize: v.number(),
  contentType: v.string(),
  s3MultipartUploadId: v.optional(v.string()),
  s3MultipartPartSizeBytes: v.optional(v.number()),
  s3MultipartPartCount: v.optional(v.number()),
});
export type UploadInfo = Infer<typeof uploadInfoValidator>;

export const setUploadInfo = internalMutation({
  args: uploadInfoValidator.fields,
  returns: uploadStorageValidator,
  handler: async (ctx, args) => {
    const video = await ctx.db.get(args.videoId);
    if (!video) throw new ConvexError("Video not found");
    assertCanRestartUpload(video);

    await ctx.db.patch(args.videoId, {
      s3Key: args.s3Key,
      s3MultipartUploadId: args.s3MultipartUploadId,
      s3MultipartPartSizeBytes: args.s3MultipartPartSizeBytes,
      s3MultipartPartCount: args.s3MultipartPartCount,
      muxUploadId: undefined,
      muxAssetId: undefined,
      muxPlaybackId: undefined,
      externalProcessing: undefined,
      bucketPlayback: undefined,
      muxAssetStatus: "preparing",
      thumbnailUrl: undefined,
      duration: undefined,
      uploadError: undefined,
      fileSize: args.fileSize,
      contentType: args.contentType,
      status: "uploading",
      uploadUpdatedAt: Date.now(),
    });
    return uploadStorage(video);
  },
});

export const assertVideoUploadAllowed = internalQuery({
  args: {
    videoId: v.id("videos"),
    fileSize: v.number(),
  },
  handler: async (ctx, args) => {
    const video = await ctx.db.get(args.videoId);
    if (!video) {
      throw new ConvexError("Video not found");
    }
    assertCanRestartUpload(video);

    const project = await ctx.db.get(video.projectId);
    if (!project) {
      throw new ConvexError("Project not found");
    }
    assertVideoFileSizeAllowed(args.fileSize);

    const incrementalBytes = args.fileSize - videoStorageBytes(video);

    if (incrementalBytes > 0) {
      await assertTeamCanStoreBytes(ctx, project.teamId, incrementalBytes);
    } else {
      await assertTeamHasActiveSubscription(ctx, project.teamId);
    }

    return null;
  },
});

export const getUploadVerdict = internalQuery({
  args: { videoId: v.id("videos"), s3Key: v.string() },
  returns: uploadVerdictValidator,
  handler: async (ctx, args) => {
    const video = await ctx.db.get(args.videoId);
    if (!video) throw new ConvexError("Video not found.");
    return uploadVerdict(video, args.s3Key);
  },
});

// Records what was really stored for an upload, and closes its multipart session.
export const reconcileUploadedObjectMetadata = internalMutation({
  args: {
    videoId: v.id("videos"),
    s3Key: v.string(),
    fileSize: v.number(),
    contentType: v.string(),
  },
  returns: uploadVerdictValidator,
  handler: async (ctx, args): Promise<UploadVerdict> => {
    const video = await ctx.db.get(args.videoId);
    if (!video) {
      throw new ConvexError("Video not found.");
    }
    const verdict = uploadVerdict(video, args.s3Key);
    // Another request may have accepted this same file already.
    if (verdict.kind !== "current" || !canRestartUpload(video)) return verdict;

    const project = await ctx.db.get(video.projectId);
    if (!project) {
      throw new ConvexError("Project not found");
    }

    await assertTeamHasActiveSubscription(ctx, project.teamId);
    const sizeDelta = args.fileSize - videoStorageBytes(video);
    if (sizeDelta > 0) {
      try {
        await assertTeamCanStoreBytes(ctx, project.teamId, sizeDelta);
      } catch (error) {
        // The subscription is active, so this is the storage limit. A new upload
        // that is larger than it said is refused for good. A stored file that is
        // being retried counts already, so only the part that wasn't known needs
        // room; it stays, and passes once the team frees up space.
        if (error instanceof ConvexError && video.status === "uploading") {
          return { kind: "rejected", message: String(error.data) };
        }
        throw error;
      }
    }

    await ctx.db.patch(args.videoId, {
      fileSize: args.fileSize,
      contentType: args.contentType,
      s3MultipartUploadId: undefined,
      s3MultipartPartSizeBytes: undefined,
      s3MultipartPartCount: undefined,
      uploadUpdatedAt: Date.now(),
    });
    return verdict;
  },
});

// Gives up one upload whose stored file can never be accepted. Callers remove
// the returned storage afterwards.
export const rejectUpload = internalMutation({
  args: { videoId: v.id("videos"), s3Key: v.string(), message: v.string() },
  returns: v.object({ verdict: uploadVerdictValidator, storage: uploadStorageValidator }),
  handler: async (ctx, { videoId, s3Key, message }) => {
    const video = await ctx.db.get(videoId);
    if (!video) throw new ConvexError("Video not found.");
    const verdict = uploadVerdict(video, s3Key);
    if (verdict.kind !== "current" || !canRestartUpload(video)) {
      return { verdict, storage: { kind: "none" as const } };
    }

    const storage = uploadStorage(video);
    await failOrRollbackUpload(ctx, video, message);
    return { verdict: { kind: "rejected" as const, message }, storage };
  },
});

// Gives up an unfinished upload. Callers remove the returned storage afterwards,
// so nothing is deleted from the bucket for a video whose file is stored.
export const finalizeAbandonedUpload = internalMutation({
  args: {
    videoId: v.id("videos"),
    // The upload the client means; left out, the one the video has now.
    s3Key: v.optional(v.string()),
    uploadError: v.string(),
  },
  returns: v.object({
    removedVersion: v.boolean(),
    storage: uploadStorageValidator,
  }),
  handler: async (ctx, args) => {
    const video = await ctx.db.get(args.videoId);
    if (!video) {
      return { removedVersion: true, storage: { kind: "none" as const } };
    }
    const isOver = args.s3Key !== undefined && uploadVerdict(video, args.s3Key).kind !== "current";
    if (isOver || !isUnfinishedUpload(video)) {
      return { removedVersion: false, storage: { kind: "none" as const } };
    }

    return {
      storage: uploadStorage(video),
      removedVersion: await failOrRollbackUpload(ctx, video, args.uploadError),
    };
  },
});

export const touchUploadActivity = internalMutation({
  args: {
    videoId: v.id("videos"),
    s3Key: v.string(),
  },
  handler: async (ctx, args) => {
    const video = await ctx.db.get(args.videoId);
    if (video?.status !== "uploading" || uploadVerdict(video, args.s3Key).kind !== "current") {
      return;
    }

    await ctx.db.patch(args.videoId, {
      uploadUpdatedAt: Date.now(),
    });
  },
});

export const listStaleUploadCandidates = internalQuery({
  args: {
    cutoff: v.number(),
    limit: v.number(),
  },
  handler: async (ctx, args) => {
    // New writes always populate uploadUpdatedAt, but retain an explicit
    // compatibility path for uploads created before that field existed.
    const legacyCandidates = await ctx.db
      .query("videos")
      .withIndex("by_status_and_upload_updated_at", (q) =>
        q
          .eq("status", "uploading")
          .eq("uploadUpdatedAt", undefined)
          .lt("_creationTime", args.cutoff),
      )
      .take(args.limit);

    const remaining = args.limit - legacyCandidates.length;
    const datedCandidates =
      remaining > 0
        ? await ctx.db
            .query("videos")
            .withIndex("by_status_and_upload_updated_at", (q) =>
              q
                .eq("status", "uploading")
                .gte("uploadUpdatedAt", 0)
                .lt("uploadUpdatedAt", args.cutoff),
            )
            .take(remaining)
        : [];

    const candidates = [...legacyCandidates, ...datedCandidates];

    return candidates.map((video) => ({ videoId: video._id }));
  },
});

export const claimStaleUpload = internalMutation({
  args: {
    videoId: v.id("videos"),
    cutoff: v.number(),
  },
  handler: async (ctx, args) => {
    const video = await ctx.db.get(args.videoId);
    if (
      !video ||
      video.status !== "uploading" ||
      (video.uploadUpdatedAt ?? video._creationTime) >= args.cutoff
    ) {
      return null;
    }

    const storage = uploadStorage(video);
    const removedVersion = await failOrRollbackUpload(
      ctx,
      video,
      "Upload expired after a period of inactivity.",
    );

    return {
      storage,
      removedVersion,
    };
  },
});
