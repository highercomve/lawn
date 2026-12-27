"use node";

// The bucket side of an upload: checking what was stored, and removing what an
// upload left behind once the database has let go of it.
import { HeadObjectCommand, S3ServiceException } from "@aws-sdk/client-s3";
import { ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { deleteAllVersionsOf } from "./bucketCleanup";
import { BUCKET_NAME, getS3Client } from "./s3";
import { abortMultipartUploadSession } from "./s3Multipart";
import type { UploadInfo, UploadStorage } from "./videoUploads";
import {
  normalizeContentType,
  storedFileProblem,
  uploadOverError,
  type UploadVerdict,
} from "./videoUploadRules";

export const UPLOADED_FILE_MISSING_ERROR =
  "The uploaded file isn't in storage. Upload the video again.";

/** What the bucket says about a stored file, or null when there is none. Other errors are thrown. */
async function headStoredObject(key: string) {
  try {
    return await getS3Client().send(new HeadObjectCommand({ Bucket: BUCKET_NAME, Key: key }));
  } catch (error) {
    if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) return null;
    throw error;
  }
}

export async function storedObjectSize(key: string) {
  const head = await headStoredObject(key);
  return head && (head.ContentLength ?? 0);
}

/**
 * Checks the stored file of one upload and records it, or gives the upload up if
 * its file can never be accepted. "missing" means there is no file yet. Anything
 * thrown leaves the file in place, so the caller can ask again.
 */
export async function acceptStoredUpload(
  ctx: ActionCtx,
  upload: { videoId: Id<"videos">; s3Key: string },
  declaredContentType: string | undefined,
): Promise<UploadVerdict | { kind: "missing" }> {
  const head = await headStoredObject(upload.s3Key);
  if (!head) {
    // A replaced or cancelled upload has had its file removed.
    const verdict = await ctx.runQuery(internal.videoUploads.getUploadVerdict, upload);
    return verdict.kind === "current" ? { kind: "missing" } : verdict;
  }
  if (head.ContentLength === undefined) throw new Error("The bucket didn't report a file size.");

  const file = {
    fileSize: head.ContentLength,
    contentType: normalizeContentType(head.ContentType ?? declaredContentType),
  };
  const problem = storedFileProblem(file);
  const verdict: UploadVerdict = problem
    ? { kind: "rejected", message: problem }
    : await ctx.runMutation(internal.videoUploads.reconcileUploadedObjectMetadata, {
        ...upload,
        ...file,
      });
  if (verdict.kind !== "rejected") return verdict;

  const rejected = await ctx.runMutation(internal.videoUploads.rejectUpload, {
    ...upload,
    message: verdict.message,
  });
  try {
    await deleteUploadStorage(rejected.storage);
  } catch (error) {
    console.error("Failed to clean up rejected upload storage", upload.videoId, error);
  }
  return rejected.verdict;
}

/** The key of the upload a video is waiting for. Throws when there is none. */
export function requireUploadKey(video: Doc<"videos">) {
  if (video.s3Key) return video.s3Key;
  // Giving an upload up clears its key. A client that lost that reply asks again.
  if (video.status === "failed" && video.uploadError) {
    throw uploadOverError({ kind: "rejected", message: video.uploadError });
  }
  throw new ConvexError("No upload has been started for this video.");
}

export async function deleteUploadStorage(storage: UploadStorage) {
  if (storage.kind === "none") return;
  if (storage.kind === "multipart") await abortMultipartUploadSession(storage);
  // A multipart upload can already be complete, so its file is removed as well.
  await deleteAllVersionsOf(storage.key);
}

/**
 * Points a video at a new upload, then removes the one it replaces. The mutation
 * refuses when the video has finished uploading in the meantime.
 */
export async function replaceUpload(ctx: ActionCtx, upload: UploadInfo) {
  const replaced = await ctx.runMutation(internal.videoUploads.setUploadInfo, upload);
  try {
    await deleteUploadStorage(replaced);
  } catch (error) {
    console.error("Failed to clean up replaced upload storage", upload.videoId, error);
  }
}

/**
 * Gives up an unfinished upload and removes what it stored. The mutation decides
 * first, so a video whose file is stored, processing or ready keeps it.
 */
export async function abandonUpload(
  ctx: ActionCtx,
  { videoId, s3Key }: { videoId: Id<"videos">; s3Key?: string },
  uploadError: string,
) {
  const { storage } = await ctx.runMutation(internal.videoUploads.finalizeAbandonedUpload, {
    videoId,
    s3Key,
    uploadError,
  });
  try {
    await deleteUploadStorage(storage);
  } catch (error) {
    console.error("Failed to clean up abandoned upload storage", videoId, error);
  }
}
