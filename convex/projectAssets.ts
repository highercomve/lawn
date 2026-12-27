import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { requireProjectAccess } from "./auth";
import { assertTeamCanStoreBytes } from "./billingHelpers";
import { internalMutation, mutation } from "./functions";
import { LEGACY_SINGLE_PUT_MAX_BYTES } from "./uploadLimits";

// Raw project files, organized in nested folders like a drive. Nothing here
// is processed: files go to the bucket as-is and come back byte for byte.

const MAX_FOLDERS_PER_PARENT = 1000;
const MAX_FOLDER_DEPTH = 32;
const MOVE_SUBTREE_SCAN_LIMIT = 2000;
// Bounds for a whole-folder download manifest (the desktop app's sync).
const MANIFEST_MAX_FOLDERS = 2000;
const MANIFEST_MAX_FILES = 10000;
const PURGE_BATCH = 100;

const folderId = v.optional(v.id("projectAssetFolders"));

export function cleanName(raw: string, kind: "folder" | "file") {
  const name = raw.trim();
  // eslint-disable-next-line no-control-regex
  if (!name || name.length > 255 || /[\u0000-\u001f\u007f/\\]/u.test(name)) {
    throw new ConvexError(`Invalid ${kind} name.`);
  }
  if (name === "." || name === "..") throw new ConvexError(`Invalid ${kind} name.`);
  return name;
}

async function childFolders(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  parentId: Id<"projectAssetFolders"> | undefined,
) {
  return await ctx.db
    .query("projectAssetFolders")
    .withIndex("by_parent", (q) => q.eq("projectId", projectId).eq("parentId", parentId))
    .take(MAX_FOLDERS_PER_PARENT);
}

async function findChildFolder(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  parentId: Id<"projectAssetFolders"> | undefined,
  name: string,
) {
  const wanted = name.toLocaleLowerCase();
  return (await childFolders(ctx, projectId, parentId)).find(
    (folder) => folder.name.toLocaleLowerCase() === wanted,
  );
}

// A folder that exists and belongs to this project, or the root (undefined).
async function requireFolder(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  id: Id<"projectAssetFolders"> | undefined,
) {
  if (!id) return null;
  const folder = await ctx.db.get(id);
  if (!folder || folder.projectId !== projectId) throw new ConvexError("Folder not found.");
  return folder;
}

async function folderPath(ctx: QueryCtx, folder: Doc<"projectAssetFolders"> | null) {
  const path: { _id: Id<"projectAssetFolders">; name: string }[] = [];
  let current = folder;
  while (current && path.length < MAX_FOLDER_DEPTH + 1) {
    path.unshift({ _id: current._id, name: current.name });
    current = current.parentId ? await ctx.db.get(current.parentId) : null;
  }
  return path;
}

async function assertUniqueFolderName(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  parentId: Id<"projectAssetFolders"> | undefined,
  name: string,
  except?: Id<"projectAssetFolders">,
) {
  const existing = await findChildFolder(ctx, projectId, parentId, name);
  if (existing && existing._id !== except) {
    throw new ConvexError(`A folder named "${existing.name}" already exists here.`);
  }
  const siblings = await childFolders(ctx, projectId, parentId);
  if (!existing && siblings.length >= MAX_FOLDERS_PER_PARENT) {
    throw new ConvexError(`A folder can hold at most ${MAX_FOLDERS_PER_PARENT} folders.`);
  }
}

// ---------------------------------------------------------------- reads

// One folder's header data: where it is and the folders inside it.
export const getFolder = query({
  args: { projectId: v.id("projects"), folderId },
  handler: async (ctx, args) => {
    await requireProjectAccess(ctx, args.projectId);
    const folder = args.folderId ? await ctx.db.get(args.folderId) : null;
    if (args.folderId && (!folder || folder.projectId !== args.projectId)) return null;
    const folders = await childFolders(ctx, args.projectId, args.folderId);
    return {
      path: await folderPath(ctx, folder),
      folders: folders.map(({ _id, _creationTime, name }) => ({ _id, _creationTime, name })),
    };
  },
});

// Files in one folder, by name.
export const list = query({
  args: { projectId: v.id("projects"), folderId, paginationOpts: paginationOptsValidator },
  handler: async (ctx, { projectId, folderId, paginationOpts }) => {
    await requireProjectAccess(ctx, projectId);
    const result = await ctx.db
      .query("projectAssets")
      .withIndex("by_folder_name", (q) =>
        q.eq("projectId", projectId).eq("folderId", folderId).eq("ready", true),
      )
      .paginate(paginationOpts);
    return {
      ...result,
      page: result.page.map(({ _id, _creationTime, filename, size }) => ({
        _id,
        _creationTime,
        filename,
        size,
      })),
    };
  },
});

// Every file under a folder with its path relative to that folder, for
// downloading a whole folder (desktop app, or the browser where it can write
// directories). Signed URLs come from projectAssetActions.downloadUrls.
export const folderManifest = query({
  args: { projectId: v.id("projects"), folderId },
  handler: async (ctx, args) => {
    const { project } = await requireProjectAccess(ctx, args.projectId);
    const root = await requireFolder(ctx, args.projectId, args.folderId);
    const folders: string[] = [];
    const files: { assetId: Id<"projectAssets">; path: string; size: number }[] = [];
    const queue: { id: Id<"projectAssetFolders"> | undefined; path: string }[] = [
      { id: args.folderId, path: "" },
    ];
    while (queue.length) {
      const { id, path } = queue.shift()!;
      const assets = await ctx.db
        .query("projectAssets")
        .withIndex("by_folder_name", (q) =>
          q.eq("projectId", args.projectId).eq("folderId", id).eq("ready", true),
        )
        .take(MANIFEST_MAX_FILES - files.length + 1);
      for (const asset of assets) {
        files.push({ assetId: asset._id, path: path + asset.filename, size: asset.size });
      }
      if (files.length > MANIFEST_MAX_FILES) {
        throw new ConvexError(
          `This folder has more than ${MANIFEST_MAX_FILES} files. Download its subfolders instead.`,
        );
      }
      for (const child of await childFolders(ctx, args.projectId, id)) {
        folders.push(path + child.name);
        if (folders.length > MANIFEST_MAX_FOLDERS) {
          throw new ConvexError(
            `This folder has more than ${MANIFEST_MAX_FOLDERS} folders. Download its subfolders instead.`,
          );
        }
        queue.push({ id: child._id, path: path + child.name + "/" });
      }
    }
    return {
      name: root?.name ?? project.name + " assets",
      folders,
      files,
      totalBytes: files.reduce((sum, file) => sum + file.size, 0),
    };
  },
});

// ------------------------------------------------------------- folders

async function insertFolder(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  parentId: Id<"projectAssetFolders"> | undefined,
  name: string,
  createdBy: string,
) {
  const parent = await requireFolder(ctx, projectId, parentId);
  if ((await folderPath(ctx, parent)).length >= MAX_FOLDER_DEPTH) {
    throw new ConvexError(`Folders can be nested at most ${MAX_FOLDER_DEPTH} levels deep.`);
  }
  await assertUniqueFolderName(ctx, projectId, parentId, name);
  return await ctx.db.insert("projectAssetFolders", { projectId, parentId, name, createdBy });
}

export const createFolder = mutation({
  args: { projectId: v.id("projects"), parentId: folderId, name: v.string() },
  handler: async (ctx, args) => {
    const { user } = await requireProjectAccess(ctx, args.projectId, "member");
    const name = cleanName(args.name, "folder");
    return await insertFolder(ctx, args.projectId, args.parentId, name, user.subject);
  },
});

// Finds or creates each folder of a relative path, for folder uploads.
export const ensureFolderPath = mutation({
  args: { projectId: v.id("projects"), parentId: folderId, path: v.array(v.string()) },
  handler: async (ctx, args) => {
    const { user } = await requireProjectAccess(ctx, args.projectId, "member");
    if (args.path.length > MAX_FOLDER_DEPTH) {
      throw new ConvexError(`Folders can be nested at most ${MAX_FOLDER_DEPTH} levels deep.`);
    }
    await requireFolder(ctx, args.projectId, args.parentId);
    let current = args.parentId;
    for (const segment of args.path) {
      const name = cleanName(segment, "folder");
      const existing = await findChildFolder(ctx, args.projectId, current, name);
      current = existing
        ? existing._id
        : await insertFolder(ctx, args.projectId, current, name, user.subject);
    }
    return current ?? null;
  },
});

export const renameFolder = mutation({
  args: { folderId: v.id("projectAssetFolders"), name: v.string() },
  handler: async (ctx, args) => {
    const folder = await ctx.db.get(args.folderId);
    if (!folder) throw new ConvexError("Folder not found.");
    await requireProjectAccess(ctx, folder.projectId, "member");
    const name = cleanName(args.name, "folder");
    await assertUniqueFolderName(ctx, folder.projectId, folder.parentId, name, folder._id);
    await ctx.db.patch(folder._id, { name });
  },
});

async function assertAssetSubtreeFitsDepth(
  ctx: MutationCtx,
  folder: Doc<"projectAssetFolders">,
  depth: number,
) {
  const pending = [{ id: folder._id, depth }];
  let remaining = MOVE_SUBTREE_SCAN_LIMIT - 1;
  while (pending.length) {
    const current = pending.pop()!;
    const children = await ctx.db
      .query("projectAssetFolders")
      .withIndex("by_parent", (q) => q.eq("projectId", folder.projectId).eq("parentId", current.id))
      .take(current.depth === MAX_FOLDER_DEPTH ? 1 : remaining + 1);
    if (current.depth === MAX_FOLDER_DEPTH && children.length) {
      throw new ConvexError(`Folders can be nested at most ${MAX_FOLDER_DEPTH} levels deep.`);
    }
    if (children.length > remaining) {
      throw new ConvexError("This folder tree is too large to move in one step.");
    }
    remaining -= children.length;
    for (const child of children) {
      pending.push({ id: child._id, depth: current.depth + 1 });
    }
  }
}

export const moveFolder = mutation({
  args: { folderId: v.id("projectAssetFolders"), parentId: folderId },
  handler: async (ctx, args) => {
    const folder = await ctx.db.get(args.folderId);
    if (!folder) throw new ConvexError("Folder not found.");
    await requireProjectAccess(ctx, folder.projectId, "member");
    if (folder.parentId === args.parentId) return;
    const parent = await requireFolder(ctx, folder.projectId, args.parentId);
    const parentPath = await folderPath(ctx, parent);
    if (parentPath.some((segment) => segment._id === folder._id)) {
      throw new ConvexError("A folder can't be moved into itself.");
    }
    if (parentPath.length >= MAX_FOLDER_DEPTH) {
      throw new ConvexError(`Folders can be nested at most ${MAX_FOLDER_DEPTH} levels deep.`);
    }
    await assertAssetSubtreeFitsDepth(ctx, folder, parentPath.length + 1);
    await assertUniqueFolderName(ctx, folder.projectId, args.parentId, folder.name);
    await ctx.db.patch(folder._id, { parentId: args.parentId });
  },
});

// The folder disappears at once; its contents are removed in the background.
export const deleteFolder = mutation({
  args: { folderId: v.id("projectAssetFolders") },
  handler: async (ctx, args) => {
    const folder = await ctx.db.get(args.folderId);
    if (!folder) return;
    await requireProjectAccess(ctx, folder.projectId, "admin");
    await ctx.db.delete(folder._id);
    await ctx.scheduler.runAfter(0, internal.projectAssets.purgeFolder, {
      projectId: folder.projectId,
      folderId: folder._id,
    });
  },
});

export const purgeFolder = internalMutation({
  args: { projectId: v.id("projects"), folderId: v.id("projectAssetFolders") },
  handler: async (ctx, { projectId, folderId }) => {
    const assets = await ctx.db
      .query("projectAssets")
      .withIndex("by_folder_name", (q) => q.eq("projectId", projectId).eq("folderId", folderId))
      .take(PURGE_BATCH);
    for (const asset of assets) {
      await ctx.db.delete(asset._id);
      if (asset.ready) {
        await ctx.scheduler.runAfter(0, internal.projectAssetActions.deleteObject, {
          key: asset.key,
        });
      }
    }
    const children = await ctx.db
      .query("projectAssetFolders")
      .withIndex("by_parent", (q) => q.eq("projectId", projectId).eq("parentId", folderId))
      .take(PURGE_BATCH);
    for (const child of children) {
      await ctx.db.delete(child._id);
      await ctx.scheduler.runAfter(0, internal.projectAssets.purgeFolder, {
        projectId,
        folderId: child._id,
      });
    }
    if (assets.length === PURGE_BATCH || children.length === PURGE_BATCH) {
      await ctx.scheduler.runAfter(0, internal.projectAssets.purgeFolder, { projectId, folderId });
    }
  },
});

// --------------------------------------------------------------- files

export const create = internalMutation({
  args: { projectId: v.id("projects"), folderId, filename: v.string(), size: v.number() },
  handler: async (ctx, { projectId, folderId, filename, size }) => {
    const { project, user } = await requireProjectAccess(ctx, projectId, "member");
    if (!Number.isSafeInteger(size) || size <= 0 || size > LEGACY_SINGLE_PUT_MAX_BYTES) {
      throw new ConvexError("Asset files must be between 1 byte and 5 GiB.");
    }
    filename = cleanName(filename, "file");
    await requireFolder(ctx, projectId, folderId);
    await assertTeamCanStoreBytes(ctx, project.teamId, size);
    const key = `project-assets/${projectId}/${crypto.randomUUID()}`;
    const assetId = await ctx.db.insert("projectAssets", {
      projectId,
      folderId,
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
    if (!asset) throw new ConvexError("Asset not found.");
    const { user } = await requireProjectAccess(ctx, asset.projectId, upload ? "member" : "viewer");
    if (upload ? asset.owner !== user.subject : !asset.ready) {
      throw new ConvexError("Asset unavailable.");
    }
    return asset;
  },
});

export const complete = internalMutation({
  args: { assetId: v.id("projectAssets"), size: v.number(), key: v.string() },
  handler: async (ctx, { assetId, size, key }) => {
    const asset = await ctx.db.get(assetId);
    if (!asset) return false;
    if (asset.size !== size) throw new ConvexError("Uploaded asset size does not match.");
    const { user } = await requireProjectAccess(ctx, asset.projectId, "member");
    if (asset.owner !== user.subject) throw new ConvexError("Asset unavailable.");
    if (asset.ready) return false;
    // The folder was deleted while the file was uploading: drop the file too.
    if (asset.folderId && !(await ctx.db.get(asset.folderId))) {
      await ctx.db.delete(assetId);
      return false;
    }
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

export const rename = mutation({
  args: { assetId: v.id("projectAssets"), filename: v.string() },
  handler: async (ctx, args) => {
    const asset = await ctx.db.get(args.assetId);
    if (!asset || !asset.ready) throw new ConvexError("Asset not found.");
    await requireProjectAccess(ctx, asset.projectId, "member");
    await ctx.db.patch(asset._id, { filename: cleanName(args.filename, "file") });
  },
});

export const move = mutation({
  args: { assetId: v.id("projectAssets"), folderId },
  handler: async (ctx, args) => {
    const asset = await ctx.db.get(args.assetId);
    if (!asset || !asset.ready) throw new ConvexError("Asset not found.");
    await requireProjectAccess(ctx, asset.projectId, "member");
    await requireFolder(ctx, asset.projectId, args.folderId);
    await ctx.db.patch(asset._id, { folderId: args.folderId });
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

// Bucket keys this project's assets use, including staged uploads in progress.
export const storageKeysForProject = internalQuery({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const keys: string[] = [];
    for (const ready of [true, false]) {
      const assets = await ctx.db
        .query("projectAssets")
        .withIndex("by_project", (q) => q.eq("projectId", projectId).eq("ready", ready))
        .collect();
      for (const asset of assets) keys.push(asset.key, asset.key + ".incoming");
    }
    return keys;
  },
});
