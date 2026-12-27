import { ConvexError, v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { internalQuery, query, MutationCtx } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import { internal } from "./_generated/api";
import { identityName, requireProjectAccess, requireVideoAccess } from "./auth";
import { Id } from "./_generated/dataModel";
import { generateUniqueToken } from "./security";
import { resolveActiveShareGrant, videoTeamExists } from "./shareAccess";
import { assertTeamCanStoreBytes } from "./billingHelpers";
import { assertVideoFileSizeAllowed } from "./uploadLimits";
import {
  deleteStackVersions,
  deleteVersionAndRenumberStack,
  deleteVideoAndDependentsBatch,
  deleteVideoDependentsBatch,
  VIDEO_DEPENDENT_DELETE_BATCH_DOCS,
} from "./videoDeletion";
import {
  isPublicReadyVersion,
  publicVersionBrowsingEnabled,
  resolvePublicVideo,
  resolvePublicWatch,
} from "./videoPublicWatch";
import {
  getStackVersions,
  insertVersionRecord,
  normalizeVersionNumber,
  readStackVersions,
  setStackVisibility,
} from "./videoStacks";

const workflowStatusValidator = v.union(
  v.literal("review"),
  v.literal("rework"),
  v.literal("done"),
);

const visibilityValidator = v.union(v.literal("public"), v.literal("private"));

const dashboardSortValidator = v.union(v.literal("last-uploaded"), v.literal("alphabetical"));

export const MAX_BULK_VIDEO_ACTION = 100;

// Each deleted version schedules up to three jobs (its files, its Mux asset, and its
// comments and links); Convex caps a mutation at 1,000 scheduled functions.
const MAX_BULK_DELETE_VERSIONS = 333;

type WorkflowStatus = "review" | "rework" | "done";

function normalizeWorkflowStatus(status: WorkflowStatus | undefined): WorkflowStatus {
  return status ?? "review";
}

async function generatePublicId(ctx: MutationCtx) {
  return await generateUniqueToken(
    32,
    async (candidate) =>
      (await ctx.db
        .query("videos")
        .withIndex("by_public_id", (q) => q.eq("publicId", candidate))
        .unique()) !== null,
    5,
  );
}

export const create = mutation({
  args: {
    projectId: v.id("projects"),
    title: v.string(),
    description: v.optional(v.string()),
    fileSize: v.optional(v.number()),
    contentType: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { user, project } = await requireProjectAccess(ctx, args.projectId, "member");
    assertVideoFileSizeAllowed(args.fileSize ?? 0);
    await assertTeamCanStoreBytes(ctx, project.teamId, args.fileSize ?? 0);
    const publicId = await generatePublicId(ctx);

    const videoId = await ctx.db.insert("videos", {
      projectId: args.projectId,
      uploadedByClerkId: user.subject,
      uploaderName: identityName(user),
      title: args.title,
      description: args.description,
      fileSize: args.fileSize,
      contentType: args.contentType,
      status: "uploading",
      muxAssetStatus: "preparing",
      workflowStatus: "review",
      // Shown to nobody outside the team until a member makes it public or
      // creates a link.
      visibility: "private",
      publicId,
      uploadUpdatedAt: Date.now(),
      commentCount: 0,
    });

    return videoId;
  },
});

export const createVersion = mutation({
  args: {
    sourceVideoId: v.id("videos"),
    fileSize: v.optional(v.number()),
    contentType: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const {
      user,
      video: sourceVideo,
      project,
    } = await requireVideoAccess(ctx, args.sourceVideoId, "member");
    const { versions, latest } = await getStackVersions(ctx, sourceVideo);

    // requireVideoAccess already verified team membership on the source video's
    // project; the new version inherits the same project, so no second access
    // check is needed.
    assertVideoFileSizeAllowed(args.fileSize ?? 0);
    await assertTeamCanStoreBytes(ctx, project.teamId, args.fileSize ?? 0);

    return await insertVersionRecord(ctx, {
      latest,
      stackSize: versions.length,
      uploadedByClerkId: user.subject,
      uploaderName: identityName(user),
      publicId: await generatePublicId(ctx),
      fileSize: args.fileSize,
      contentType: args.contentType,
    });
  },
});

export const list = query({
  args: {
    projectId: v.id("projects"),
    paginationOpts: paginationOptsValidator,
    sort: v.optional(dashboardSortValidator),
  },
  handler: async (ctx, args) => {
    await requireProjectAccess(ctx, args.projectId);

    const result =
      args.sort === "alphabetical"
        ? await ctx.db
            .query("videos")
            .withIndex("by_project_id_and_superseded_by_video_id_and_title", (q) =>
              q.eq("projectId", args.projectId).eq("supersededByVideoId", undefined),
            )
            .order("asc")
            .paginate(args.paginationOpts)
        : await ctx.db
            .query("videos")
            .withIndex("by_project_and_superseded_by_video_id", (q) =>
              q.eq("projectId", args.projectId).eq("supersededByVideoId", undefined),
            )
            .order("desc")
            .paginate(args.paginationOpts);

    const page = await Promise.all(
      result.page.map(async (video) => {
        // Videos from before the stored count: scan at most 201 comments, so a
        // video with thousands doesn't load them all just to count them.
        const counted =
          video.commentCount ??
          (
            await ctx.db
              .query("comments")
              .withIndex("by_video", (q) => q.eq("videoId", video._id))
              .take(201)
          ).length;
        const commentCountIsCapped = video.commentCount === undefined && counted > 200;

        return {
          ...video,
          uploaderName: video.uploaderName ?? "Unknown",
          workflowStatus: normalizeWorkflowStatus(video.workflowStatus),
          versionNumber: normalizeVersionNumber(video),
          commentCount: commentCountIsCapped ? 200 : counted,
          commentCountIsCapped,
        };
      }),
    );

    return { ...result, page };
  },
});

export const get = query({
  args: { videoId: v.id("videos") },
  handler: async (ctx, args) => {
    const { video, membership } = await requireVideoAccess(ctx, args.videoId);
    return {
      ...video,
      uploaderName: video.uploaderName ?? "Unknown",
      workflowStatus: normalizeWorkflowStatus(video.workflowStatus),
      versionNumber: normalizeVersionNumber(video),
      isLatestVersion: video.supersededByVideoId === undefined,
      role: membership.role,
    };
  },
});

export const listVersions = query({
  args: { videoId: v.id("videos") },
  handler: async (ctx, args) => {
    const { video } = await requireVideoAccess(ctx, args.videoId);

    const { versions } = await getStackVersions(ctx, video);

    return versions.map((version) => ({
      _id: version._id,
      projectId: version.projectId,
      title: version.title,
      status: version.status,
      thumbnailUrl: version.thumbnailUrl,
      versionNumber: normalizeVersionNumber(version),
      isLatestVersion: version.supersededByVideoId === undefined,
      createdAt: version._creationTime,
    }));
  },
});

export const getByPublicId = query({
  args: { publicId: v.string() },
  handler: async (ctx, args) => {
    const resolution = await resolvePublicWatch(ctx, args.publicId);

    if (resolution.state === "unavailable") {
      return null;
    }

    if (resolution.state === "processing") {
      return { processing: true as const, title: resolution.title, video: null };
    }

    const video = resolution.video;
    return {
      processing: false as const,
      title: video.title,
      allowVersionBrowsing: resolution.allowVersionBrowsing,
      video: {
        _id: video._id,
        publicId: video.publicId,
        versionNumber: normalizeVersionNumber(video),
        title: video.title,
        description: video.description,
        duration: video.duration,
        thumbnailUrl: video.thumbnailUrl,
        muxAssetId: video.muxAssetId,
        muxPlaybackId: video.muxPlaybackId,
        bucketPlayback: video.bucketPlayback,
        contentType: video.contentType,
        s3Key: video.s3Key,
      },
    };
  },
});

/**
 * Lists the versions a public viewer can switch between for a `/watch/<publicId>`
 * link: every public, ready version in the stack, oldest first. Returns an empty
 * list when the video is private or the owner disabled version browsing.
 */
export const listPublicVersions = query({
  args: { publicId: v.string() },
  returns: v.array(
    v.object({
      publicId: v.string(),
      versionNumber: v.number(),
      isLatest: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const matched = await ctx.db
      .query("videos")
      .withIndex("by_public_id", (q) => q.eq("publicId", args.publicId))
      .unique();

    if (
      !matched ||
      matched.visibility !== "public" ||
      !publicVersionBrowsingEnabled(matched) ||
      !(await videoTeamExists(ctx, matched))
    ) {
      return [];
    }

    const stackVersions = await readStackVersions(ctx, matched);
    return stackVersions.filter(isPublicReadyVersion).map((version) => ({
      publicId: version.publicId,
      versionNumber: normalizeVersionNumber(version),
      isLatest: version.supersededByVideoId === undefined,
    }));
  },
});

export const getByPublicIdForDownload = query({
  args: { publicId: v.string() },
  handler: async (ctx, args) => {
    const video = await resolvePublicVideo(ctx, args.publicId);
    if (!video) {
      return null;
    }

    return {
      video: {
        _id: video._id,
        title: video.title,
        contentType: video.contentType,
        s3Key: video.s3Key,
        status: video.status,
      },
    };
  },
});

/**
 * The public id behind a dashboard URL, so a teammate's link to a public video
 * still opens for someone who is signed out. The caller must hold the whole URL:
 * share-link viewers can learn a video's id (signed media URLs contain it), and
 * the id alone must not lead them past their link's limits.
 */
export const getPublicIdByVideoId = query({
  args: {
    videoId: v.string(),
    teamSlug: v.optional(v.string()),
    projectId: v.optional(v.string()),
  },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const normalizedVideoId = ctx.db.normalizeId("videos", args.videoId);
    if (!normalizedVideoId) {
      return null;
    }

    const video = await ctx.db.get(normalizedVideoId);
    if (!video || video.visibility !== "public" || video.projectId !== args.projectId) {
      return null;
    }

    const project = await ctx.db.get(video.projectId);
    const team = project && (await ctx.db.get(project.teamId));
    return team && team.slug === args.teamSlug ? video.publicId : null;
  },
});

// What a share-link viewer sees. The playback paths contain the video's id, which
// opens nothing by itself; the original's bucket key and the public id stay out.
export const getByShareGrant = query({
  args: { grantToken: v.string() },
  handler: async (ctx, args) => {
    const shared = await resolveActiveShareGrant(ctx, args.grantToken);
    if (!shared || shared.video.status !== "ready") {
      return null;
    }

    const { video } = shared;
    return {
      video: {
        title: video.title,
        description: video.description,
        duration: video.duration,
        thumbnailUrl: video.thumbnailUrl,
        muxAssetId: video.muxAssetId,
        muxPlaybackId: video.muxPlaybackId,
        bucketPlayback: video.bucketPlayback,
        contentType: video.contentType,
      },
      allowDownload: shared.shareLink.allowDownload,
      grantExpiresAt: shared.grant.expiresAt,
    };
  },
});

// The whole row behind a grant, for the server's own playback and download.
export const getSharedVideo = internalQuery({
  args: { grantToken: v.string() },
  handler: async (ctx, args) => {
    const shared = await resolveActiveShareGrant(ctx, args.grantToken);
    return shared && { video: shared.video, allowDownload: shared.shareLink.allowDownload };
  },
});

export const update = mutation({
  args: {
    videoId: v.id("videos"),
    title: v.optional(v.string()),
    description: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireVideoAccess(ctx, args.videoId, "member");

    const updates: Partial<{ title: string; description: string }> = {};
    if (args.title !== undefined) updates.title = args.title;
    if (args.description !== undefined) updates.description = args.description;

    await ctx.db.patch(args.videoId, updates);
  },
});

// Dedupes ids and enforces the bulk cap. Bulk mutations run every id through
// the same checks as the single mutation, so one failure rolls back the batch.
function uniqueBulkVideoIds(videoIds: Id<"videos">[]) {
  if (videoIds.length > MAX_BULK_VIDEO_ACTION) {
    throw new ConvexError(`You can act on at most ${MAX_BULK_VIDEO_ACTION} videos at once.`);
  }
  return [...new Set(videoIds)];
}

// Applies a whole-stack action to each id once. Selections can include several
// versions of one stack, so ids already covered by an earlier stack are skipped.
async function forEachVideoStack(
  videoIds: Id<"videos">[],
  applyToStack: (videoId: Id<"videos">) => Promise<Id<"videos">[]>,
) {
  const handled = new Set<Id<"videos">>();
  for (const videoId of uniqueBulkVideoIds(videoIds)) {
    if (handled.has(videoId)) continue;
    for (const stackVideoId of await applyToStack(videoId)) {
      handled.add(stackVideoId);
    }
  }
}

// Returns the ids of every version in the moved stack.
async function moveVideoStack(ctx: MutationCtx, videoId: Id<"videos">, projectId: Id<"projects">) {
  // Validate access to the SOURCE: `requireVideoAccess` loads the video and its
  // current (source) project, and requires `member` on the source folder's team.
  const { project: sourceProject, video } = await requireVideoAccess(ctx, videoId, "member");
  const { versions } = await getStackVersions(ctx, video);
  const versionIds = versions.map((version) => version._id);

  if (!versions.every((version) => version.projectId === sourceProject._id)) {
    throw new ConvexError("All versions of a video must belong to the same project");
  }

  if (sourceProject._id === projectId) {
    return versionIds; // no-op: dropped back into the same folder
  }

  // Validate the DESTINATION: caller must be a member of the destination
  // folder's team, and that team must match the source video's team.
  const { project: dest } = await requireProjectAccess(ctx, projectId, "member");
  if (dest.teamId !== sourceProject.teamId) {
    throw new ConvexError("Can't move a video to a different team");
  }

  await Promise.all(versionIds.map((id) => ctx.db.patch(id, { projectId })));
  return versionIds;
}

async function loadStackForDelete(ctx: MutationCtx, videoId: Id<"videos">) {
  const { video } = await requireVideoAccess(ctx, videoId, "admin");
  const { versions } = await getStackVersions(ctx, video);
  return versions.map((version) => version._id);
}

async function updateVideoWorkflowStatus(
  ctx: MutationCtx,
  videoId: Id<"videos">,
  workflowStatus: WorkflowStatus,
) {
  await requireVideoAccess(ctx, videoId, "member");
  await ctx.db.patch(videoId, { workflowStatus });
}

export const move = mutation({
  args: {
    videoId: v.id("videos"),
    projectId: v.id("projects"), // destination folder
  },
  handler: async (ctx, args) => {
    await moveVideoStack(ctx, args.videoId, args.projectId);
  },
});

export const moveMany = mutation({
  args: { videoIds: v.array(v.id("videos")), projectId: v.id("projects") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await forEachVideoStack(args.videoIds, (videoId) =>
      moveVideoStack(ctx, videoId, args.projectId),
    );
    return null;
  },
});

export const setVisibility = mutation({
  args: {
    videoId: v.id("videos"),
    visibility: visibilityValidator,
  },
  handler: async (ctx, args) => {
    const { video } = await requireVideoAccess(ctx, args.videoId, "member");
    await setStackVisibility(ctx, video, args.visibility);
  },
});

export const setPublicVersionBrowsing = mutation({
  args: {
    videoId: v.id("videos"),
    enabled: v.boolean(),
  },
  handler: async (ctx, args) => {
    const { video } = await requireVideoAccess(ctx, args.videoId, "member");

    // Like visibility, version browsing is a property of the whole video. Keep it
    // consistent across every version in the stack.
    const versions = await readStackVersions(ctx, video);
    await Promise.all(
      versions.map((version) =>
        publicVersionBrowsingEnabled(version) !== args.enabled
          ? ctx.db.patch(version._id, { allowPublicVersionBrowsing: args.enabled })
          : Promise.resolve(),
      ),
    );
  },
});

export const updateWorkflowStatus = mutation({
  args: {
    videoId: v.id("videos"),
    workflowStatus: workflowStatusValidator,
  },
  handler: async (ctx, args) => {
    await updateVideoWorkflowStatus(ctx, args.videoId, args.workflowStatus);
  },
});

export const updateWorkflowStatusMany = mutation({
  args: { videoIds: v.array(v.id("videos")), workflowStatus: workflowStatusValidator },
  returns: v.null(),
  handler: async (ctx, args) => {
    for (const videoId of uniqueBulkVideoIds(args.videoIds)) {
      await updateVideoWorkflowStatus(ctx, videoId, args.workflowStatus);
    }
    return null;
  },
});

export const remove = mutation({
  args: { videoId: v.id("videos") },
  returns: v.object({
    replacementVideoId: v.union(v.id("videos"), v.null()),
  }),
  handler: async (ctx, args) => {
    const { video } = await requireVideoAccess(ctx, args.videoId, "admin");
    const replacementVideoId = await deleteVersionAndRenumberStack(ctx, video);
    return { replacementVideoId };
  },
});

export const removeStack = mutation({
  args: { videoId: v.id("videos") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await deleteStackVersions(ctx, await loadStackForDelete(ctx, args.videoId));
    return null;
  },
});

export const removeStacks = mutation({
  args: { videoIds: v.array(v.id("videos")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    // Check access and count every version before deleting anything, so the
    // version cap fails cleanly instead of hitting the scheduler limit.
    const versionIds: Id<"videos">[] = [];
    await forEachVideoStack(args.videoIds, async (videoId) => {
      const stackVersionIds = await loadStackForDelete(ctx, videoId);
      versionIds.push(...stackVersionIds);
      return stackVersionIds;
    });
    if (versionIds.length > MAX_BULK_DELETE_VERSIONS) {
      throw new ConvexError("Too many versions to delete at once. Select fewer videos.");
    }
    await deleteStackVersions(ctx, versionIds);
    return null;
  },
});

export const continueVideoDelete = internalMutation({
  args: { videoId: v.id("videos") },
  handler: async (ctx, args) => {
    const existingVideo = await ctx.db.get(args.videoId);
    if (existingVideo) {
      const legacyResult = await deleteVideoAndDependentsBatch(
        ctx,
        args.videoId,
        VIDEO_DEPENDENT_DELETE_BATCH_DOCS,
      );
      if (!legacyResult.done) {
        await ctx.scheduler.runAfter(0, internal.videos.continueVideoDelete, args);
      }
      return;
    }

    const result = await deleteVideoDependentsBatch(
      ctx,
      args.videoId,
      VIDEO_DEPENDENT_DELETE_BATCH_DOCS,
    );
    if (!result.done) {
      await ctx.scheduler.runAfter(0, internal.videos.continueVideoDelete, args);
    }
  },
});

export const getVideoForPlayback = query({
  args: { videoId: v.id("videos") },
  handler: async (ctx, args) => {
    const { video } = await requireVideoAccess(ctx, args.videoId, "viewer");
    return video;
  },
});
