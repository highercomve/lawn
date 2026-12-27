"use node";

// Starting an upload to the bucket, or picking up an earlier one, and finishing it.
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { BUCKET_NAME, getS3Client } from "./s3";
import {
  completeMultipartUploadSession,
  createMultipartUploadSession,
  getMultipartPlan,
  listMultipartUploadedParts,
  type UploadedPartInfo,
} from "./s3Multipart";
import { PRESIGN_SINGLE_PUT_EXPIRES_SEC, usesMultipartUpload } from "./uploadLimits";
import {
  buildVideoObjectKey,
  canResumeMultipartUpload,
  normalizePartEtag,
  uploadOverError,
  validatePartNumbersOrThrow,
  validateSinglePutSizeOrThrow,
  validateUploadRequestOrThrow,
} from "./videoUploadRules";
import {
  acceptStoredUpload,
  replaceUpload,
  requireUploadKey,
  storedObjectSize,
  UPLOADED_FILE_MISSING_ERROR,
} from "./videoUploadStorage";

export async function startVideoUpload(
  ctx: ActionCtx,
  video: Doc<"videos">,
  args: { filename: string; fileSize: number; contentType: string },
) {
  const normalizedContentType = validateUploadRequestOrThrow({
    fileSize: args.fileSize,
    contentType: args.contentType,
  });
  await ctx.runQuery(internal.videoUploads.assertVideoUploadAllowed, {
    videoId: video._id,
    fileSize: args.fileSize,
  });

  if (usesMultipartUpload(args.fileSize)) {
    // All of it may be stored already, when only the end of the last attempt
    // failed.
    if (
      video.s3Key &&
      video.fileSize === args.fileSize &&
      (await storedObjectSize(video.s3Key)) === args.fileSize
    ) {
      return { strategy: "already_uploaded" as const, key: video.s3Key };
    }

    if (canResumeMultipartUpload(video, args.fileSize)) {
      const uploadedParts = await listMultipartUploadedParts({
        key: video.s3Key,
        uploadId: video.s3MultipartUploadId,
      });
      await ctx.runMutation(internal.videoUploads.touchUploadActivity, {
        videoId: video._id,
        s3Key: video.s3Key,
      });
      return {
        strategy: "multipart" as const,
        key: video.s3Key,
        uploadId: video.s3MultipartUploadId,
        partSizeBytes: video.s3MultipartPartSizeBytes,
        partCount: video.s3MultipartPartCount,
        uploadedParts,
      };
    }

    const key = buildVideoObjectKey(video._id, args.filename);
    const { uploadId } = await createMultipartUploadSession({
      key,
      contentType: normalizedContentType,
    });
    const { partSizeBytes, partCount } = getMultipartPlan(args.fileSize);

    await replaceUpload(ctx, {
      videoId: video._id,
      s3Key: key,
      fileSize: args.fileSize,
      contentType: normalizedContentType,
      s3MultipartUploadId: uploadId,
      s3MultipartPartSizeBytes: partSizeBytes,
      s3MultipartPartCount: partCount,
    });

    return {
      strategy: "multipart" as const,
      key,
      uploadId,
      partSizeBytes,
      partCount,
      uploadedParts: [],
    };
  }

  validateSinglePutSizeOrThrow(args.fileSize);

  const s3 = getS3Client();
  const key = buildVideoObjectKey(video._id, args.filename);
  const command = new PutObjectCommand({
    Bucket: BUCKET_NAME,
    Key: key,
    ContentType: normalizedContentType,
  });
  const url = await getSignedUrl(s3, command, {
    expiresIn: PRESIGN_SINGLE_PUT_EXPIRES_SEC,
  });

  await replaceUpload(ctx, {
    videoId: video._id,
    s3Key: key,
    fileSize: args.fileSize,
    contentType: normalizedContentType,
  });

  return {
    strategy: "single" as const,
    url,
    key,
  };
}

export async function completeVideoUpload(
  ctx: ActionCtx,
  video: Doc<"videos">,
  parts: UploadedPartInfo[],
) {
  // Completing twice succeeds, so a client that lost the reply can repeat it.
  if (video.status === "processing" || video.status === "ready") return { success: true };
  const key = requireUploadKey(video);
  if (!video.s3MultipartUploadId || typeof video.s3MultipartPartCount !== "number") {
    if ((await storedObjectSize(key)) !== null) return { success: true };
    throw new Error("Multipart upload has not been initiated for this video.");
  }

  const partCount = video.s3MultipartPartCount;
  if (parts.length !== partCount) {
    throw new Error("Multipart upload is missing one or more parts.");
  }

  const normalizedParts: UploadedPartInfo[] = parts.map((part) => ({
    partNumber: part.partNumber,
    etag: normalizePartEtag(part.etag),
  }));
  validatePartNumbersOrThrow(
    normalizedParts.map((part) => part.partNumber),
    partCount,
  );

  // An earlier attempt may have completed it and lost the reply. The session is
  // gone then, but the file is there, so the file decides.
  let completionError: unknown;
  try {
    await completeMultipartUploadSession({
      key,
      uploadId: video.s3MultipartUploadId,
      parts: normalizedParts,
    });
  } catch (error) {
    completionError = error;
  }

  const upload = await acceptStoredUpload(
    ctx,
    { videoId: video._id, s3Key: key },
    video.contentType,
  );
  if (upload.kind === "missing") {
    throw completionError ?? new ConvexError(UPLOADED_FILE_MISSING_ERROR);
  }
  if (upload.kind !== "current") throw uploadOverError(upload);
  return { success: true };
}
