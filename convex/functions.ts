/* eslint-disable no-restricted-imports */
import {
  action as rawAction,
  internalMutation as rawInternalMutation,
  mutation as rawMutation,
} from "./_generated/server";
/* eslint-enable no-restricted-imports */
import { ConvexError } from "convex/values";
import type { Auth } from "convex/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
import { Triggers } from "convex-helpers/server/triggers";
import { customAction, customCtx, customMutation } from "convex-helpers/server/customFunctions";
import { syncFolderEntry, syncVideoEntry } from "./searchEntries";
import { findTeamStorage, videoStorageBytes } from "./billingHelpers";
import { agentAccess } from "./agentScopes";
import { internal } from "./_generated/api";

// Every mutation and action must be built from the wrappers below (enforced by
// ESLint). Mutations so the search triggers see all writes to `projects` and
// `videos`; both so agent API keys (docs/mcp.md) stay inside their scopes.
//
// Anyone holding an API key can call this API directly with an agent token, so
// what a key may do is decided here, not only in the MCP service:
// - Queries run for any agent token. Reading is what a key is for, and every
//   query still checks the user's own access.
// - Mutations and actions refuse agent tokens by default. A function an agent
//   may run is opted in by building it with an explicit wrapper:
//   `agentReadAction` for read-only actions. Write tools get their own wrappers,
//   checked against the token's scopes, when their phase ships.
async function refuseAgentTokens(ctx: { auth: Auth }) {
  const identity = await ctx.auth.getUserIdentity();
  if (identity && agentAccess(identity)) {
    throw new ConvexError("API keys are read-only. This function isn't available to them.");
  }
}

export const triggers = new Triggers<DataModel>();

export function findFolderStats(ctx: QueryCtx, projectId: Id<"projects">) {
  return ctx.db
    .query("folderStats")
    .withIndex("by_project_id", (q) => q.eq("projectId", projectId))
    .unique();
}

export function latestFolderVideos(ctx: QueryCtx, projectId: Id<"projects">) {
  return ctx.db
    .query("videos")
    .withIndex("by_project_and_superseded_by_video_id", (q) =>
      q.eq("projectId", projectId).eq("supersededByVideoId", undefined),
    )
    .order("desc");
}

triggers.register("projects", async (ctx, { id, oldDoc, newDoc }) => {
  if (!oldDoc) {
    await ctx.db.insert("folderStats", { projectId: id, videoCount: 0, subfolderCount: 0 });
  } else if (!newDoc) {
    const stats = await findFolderStats(ctx, id);
    if (stats) await ctx.db.delete(stats._id);
  }
  if (oldDoc?.parentId === newDoc?.parentId) return;

  if (oldDoc?.parentId) {
    const parent = await findFolderStats(ctx, oldDoc.parentId);
    if (parent) await ctx.db.patch(parent._id, { subfolderCount: parent.subfolderCount - 1 });
  }
  if (newDoc?.parentId) {
    const parent = await findFolderStats(ctx, newDoc.parentId);
    if (parent) await ctx.db.patch(parent._id, { subfolderCount: parent.subfolderCount + 1 });
  }
});

triggers.register("videos", async (ctx, { oldDoc, newDoc }) => {
  const oldFolder = oldDoc && !oldDoc.supersededByVideoId ? oldDoc.projectId : undefined;
  const newFolder = newDoc && !newDoc.supersededByVideoId ? newDoc.projectId : undefined;
  if (oldFolder === newFolder) return;

  if (oldFolder && oldDoc) {
    const stats = await findFolderStats(ctx, oldFolder);
    if (stats) {
      const lastUploadedAt =
        oldDoc._creationTime === stats.lastUploadedAt
          ? (await latestFolderVideos(ctx, oldFolder).first())?._creationTime
          : stats.lastUploadedAt;
      await ctx.db.patch(stats._id, { videoCount: stats.videoCount - 1, lastUploadedAt });
    }
  }
  if (newFolder && newDoc) {
    const stats = await findFolderStats(ctx, newFolder);
    if (stats) {
      await ctx.db.patch(stats._id, {
        videoCount: stats.videoCount + 1,
        lastUploadedAt: Math.max(stats.lastUploadedAt ?? 0, newDoc._creationTime),
      });
    }
  }
});

triggers.register("projects", async (ctx, change) => {
  if (change.operation === "update" && change.oldDoc.name === change.newDoc.name) return;
  await syncFolderEntry(ctx, change.id, change.newDoc);
});

triggers.register("videos", async (ctx, change) => {
  // Upload progress and Mux polling patch videos constantly; skip those writes.
  if (
    change.operation === "update" &&
    change.oldDoc.title === change.newDoc.title &&
    change.oldDoc.projectId === change.newDoc.projectId &&
    change.oldDoc.supersededByVideoId === change.newDoc.supersededByVideoId
  ) {
    return;
  }
  await syncVideoEntry(ctx, change.id, change.newDoc);
});

async function adjustVideoCommentCount(ctx: MutationCtx, id: Id<"videos">, delta: number) {
  const video = await ctx.db.get(id);
  if (typeof video?.commentCount === "number") {
    await ctx.db.patch(id, { commentCount: video.commentCount + delta });
  }
}

triggers.register("comments", async (ctx, { oldDoc, newDoc }) => {
  if (oldDoc?.videoId === newDoc?.videoId) return;
  if (oldDoc) await adjustVideoCommentCount(ctx, oldDoc.videoId, -1);
  if (newDoc) await adjustVideoCommentCount(ctx, newDoc.videoId, 1);
});

async function adjustTeamStorage(
  ctx: MutationCtx,
  oldDoc: Pick<Doc<"videos">, "projectId"> | null,
  newDoc: Pick<Doc<"videos">, "projectId"> | null,
  oldBytes: number,
  newBytes: number,
) {
  if (oldDoc?.projectId === newDoc?.projectId && oldBytes === newBytes) return;

  const [oldProject, newProject] = await Promise.all([
    oldBytes && oldDoc ? ctx.db.get(oldDoc.projectId) : null,
    newBytes && newDoc ? ctx.db.get(newDoc.projectId) : null,
  ]);
  const adjust = async (teamId: Id<"teams">, delta: number) => {
    if (!delta) return;
    const storage = await findTeamStorage(ctx, teamId);
    if (storage) await ctx.db.patch(storage._id, { usedBytes: storage.usedBytes + delta });
  };
  if (oldProject && oldProject.teamId === newProject?.teamId) {
    await adjust(oldProject.teamId, newBytes - oldBytes);
    return;
  }
  if (oldProject) await adjust(oldProject.teamId, -oldBytes);
  if (newProject) await adjust(newProject.teamId, newBytes);
}

triggers.register("videos", async (ctx, { oldDoc, newDoc }) => {
  await adjustTeamStorage(
    ctx,
    oldDoc,
    newDoc,
    videoStorageBytes(oldDoc),
    videoStorageBytes(newDoc),
  );
});

// Mux keeps an asset, and anyone with its address can play it, until it is deleted
// there. Whatever makes a video let go of its asset, deleting the video or
// processing it again, ends here.
triggers.register("videos", async (ctx, { oldDoc, newDoc }) => {
  const assetId = oldDoc?.muxAssetId;
  if (assetId && assetId !== newDoc?.muxAssetId) {
    await ctx.scheduler.runAfter(0, internal.muxActions.deleteAsset, { assetId });
  }
});

triggers.register("projectAssets", async (ctx, { oldDoc, newDoc }) => {
  await adjustTeamStorage(ctx, oldDoc, newDoc, oldDoc?.size ?? 0, newDoc?.size ?? 0);
});

triggers.register("scripts", async (ctx, { oldDoc, newDoc }) => {
  await adjustTeamStorage(
    ctx,
    oldDoc,
    newDoc,
    oldDoc?.pictureBytes ?? 0,
    newDoc?.pictureBytes ?? 0,
  );
});

/** Public mutation. Refuses agent API tokens. */
export const mutation = customMutation(
  rawMutation,
  customCtx(async (ctx) => {
    await refuseAgentTokens(ctx);
    return triggers.wrapDB(ctx);
  }),
);

// Internal functions can't be called by clients. They run on behalf of a public
// function that was already checked, so they don't refuse agent tokens.
export const internalMutation = customMutation(rawInternalMutation, customCtx(triggers.wrapDB));

/** Public action. Refuses agent API tokens. */
export const action = customAction(
  rawAction,
  customCtx(async (ctx) => {
    await refuseAgentTokens(ctx);
    return {};
  }),
);

/**
 * Public action that agent API tokens may run. Only for actions that read:
 * presigned playback and download URLs. It still checks the user's access
 * through the queries it calls, like any other action.
 */
export const agentReadAction = rawAction;
