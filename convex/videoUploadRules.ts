// What cutroom accepts as a video upload. Pure checks, no storage or database.
import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { assertVideoFileSizeAllowed, SINGLE_PUT_MAX_BYTES } from "./uploadLimits";

const ALLOWED_UPLOAD_CONTENT_TYPES = new Set([
  "video/mp4",
  "video/x-m4v",
  "video/quicktime",
  "video/webm",
  "video/x-matroska",
]);

const UNSUPPORTED_FORMAT_ERROR = "Unsupported video format. Allowed: mp4, m4v, mov, webm, mkv.";

export function getExtensionFromKey(key: string, fallback = "mp4") {
  let source = key;
  if (key.startsWith("http://") || key.startsWith("https://")) {
    try {
      source = new URL(key).pathname;
    } catch {
      source = key;
    }
  }

  const ext = source.split(".").pop();
  if (!ext) return fallback;
  if (ext.length > 8 || /[^a-zA-Z0-9]/.test(ext)) return fallback;
  return ext.toLowerCase();
}

export function normalizeContentType(contentType: string | null | undefined): string {
  if (!contentType) return "";
  return contentType.split(";")[0].trim().toLowerCase();
}

function isAllowedUploadContentType(contentType: string): boolean {
  return ALLOWED_UPLOAD_CONTENT_TYPES.has(contentType);
}

export function validateUploadRequestOrThrow(args: { fileSize: number; contentType: string }) {
  if (!Number.isFinite(args.fileSize) || args.fileSize <= 0) {
    throw new ConvexError("Video file size must be greater than zero.");
  }

  assertVideoFileSizeAllowed(args.fileSize);

  const normalizedContentType = normalizeContentType(args.contentType);
  if (!isAllowedUploadContentType(normalizedContentType)) {
    throw new ConvexError(UNSUPPORTED_FORMAT_ERROR);
  }

  return normalizedContentType;
}

export function validateSinglePutSizeOrThrow(fileSize: number) {
  if (fileSize > SINGLE_PUT_MAX_BYTES) {
    throw new Error("Video file requires multipart upload.");
  }
}

/** A new key for every upload: the key is how a late reply is told from a newer upload. */
export function buildVideoObjectKey(videoId: Id<"videos">, filename: string) {
  const ext = getExtensionFromKey(filename);
  return `videos/${videoId}/${crypto.randomUUID()}.${ext}`;
}

export function normalizePartEtag(etag: string) {
  const trimmed = etag.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed;
  }
  return `"${trimmed.replaceAll('"', "")}"`;
}

export function validatePartNumbersOrThrow(
  partNumbers: number[],
  partCount: number,
  options?: { maxBatchSize?: number },
) {
  if (partNumbers.length === 0) {
    throw new Error("At least one part number is required.");
  }
  const maxBatchSize = options?.maxBatchSize;
  if (maxBatchSize !== undefined && partNumbers.length > maxBatchSize) {
    throw new Error(`Cannot sign more than ${maxBatchSize} parts at once.`);
  }

  const seen = new Set<number>();
  for (const partNumber of partNumbers) {
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > partCount) {
      throw new Error("Invalid multipart part number.");
    }
    if (seen.has(partNumber)) {
      throw new Error("Duplicate multipart part number.");
    }
    seen.add(partNumber);
  }
}

type ResumableUpload = {
  s3Key: string;
  s3MultipartUploadId: string;
  s3MultipartPartSizeBytes: number;
  s3MultipartPartCount: number;
};

export function canResumeMultipartUpload<
  T extends Partial<ResumableUpload> & { status: string; fileSize?: number },
>(video: T, fileSize: number): video is T & ResumableUpload {
  return (
    video.status === "uploading" &&
    typeof video.s3Key === "string" &&
    video.s3Key.length > 0 &&
    typeof video.s3MultipartUploadId === "string" &&
    video.s3MultipartUploadId.length > 0 &&
    typeof video.s3MultipartPartSizeBytes === "number" &&
    video.s3MultipartPartSizeBytes > 0 &&
    typeof video.s3MultipartPartCount === "number" &&
    video.s3MultipartPartCount > 0 &&
    video.fileSize === fileSize
  );
}

/**
 * Why a stored file can never be accepted, or null when it can. A file that
 * breaks one of these rules is deleted, so nothing that may pass later belongs here.
 */
export function storedFileProblem(file: { fileSize: number; contentType: string }) {
  if (file.fileSize <= 0) return "The uploaded video file is empty.";
  try {
    assertVideoFileSizeAllowed(file.fileSize);
  } catch (error) {
    if (error instanceof ConvexError) return String(error.data);
    throw error;
  }
  return isAllowedUploadContentType(file.contentType) ? null : UNSUPPORTED_FORMAT_ERROR;
}

/**
 * The video's whole file is in the bucket. A failed video that still has its key,
 * and no open multipart session, has it: processing failed, or the last check
 * couldn't finish. Giving an upload up clears the key.
 */
export function hasStoredFile(
  video: Pick<Doc<"videos">, "status" | "s3Key" | "s3MultipartUploadId">,
) {
  return video.status !== "uploading" && Boolean(video.s3Key) && !video.s3MultipartUploadId;
}

/**
 * Where an upload stands, named by the key it stores its file under:
 * - current: the video still points at it.
 * - superseded: a newer upload has replaced it. Nothing about the video may change.
 * - rejected: it was given up and can never be accepted.
 */
export const uploadVerdictValidator = v.union(
  v.object({ kind: v.literal("current") }),
  v.object({ kind: v.literal("superseded") }),
  v.object({ kind: v.literal("rejected"), message: v.string() }),
);
export type UploadVerdict = Infer<typeof uploadVerdictValidator>;

export function uploadVerdict(
  video: Pick<Doc<"videos">, "s3Key" | "uploadError">,
  s3Key: string,
): UploadVerdict {
  if (video.s3Key === s3Key) return { kind: "current" };
  if (video.s3Key) return { kind: "superseded" };
  return { kind: "rejected", message: video.uploadError ?? "This upload was cancelled." };
}

/** What a client is told about an upload that is over. Clients decide on `code`. */
export function uploadOverError(verdict: Exclude<UploadVerdict, { kind: "current" }>) {
  return new ConvexError(
    verdict.kind === "superseded"
      ? { code: "UPLOAD_SUPERSEDED", message: "A newer upload has replaced this one." }
      : { code: "UPLOAD_REJECTED", message: verdict.message },
  );
}

/**
 * Throws when a client names an upload that is no longer the video's. Released
 * desktop apps and "Retry processing" name none: they mean the file it has now.
 */
export function assertUploadIsCurrent(video: Doc<"videos">, s3Key: string | undefined) {
  if (s3Key === undefined) return;
  const verdict = uploadVerdict(video, s3Key);
  if (verdict.kind !== "current") throw uploadOverError(verdict);
}
