import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalQuery, query } from "./_generated/server";
import { requireProjectAccess } from "./auth";
import { assertTeamCanStoreBytes } from "./billingHelpers";
import { internalMutation, mutation } from "./functions";
import { LEGACY_SINGLE_PUT_MAX_BYTES } from "./uploadLimits";

export const list = query({
  args: { projectId: v.id("projects"), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { projectId, paginationOpts }) => {
    await requireProjectAccess(ctx, projectId);
    const result = await ctx.db
      .query("projectAssets")
      .withIndex("by_project", (q) => q.eq("projectId", projectId).eq("ready", true))
      .order("desc")
      .paginate(paginationOpts);
    return {
      ...result,
      page: result.page.map(({ _id, filename, size }) => ({ _id, filename, size })),
    };
  },
});

export const create = internalMutation({
  args: { projectId: v.id("projects"), filename: v.string(), size: v.number() },
  handler: async (ctx, { projectId, filename, size }) => {
    const { project, user } = await requireProjectAccess(ctx, projectId, "member");
    if (!Number.isSafeInteger(size) || size <= 0 || size > LEGACY_SINGLE_PUT_MAX_BYTES) {
      throw new Error("Asset files must be between 1 byte and 5 GiB.");
    }
    filename = filename.trim();
    // eslint-disable-next-line no-control-regex
    if (!filename || filename.length > 255 || /[\u0000-\u001f\u007f]/u.test(filename)) {
      throw new Error("Invalid asset filename.");
    }
    await assertTeamCanStoreBytes(ctx, project.teamId, size);
    const key = `project-assets/${projectId}/${crypto.randomUUID()}`;
    const assetId = await ctx.db.insert("projectAssets", {
      projectId,
      filename,
      size,
      key,
      owner: user.subject,
      ready: false,
    });
    await ctx.scheduler.runAfter(3_900_000, internal.projectAssets.expire, {
      assetId,
      staged: key + ".incoming",
    });
    return { assetId, key };
  },
});

export const get = internalQuery({
  args: { assetId: v.id("projectAssets"), upload: v.boolean() },
  handler: async (ctx, { assetId, upload }) => {
    const asset = await ctx.db.get(assetId);
    if (!asset) throw new Error("Asset not found.");
    const { user } = await requireProjectAccess(ctx, asset.projectId, upload ? "member" : "viewer");
    if (upload ? asset.owner !== user.subject : !asset.ready) throw new Error("Asset unavailable.");
    return asset;
  },
});

export const complete = internalMutation({
  args: { assetId: v.id("projectAssets"), size: v.number(), key: v.string() },
  handler: async (ctx, { assetId, size, key }) => {
    const asset = await ctx.db.get(assetId);
    if (!asset) return false;
    if (asset.size !== size) throw new Error("Uploaded asset size does not match.");
    const { user } = await requireProjectAccess(ctx, asset.projectId, "member");
    if (asset.owner !== user.subject) throw new Error("Asset unavailable.");
    if (asset.ready) return false;
    await ctx.db.patch(assetId, { ready: true, key });
    return true;
  },
});

export const expire = internalMutation({
  args: { assetId: v.id("projectAssets"), staged: v.string() },
  handler: async (ctx, { assetId, staged }) => {
    const asset = await ctx.db.get(assetId);
    if (asset && !asset.ready) await ctx.db.delete(assetId);
    await ctx.scheduler.runAfter(0, internal.projectAssetActions.deleteObject, { key: staged });
  },
});

export const remove = mutation({
  args: { assetId: v.id("projectAssets") },
  handler: async (ctx, { assetId }) => {
    const asset = await ctx.db.get(assetId);
    if (!asset || !asset.ready) return;
    await requireProjectAccess(ctx, asset.projectId, "admin");
    await ctx.db.delete(assetId);
    await ctx.scheduler.runAfter(0, internal.projectAssetActions.deleteObject, { key: asset.key });
  },
});
