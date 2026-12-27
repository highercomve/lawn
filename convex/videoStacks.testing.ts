// Test helper: adds a version to a stack without the access and plan checks of
// videos.createVersion. Convex doesn't deploy files with two dots in their name.
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { getStackVersions, insertVersionRecord } from "./videoStacks";

export async function createVersionRecord(
  ctx: MutationCtx,
  args: {
    sourceVideoId: Id<"videos">;
    uploadedByClerkId: string;
    uploaderName: string;
    publicId: string;
    fileSize?: number;
    contentType?: string;
  },
) {
  const sourceVideo = await ctx.db.get(args.sourceVideoId);
  if (!sourceVideo) {
    throw new Error("Video not found");
  }

  const { versions, latest } = await getStackVersions(ctx, sourceVideo);
  return await insertVersionRecord(ctx, {
    latest,
    stackSize: versions.length,
    uploadedByClerkId: args.uploadedByClerkId,
    uploaderName: args.uploaderName,
    publicId: args.publicId,
    fileSize: args.fileSize,
    contentType: args.contentType,
  });
}
