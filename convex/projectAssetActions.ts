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
import { action } from "./functions";
import { BUCKET_NAME, getS3Client } from "./s3";
import { deleteAllVersionsOf, retryLater } from "./bucketCleanup";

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
      throw new Error("Uploaded asset size does not match.");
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

export const deleteObject = internalAction({
  args: { key: v.string(), attempt: v.optional(v.number()) },
  handler: async (ctx, { key, attempt = 0 }) => {
    try {
      await deleteAllVersionsOf(key);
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
