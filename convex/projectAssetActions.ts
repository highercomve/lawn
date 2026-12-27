"use node";

import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction } from "./_generated/server";
import { action, agentReadAction } from "./functions";
import { BUCKET_NAME, getS3Client } from "./s3";
import { deleteAllVersionsOf, deleteAllVersionsUnder, retryLater } from "./bucketCleanup";
import { assetType, previewPrefix } from "./assetTypes";
import { bucketPlaybackSession } from "./videoPipeline/bucketDelivery";
import {
  externalProcessors,
  verifyBucketPlayback,
  type ExternalProvider,
} from "./videoPipeline/external";

// HEAD requests carry no error body, so the SDK reports "UnknownError".
// Turn storage refusals into something a person can act on.
function storageError(error: unknown): never {
  const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
  if (status === 403) {
    throw new ConvexError(
      "Storage refused the request. The bucket's download cap may be reached; try again later.",
    );
  }
  if (status === 404) throw new ConvexError("The upload didn't reach storage. Try again.");
  throw error;
}

export const begin = action({
  args: {
    projectId: v.id("projects"),
    folderId: v.optional(v.id("projectAssetFolders")),
    filename: v.string(),
    size: v.number(),
  },
  handler: async (ctx, args): Promise<{ assetId: Id<"projectAssets">; url: string }> => {
    const { assetId, key } = await ctx.runMutation(internal.projectAssets.create, args);
    const url = await getSignedUrl(
      getS3Client(),
      new PutObjectCommand({
        Bucket: BUCKET_NAME,
        Key: key + ".incoming",
        ContentLength: args.size,
      }),
      { expiresIn: 3600 },
    );
    return { assetId, url };
  },
});

export const finish = action({
  args: { assetId: v.id("projectAssets") },
  handler: async (ctx, { assetId }) => {
    const asset = await ctx.runQuery(internal.projectAssets.get, { assetId, upload: true });
    if (asset.ready) return;
    const s3 = getS3Client();
    const staged = asset.key + ".incoming";
    const result = await s3
      .send(new HeadObjectCommand({ Bucket: BUCKET_NAME, Key: staged }))
      .catch(storageError);
    if (result.ContentLength !== asset.size) {
      throw new ConvexError("Uploaded asset size does not match.");
    }
    const key = asset.key + "/" + crypto.randomUUID();
    const source = [BUCKET_NAME, ...staged.split("/")].map(encodeURIComponent).join("/");
    await s3.send(
      new CopyObjectCommand({
        Bucket: BUCKET_NAME,
        Key: key,
        CopySource: result.VersionId
          ? source + "?versionId=" + encodeURIComponent(result.VersionId)
          : source,
      }),
    );
    const published = await s3.send(new HeadObjectCommand({ Bucket: BUCKET_NAME, Key: key }));
    if (published.ContentLength !== asset.size) {
      await s3.send(new DeleteObjectCommand({ Bucket: BUCKET_NAME, Key: key }));
      throw new ConvexError("Uploaded asset size does not match.");
    }
    if (
      !(await ctx.runMutation(internal.projectAssets.complete, { assetId, size: asset.size, key }))
    ) {
      await s3.send(new DeleteObjectCommand({ Bucket: BUCKET_NAME, Key: key }));
    }
  },
});

function signedDownloadUrl(key: string, filename: string) {
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase(),
  );
  return getSignedUrl(
    getS3Client(),
    new GetObjectCommand({
      Bucket: BUCKET_NAME,
      Key: key,
      ResponseContentType: "application/octet-stream",
      ResponseContentDisposition: `attachment; filename*=UTF-8''${encoded}`,
    }),
    { expiresIn: 600 },
  );
}

export const download = action({
  args: { assetId: v.id("projectAssets") },
  handler: async (ctx, { assetId }): Promise<{ url: string; filename: string }> => {
    const asset = await ctx.runQuery(internal.projectAssets.get, { assetId, upload: false });
    return { url: await signedDownloadUrl(asset.key, asset.filename), filename: asset.filename };
  },
});

// Signed URLs for up to 100 files at a time, for whole-folder downloads
// (paths come from projectAssets.folderManifest). URLs last 10 minutes.
export const downloadUrls = action({
  args: { assetIds: v.array(v.id("projectAssets")) },
  handler: async (
    ctx,
    { assetIds },
  ): Promise<{ assetId: Id<"projectAssets">; url: string; filename: string }[]> => {
    if (assetIds.length > 100) throw new ConvexError("Request at most 100 files at a time.");
    return await Promise.all(
      assetIds.map(async (assetId) => {
        const asset = await ctx.runQuery(internal.projectAssets.get, { assetId, upload: false });
        return {
          assetId,
          url: await signedDownloadUrl(asset.key, asset.filename),
          filename: asset.filename,
        };
      }),
    );
  },
});

// ------------------------------------------------------------- previews

// How long a preview link works. Long enough to watch a long video without the
// link running out mid-play; each open asks for a fresh one.
const PREVIEW_URL_SECONDS = 4 * 60 * 60;

/**
 * A link that shows the original file in place (inline, with its real content
 * type), for previews: the browser or the desktop app's player tries this
 * first. Downloads keep using `download`, which forces a save.
 */
export const previewUrl = agentReadAction({
  args: { assetId: v.id("projectAssets") },
  handler: async (
    ctx,
    { assetId },
  ): Promise<{ url: string; filename: string; kind: string; contentType: string }> => {
    const asset = await ctx.runQuery(internal.projectAssets.get, { assetId, upload: false });
    const { kind, contentType } = assetType(asset.filename);
    const encoded = encodeURIComponent(asset.filename).replace(
      /['()*]/g,
      (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
    );
    const url = await getSignedUrl(
      getS3Client(),
      new GetObjectCommand({
        Bucket: BUCKET_NAME,
        Key: asset.key,
        ResponseContentType: contentType,
        ResponseContentDisposition: `inline; filename*=UTF-8''${encoded}`,
      }),
      { expiresIn: PREVIEW_URL_SECONDS },
    );
    return { url, filename: asset.filename, kind, contentType };
  },
});

function previewProvider(): ExternalProvider {
  const provider = process.env.VIDEO_PROCESSOR;
  if (provider === "chunkify" || provider === "coconut") return provider;
  throw new ConvexError("Previews of video files aren't available on this server.");
}

/**
 * A playable copy of a video asset the viewer couldn't play as-is. The first
 * call starts one transcoding job; later calls (from anyone) report it
 * preparing, then return the HLS playlist once it's ready.
 */
export const requestPreview = action({
  args: { assetId: v.id("projectAssets") },
  handler: async (
    ctx,
    { assetId },
  ): Promise<
    | { status: "preparing" }
    | { status: "failed" }
    | { status: "ready"; url: string; posterUrl: string }
  > => {
    const { asset, preview } = await ctx.runQuery(internal.assetPreviews.getForAsset, { assetId });
    if (preview?.status === "ready" && preview.output) {
      return { status: "ready", ...bucketPlaybackSession(preview.output) };
    }
    if (preview?.status === "preparing") return { status: "preparing" };
    const provider = previewProvider();
    const claimed = await ctx.runMutation(internal.assetPreviews.claim, { assetId, provider });
    if (!claimed) return { status: "preparing" };
    try {
      const sourceUrl = await getSignedUrl(
        getS3Client(),
        new GetObjectCommand({ Bucket: BUCKET_NAME, Key: asset.key }),
        { expiresIn: 60 * 60 * 24 },
      );
      const jobId = await externalProcessors[provider].submit(sourceUrl, previewPrefix(asset.key));
      await ctx.runMutation(internal.assetPreviews.setJob, { previewId: claimed.previewId, jobId });
      await ctx.scheduler.runAfter(15_000, internal.projectAssetActions.pollPreviewJob, {
        previewId: claimed.previewId,
        remaining: 40,
      });
    } catch (error) {
      console.error("Preview job could not be started", { assetId, provider });
      await ctx.runMutation(internal.assetPreviews.publish, { previewId: claimed.previewId });
      throw error;
    }
    return { status: "preparing" };
  },
});

export const pollPreviewJob = internalAction({
  args: { previewId: v.id("assetPreviews"), remaining: v.number() },
  handler: async (ctx, { previewId, remaining }): Promise<void> => {
    const preview = await ctx.runQuery(internal.assetPreviews.get, { previewId });
    if (!preview?.jobId || preview.status !== "preparing") return;
    try {
      const result = await externalProcessors[preview.provider].check(
        preview.jobId,
        previewPrefix(preview.sourceKey),
      );
      if (result.status === "ready") {
        await verifyBucketPlayback(result.output);
        await ctx.runMutation(internal.assetPreviews.publish, { previewId, output: result.output });
        return;
      }
      if (result.status === "failed") {
        await ctx.runMutation(internal.assetPreviews.publish, { previewId });
        return;
      }
    } catch {
      console.warn("Preview job status check failed", { previewId, provider: preview.provider });
    }
    // Every 15 s for the first 10 minutes, then every 5 minutes for a day.
    if (remaining <= -288) {
      await ctx.runMutation(internal.assetPreviews.publish, { previewId });
      return;
    }
    await ctx.scheduler.runAfter(
      remaining > 0 ? 15_000 : 300_000,
      internal.projectAssetActions.pollPreviewJob,
      { previewId, remaining: remaining - 1 },
    );
  },
});

// Deletes an asset file and, for a ready file, its preview copy if one was made.
export const deleteObject = internalAction({
  args: { key: v.string(), attempt: v.optional(v.number()) },
  handler: async (ctx, { key, attempt = 0 }) => {
    try {
      await deleteAllVersionsOf(key);
      if (!key.endsWith(".incoming")) {
        await deleteAllVersionsUnder(previewPrefix(key));
        await ctx.runMutation(internal.assetPreviews.removeBySourceKey, { sourceKey: key });
      }
    } catch (error) {
      await retryLater(
        ctx,
        attempt,
        (delay, next) =>
          ctx.scheduler.runAfter(delay, internal.projectAssetActions.deleteObject, {
            key,
            attempt: next,
          }),
        error,
        `delete asset file ${key}`,
      );
    }
  },
});
