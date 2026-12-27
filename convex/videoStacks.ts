// Version stacks: every version of a video is its own row, linked oldest to
// newest. Helpers for reading, extending and changing a stack as a whole.
import { ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

export const MAX_VIDEO_STACK_SIZE = 100;

const VIDEO_STACK_LIMIT_ERROR = `A video can have at most ${MAX_VIDEO_STACK_SIZE} versions.`;

const VIDEO_STACK_HEAD_ERROR = "A video version stack must have exactly one latest version.";

export const VIDEO_STACK_CHAIN_ERROR =
  "A video version stack must be one connected acyclic chain within a single project.";

const VIDEO_STACK_PROJECT_ERROR = "All versions of a video must belong to the same project";

const STACK_INVARIANT_ERROR_MESSAGES = new Set([
  VIDEO_STACK_LIMIT_ERROR,
  VIDEO_STACK_HEAD_ERROR,
  VIDEO_STACK_CHAIN_ERROR,
  VIDEO_STACK_PROJECT_ERROR,
]);

// Stack traversal throws these when a stack's shape is corrupt. Callers may
// degrade gracefully on those (operate on the single row), but genuine
// DB/runtime failures must propagate rather than be silently swallowed.
function isStackInvariantError(error: unknown): boolean {
  return error instanceof Error && STACK_INVARIANT_ERROR_MESSAGES.has(error.message);
}

export type StackReadCtx = Pick<QueryCtx, "db">;

export function normalizeVersionNumber(video: Doc<"videos">) {
  return video.versionNumber ?? 1;
}

export async function getOrderedStackVersions(ctx: StackReadCtx, video: Doc<"videos">) {
  if (!video.versionStackId) {
    if (video.supersededByVideoId !== undefined) {
      throw new ConvexError(VIDEO_STACK_CHAIN_ERROR);
    }
    return {
      oldestToNewest: [video],
      latest: video,
    };
  }

  const versions = await ctx.db
    .query("videos")
    .withIndex("by_version_stack_id_and_version_number", (q) =>
      q.eq("versionStackId", video.versionStackId),
    )
    .order("desc")
    .take(MAX_VIDEO_STACK_SIZE + 1);

  if (versions.length > MAX_VIDEO_STACK_SIZE) {
    throw new ConvexError(VIDEO_STACK_LIMIT_ERROR);
  }

  if (!versions.some((stackVersion) => stackVersion._id === video._id)) {
    throw new ConvexError(VIDEO_STACK_CHAIN_ERROR);
  }
  if (!versions.every((stackVersion) => stackVersion.projectId === video.projectId)) {
    throw new ConvexError(VIDEO_STACK_PROJECT_ERROR);
  }

  const heads = versions.filter((stackVersion) => stackVersion.supersededByVideoId === undefined);
  if (heads.length !== 1) {
    throw new ConvexError(VIDEO_STACK_HEAD_ERROR);
  }

  const byId = new Map(versions.map((stackVersion) => [stackVersion._id, stackVersion]));
  const predecessorCounts = new Map(versions.map((stackVersion) => [stackVersion._id, 0]));

  for (const stackVersion of versions) {
    if (!stackVersion.supersededByVideoId) continue;
    if (!byId.has(stackVersion.supersededByVideoId)) {
      throw new ConvexError(VIDEO_STACK_CHAIN_ERROR);
    }
    const predecessorCount = predecessorCounts.get(stackVersion.supersededByVideoId);
    if (predecessorCount === undefined || predecessorCount > 0) {
      throw new ConvexError(VIDEO_STACK_CHAIN_ERROR);
    }
    predecessorCounts.set(stackVersion.supersededByVideoId, predecessorCount + 1);
  }

  const roots = versions.filter((stackVersion) => predecessorCounts.get(stackVersion._id) === 0);
  if (roots.length !== 1) {
    throw new ConvexError(VIDEO_STACK_CHAIN_ERROR);
  }

  const oldestToNewest: Doc<"videos">[] = [];
  const visited = new Set<Id<"videos">>();
  let current: Doc<"videos"> | undefined = roots[0];
  while (current) {
    if (visited.has(current._id)) {
      throw new ConvexError(VIDEO_STACK_CHAIN_ERROR);
    }
    visited.add(current._id);
    oldestToNewest.push(current);
    current = current.supersededByVideoId ? byId.get(current.supersededByVideoId) : undefined;
  }

  if (oldestToNewest.length !== versions.length || oldestToNewest.at(-1)?._id !== heads[0]._id) {
    throw new ConvexError(VIDEO_STACK_CHAIN_ERROR);
  }

  return {
    oldestToNewest,
    latest: heads[0],
  };
}

export async function getStackVersions(ctx: StackReadCtx, video: Doc<"videos">) {
  const { oldestToNewest, latest } = await getOrderedStackVersions(ctx, video);
  return {
    versions: [...oldestToNewest].reverse(),
    latest,
  };
}

/**
 * Every version of a video, oldest first, or the row alone when the stack is
 * malformed: a public viewer never hits an invariant error on a hot path, and an
 * owner can still change the row they act on. Real failures still propagate.
 */
export async function readStackVersions(ctx: StackReadCtx, video: Doc<"videos">) {
  try {
    return (await getOrderedStackVersions(ctx, video)).oldestToNewest;
  } catch (error) {
    if (!isStackInvariantError(error)) throw error;
    return [video];
  }
}

/**
 * Visibility is a property of the whole video, not a single cut. Apply it to
 * every version in the stack so the public/private state can't drift between
 * versions (each version carries its own `visibility` row).
 */
export async function setStackVisibility(
  ctx: MutationCtx,
  video: Doc<"videos">,
  visibility: Doc<"videos">["visibility"],
) {
  const versions = await readStackVersions(ctx, video);
  await Promise.all(
    versions
      .filter((version) => version.visibility !== visibility)
      .map((version) => ctx.db.patch(version._id, { visibility })),
  );
}

export async function insertVersionRecord(
  ctx: MutationCtx,
  args: {
    latest: Doc<"videos">;
    stackSize: number;
    uploadedByClerkId: string;
    uploaderName: string;
    publicId: string;
    fileSize?: number;
    contentType?: string;
  },
) {
  if (args.stackSize >= MAX_VIDEO_STACK_SIZE) {
    throw new ConvexError(VIDEO_STACK_LIMIT_ERROR);
  }

  const latest = args.latest;
  const versionStackId = latest.versionStackId ?? latest._id;
  const versionNumber = normalizeVersionNumber(latest) + 1;

  const videoId = await ctx.db.insert("videos", {
    projectId: latest.projectId,
    uploadedByClerkId: args.uploadedByClerkId,
    uploaderName: args.uploaderName,
    title: latest.title,
    description: latest.description,
    visibility: latest.visibility,
    publicId: args.publicId,
    fileSize: args.fileSize,
    contentType: args.contentType,
    status: "uploading",
    muxAssetStatus: "preparing",
    workflowStatus: "review",
    uploadUpdatedAt: Date.now(),
    commentCount: 0,
    versionStackId,
    versionNumber,
  });

  await ctx.db.patch(latest._id, {
    versionStackId,
    versionNumber: normalizeVersionNumber(latest),
    supersededByVideoId: videoId,
  });

  return {
    videoId,
    versionStackId,
    versionNumber,
  };
}
