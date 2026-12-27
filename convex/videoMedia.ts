"use node";

// Signed links to a video's files, for playing and downloading it.
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { ConvexError } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { buildMuxPlaybackUrl, buildMuxThumbnailUrl } from "./mux";
import { BUCKET_NAME, getS3Client } from "./s3";
import { bucketPlaybackSession } from "./videoPipeline/bucketDelivery";
import { getExtensionFromKey } from "./videoUploadRules";

export const ORIGINAL_FILE_MISSING_ERROR = "Original bucket file not found for this video";

function sanitizeFilename(input: string) {
  const trimmed = input.trim();
  const base = trimmed.length > 0 ? trimmed : "video";
  const sanitized = base
    .replace(/["']/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/_+/g, "_");
  return sanitized.slice(0, 120);
}

function buildDownloadFilename(title: string, key: string) {
  const ext = getExtensionFromKey(key);
  const safeTitle = sanitizeFilename(title);
  return safeTitle.endsWith(`.${ext}`) ? safeTitle : `${safeTitle}.${ext}`;
}

function getDownloadUnavailableMessage(status: string) {
  switch (status) {
    case "uploading":
      return "This video is still uploading and isn't ready to download yet.";
    case "processing":
      return "This video is still processing and isn't ready to download yet.";
    case "failed":
      return "This video couldn't be processed, so it isn't available to download.";
    default:
      return "This video isn't ready to download yet.";
  }
}

function normalizeBucketKey(key: string): string {
  if (key.startsWith("http://") || key.startsWith("https://")) {
    try {
      const pathname = new URL(key).pathname.replace(/^\/+/, "");
      const bucketPrefix = `${BUCKET_NAME}/`;
      return pathname.startsWith(bucketPrefix) ? pathname.slice(bucketPrefix.length) : pathname;
    } catch {
      return key;
    }
  }
  return key;
}

export async function buildSignedBucketObjectUrl(
  key: string,
  options?: {
    expiresIn?: number;
    filename?: string;
    contentType?: string;
  },
): Promise<string> {
  const normalizedKey = normalizeBucketKey(key);
  const s3 = getS3Client();
  const filename = options?.filename;
  const command = new GetObjectCommand({
    Bucket: BUCKET_NAME,
    Key: normalizedKey,
    ResponseContentDisposition: filename ? `attachment; filename="${filename}"` : undefined,
    ResponseContentType: options?.contentType,
  });
  return await getSignedUrl(s3, command, { expiresIn: options?.expiresIn ?? 600 });
}

/** A signed download link for a video's original file, named after its title. */
export async function buildVideoDownload(
  video: Pick<Doc<"videos">, "status" | "s3Key" | "title" | "contentType">,
): Promise<{ url: string; filename: string }> {
  if (video.status !== "ready") {
    throw new ConvexError(getDownloadUnavailableMessage(video.status));
  }
  if (!video.s3Key) {
    throw new ConvexError(ORIGINAL_FILE_MISSING_ERROR);
  }

  const filename = buildDownloadFilename(video.title, video.s3Key);
  return {
    url: await buildSignedBucketObjectUrl(video.s3Key, {
      expiresIn: 600,
      filename,
      contentType: video.contentType ?? "video/mp4",
    }),
    filename,
  };
}

export function resolvePlaybackSession(
  video: Pick<Doc<"videos">, "bucketPlayback" | "muxPlaybackId">,
): { url: string; posterUrl: string } {
  if (video.bucketPlayback) return bucketPlaybackSession(video.bucketPlayback);
  if (!video.muxPlaybackId) throw new Error("Video not ready.");
  return {
    url: buildMuxPlaybackUrl(video.muxPlaybackId),
    posterUrl: buildMuxThumbnailUrl(video.muxPlaybackId),
  };
}
