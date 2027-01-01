// Writing scripts: the draft a team edits, and reading what was sent.
// See docs/plans/scripts.md.
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, query, type QueryCtx } from "./_generated/server";
import { identityName, requireProjectAccess } from "./auth";
import { assertTeamCanStoreBytes, assertTeamHasActiveSubscription } from "./billingHelpers";
import { action, internalMutation, mutation } from "./functions";
import { sceneValidator } from "./schema";
import {
  checkScenes,
  cleanTitle,
  findVersion,
  frameUrls,
  MAX_FRAME_BYTES,
  MAX_FRAMES,
  MAX_SCRIPTS_PER_PROJECT,
  MAX_VERSIONS,
  requireScriptAccess,
  versionRequests,
  versionStatus,
} from "./scriptModel";

export const create = mutation({
  args: { projectId: v.id("projects"), title: v.string(), firstSceneId: v.string() },
  returns: v.id("scripts"),
  handler: async (ctx, args) => {
    const { user, project } = await requireProjectAccess(ctx, args.projectId, "member");
    await assertTeamHasActiveSubscription(ctx, project.teamId);
    const title = cleanTitle(args.title);
    const existing = await ctx.db
      .query("scripts")
      .withIndex("by_project", (q) => q.eq("projectId", project._id))
      .take(MAX_SCRIPTS_PER_PROJECT);
    if (existing.length >= MAX_SCRIPTS_PER_PROJECT) {
      throw new ConvexError("This project has reached its script limit. Start another project.");
    }
    const scenes = [{ id: args.firstSceneId, picture: "", sound: "" }];
    const draftBodyId = await ctx.db.insert("scriptBodies", { scenes });
    const scriptId = await ctx.db.insert("scripts", {
      projectId: project._id,
      teamId: project.teamId,
      title,
      draftBodyId,
      draftRevision: 1,
      sceneCount: 1,
      pictureBytes: 0,
      updatedAt: Date.now(),
      updatedByName: identityName(user),
      latestVersion: 0,
      sentRevision: 0,
    });
    await checkScenes(ctx, scriptId, scenes);
    await ctx.db.patch(draftBodyId, { scriptId });
    return scriptId;
  },
});

async function currentStatus(ctx: QueryCtx, script: Doc<"scripts">) {
  if (script.latestVersion === 0) return "draft" as const;
  return versionStatus(await versionRequests(ctx, script._id, script.latestVersion));
}

export const list = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await requireProjectAccess(ctx, projectId, "viewer");
    const scripts = await ctx.db
      .query("scripts")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .order("desc")
      .take(MAX_SCRIPTS_PER_PROJECT);
    return await Promise.all(
      scripts
        .filter((script) => script.deletingAt === undefined)
        .map(async (script) => ({
          _id: script._id,
          title: script.title,
          sceneCount: script.sceneCount,
          updatedAt: script.updatedAt,
          latestVersion: script.latestVersion,
          editedSinceSent: script.latestVersion > 0 && script.draftRevision !== script.sentRevision,
          status: await currentStatus(ctx, script),
        })),
    );
  },
});

/** The draft, and the history of what was sent. Null once the script is gone. */
export const get = query({
  args: { scriptId: v.id("scripts") },
  handler: async (ctx, { scriptId }) => {
    const row = await ctx.db.get(scriptId);
    if (!row || row.deletingAt !== undefined) return null;
    const { script, membership, project } = await requireScriptAccess(ctx, scriptId, "viewer");
    const body = await ctx.db.get(script.draftBodyId);
    if (!body) return null;
    const versions = await ctx.db
      .query("scriptVersions")
      .withIndex("by_script_and_number", (q) => q.eq("scriptId", scriptId))
      .order("desc")
      .take(MAX_VERSIONS);
    return {
      _id: script._id,
      projectId: script.projectId,
      projectName: project.name,
      title: script.title,
      scenes: body.scenes,
      frames: await frameUrls(ctx, scriptId, body.scenes),
      draftRevision: script.draftRevision,
      updatedByName: script.updatedByName,
      latestVersion: script.latestVersion,
      editedSinceSent: script.latestVersion > 0 && script.draftRevision !== script.sentRevision,
      role: membership.role,
      versions: await Promise.all(
        versions.map(async (version) => {
          const requests = await versionRequests(ctx, scriptId, version.number);
          return {
            number: version.number,
            title: version.title,
            message: version.message ?? null,
            sentByName: version.sentByName,
            sentAt: version.sentAt,
            status: versionStatus(requests),
            reviewers: await Promise.all(requests.map((request) => describeRequest(ctx, request))),
          };
        }),
      ),
    };
  },
});

async function describeRequest(ctx: QueryCtx, request: Doc<"scriptRequests">) {
  const reviewer = await ctx.db.get(request.reviewerId);
  return {
    requestId: request._id,
    reviewerId: request.reviewerId,
    name: reviewer?.name ?? null,
    email: reviewer?.email ?? "",
    removed: reviewer?.removedAt !== undefined,
    lastOpenedAt: reviewer?.lastOpenedAt ?? null,
    delivery: request.deliveryState,
    outcome: request.outcome ?? null,
    note: request.note ?? null,
    decidedAt: request.decidedAt ?? null,
  };
}

/** The scenes of one version that was sent. */
export const getVersion = query({
  args: { scriptId: v.id("scripts"), number: v.number() },
  handler: async (ctx, { scriptId, number }) => {
    const { script } = await requireScriptAccess(ctx, scriptId, "viewer");
    const version = await findVersion(ctx, script._id, number);
    const body = version ? await ctx.db.get(version.bodyId) : null;
    if (!version || !body) return null;
    return {
      number,
      title: version.title,
      scenes: body.scenes,
      frames: await frameUrls(ctx, scriptId, body.scenes),
    };
  },
});

/** Saves the draft. Refuses to overwrite a save the editor hasn't seen. */
export const save = mutation({
  args: {
    scriptId: v.id("scripts"),
    baseRevision: v.number(),
    title: v.string(),
    scenes: v.array(sceneValidator),
  },
  returns: v.union(
    v.object({ ok: v.literal(true), revision: v.number() }),
    v.object({ ok: v.literal(false), updatedByName: v.string() }),
  ),
  handler: async (ctx, args) => {
    const { user, script } = await requireScriptAccess(ctx, args.scriptId, "member");
    if (script.draftRevision !== args.baseRevision) {
      return { ok: false as const, updatedByName: script.updatedByName };
    }
    const title = cleanTitle(args.title);
    await checkScenes(ctx, script._id, args.scenes);
    const revision = script.draftRevision + 1;
    await ctx.db.patch(script.draftBodyId, { scenes: args.scenes });
    await ctx.db.patch(script._id, {
      title,
      draftRevision: revision,
      sceneCount: args.scenes.length,
      updatedAt: Date.now(),
      updatedByName: identityName(user),
    });
    return { ok: true as const, revision };
  },
});

export const remove = mutation({
  args: { scriptId: v.id("scripts") },
  returns: v.null(),
  handler: async (ctx, { scriptId }) => {
    await requireScriptAccess(ctx, scriptId, "admin");
    await ctx.db.patch(scriptId, { deletingAt: Date.now() });
    await ctx.scheduler.runAfter(0, internal.scriptDeletion.continueDelete, { scriptId });
    return null;
  },
});

/** What a picture really is, whatever its name says. Null for anything we don't show. */
function pictureType(bytes: Uint8Array) {
  const starts = (at: number, ...values: number[]) => values.every((v, i) => bytes[at + i] === v);
  if (starts(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0, 0x89, 0x50, 0x4e, 0x47)) return "image/png";
  // "RIFF", its length, "WEBP"
  if (starts(0, 0x52, 0x49, 0x46, 0x46) && starts(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

/**
 * Stores a storyboard picture. It comes as an argument, not through an upload URL,
 * so its size, the person and the team's storage are checked before anything is kept.
 */
export const addPicture = action({
  args: { scriptId: v.id("scripts"), picture: v.bytes() },
  returns: v.object({ frameId: v.id("scriptFrames"), url: v.string() }),
  handler: async (
    ctx,
    { scriptId, picture },
  ): Promise<{ frameId: Id<"scriptFrames">; url: string }> => {
    const size = picture.byteLength;
    const type = pictureType(new Uint8Array(picture));
    if (!type) throw new ConvexError("Use a JPEG, PNG or WebP picture.");
    if (size > MAX_FRAME_BYTES) throw new ConvexError("That picture is too large.");
    await ctx.runQuery(internal.scripts.checkPicture, { scriptId, size });
    const storageId = await ctx.storage.store(new Blob([picture], { type }));
    try {
      const url = await ctx.storage.getUrl(storageId);
      if (!url) throw new Error("Stored picture has no address");
      // Last: once the script has it, the file must not be deleted.
      const frameId = await ctx.runMutation(internal.scripts.keepPicture, {
        scriptId,
        storageId,
        size,
      });
      return { frameId, url };
    } catch (error) {
      await ctx.storage.delete(storageId);
      throw error;
    }
  },
});

async function assertPictureFits(ctx: QueryCtx, scriptId: Id<"scripts">, size: number) {
  const { script } = await requireScriptAccess(ctx, scriptId, "member");
  const frames = await ctx.db
    .query("scriptFrames")
    .withIndex("by_script", (q) => q.eq("scriptId", script._id))
    .take(MAX_FRAMES);
  if (frames.length >= MAX_FRAMES) {
    throw new ConvexError("This script has reached its picture limit.");
  }
  await assertTeamCanStoreBytes(ctx, script.teamId, size);
  return script;
}

export const checkPicture = internalQuery({
  args: { scriptId: v.id("scripts"), size: v.number() },
  returns: v.null(),
  handler: async (ctx, { scriptId, size }) => {
    await assertPictureFits(ctx, scriptId, size);
    return null;
  },
});

export const keepPicture = internalMutation({
  args: { scriptId: v.id("scripts"), storageId: v.id("_storage"), size: v.number() },
  returns: v.id("scriptFrames"),
  handler: async (ctx, { scriptId, storageId, size }) => {
    const script = await assertPictureFits(ctx, scriptId, size);
    await ctx.db.patch(scriptId, { pictureBytes: script.pictureBytes + size });
    return await ctx.db.insert("scriptFrames", { scriptId, storageId, size });
  },
});
