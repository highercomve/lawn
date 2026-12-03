"use node";

import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { action, internalAction } from "./_generated/server";
import { BUCKET_NAME, getS3Client } from "./s3";

export const begin = action({
  args: { projectId: v.id("projects"), filename: v.string(), size: v.number() },
  handler: async (
    ctx,
    args,
  ): Promise<{ assetId: import("./_generated/dataModel").Id<"projectAssets">; url: string }> => {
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
    const result = await s3.send(new HeadObjectCommand({ Bucket: BUCKET_NAME, Key: staged }));
    if (result.ContentLength !== asset.size) throw new Error("Uploaded asset size does not match.");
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

export const download = action({
  args: { assetId: v.id("projectAssets") },
  handler: async (ctx, { assetId }): Promise<{ url: string; filename: string }> => {
    const asset = await ctx.runQuery(internal.projectAssets.get, { assetId, upload: false });
    const filename = encodeURIComponent(asset.filename).replace(
      /['()*]/g,
      (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase(),
    );
    const url = await getSignedUrl(
      getS3Client(),
      new GetObjectCommand({
        Bucket: BUCKET_NAME,
        Key: asset.key,
        ResponseContentType: "application/octet-stream",
        ResponseContentDisposition: `attachment; filename*=UTF-8''${filename}`,
      }),
      { expiresIn: 600 },
    );
    return { url, filename: asset.filename };
  },
});

export const deleteObject = internalAction({
  args: { key: v.string() },
  handler: async (_ctx, { key }) => {
    await getS3Client().send(new DeleteObjectCommand({ Bucket: BUCKET_NAME, Key: key }));
  },
});
