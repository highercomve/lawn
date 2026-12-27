/// <reference types="vite/client" />
import migrationsTest from "@convex-dev/migrations/test";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import {
  assertTeamCanStoreBytes,
  countTeamStorageBytes,
  getTeamStorageUsedBytes,
  findTeamStorage,
  TEAM_PLAN_STORAGE_LIMIT_BYTES,
} from "./billingHelpers";
import { findFolderStats, triggers } from "./functions";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const deleteFile = vi.hoisted(() => vi.fn());
vi.mock("./bucketCleanup", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./bucketCleanup")>()),
  deleteAllVersionsOf: deleteFile,
  deleteAllVersionsUnder: vi.fn(),
}));

afterEach(() => vi.useRealTimers());

async function seedTeam(ctx: MutationCtx, slug: string, storageUsedBytes?: number) {
  const teamId = await ctx.db.insert("teams", {
    name: slug,
    slug,
    ownerClerkId: "owner",
    plan: "basic",
  });
  const storageId =
    storageUsedBytes === undefined
      ? undefined
      : await ctx.db.insert("teamStorage", { teamId, usedBytes: storageUsedBytes });
  const memberId = await ctx.db.insert("teamMembers", {
    teamId,
    userClerkId: "owner",
    userEmail: "o@example.test",
    userName: "Owner",
    role: "owner",
  });
  const projectId = await ctx.db.insert("projects", { teamId, name: "Project" });
  return { teamId, memberId, projectId, storageId };
}

function videoFields(projectId: Id<"projects">, publicId: string) {
  return {
    projectId,
    publicId,
    title: publicId,
    uploadedByClerkId: "owner",
    uploaderName: "Owner",
    visibility: "private" as const,
    status: "ready" as const,
    workflowStatus: "review" as const,
  };
}

function noteFields(videoId: Id<"videos">) {
  return {
    videoId,
    userClerkId: "reviewer",
    userName: "Reviewer",
    text: "Note",
    timestampSeconds: 0,
    resolved: false,
  };
}

test("storage tracks inserts, size and status changes, moves and deletes on both file tables", async () => {
  const t = convexTest(schema, modules);
  await t.run(async (plain) => {
    const ctx = triggers.wrapDB(plain);
    const a = await seedTeam(ctx, "a", 0);
    const b = await seedTeam(ctx, "b", 0);
    const asset = await ctx.db.insert("projectAssets", {
      projectId: a.projectId,
      owner: "owner",
      filename: "a",
      key: "a",
      ready: false,
      size: 15,
    });
    const video = await ctx.db.insert("videos", { ...videoFields(a.projectId, "a"), fileSize: 20 });
    const totals = () =>
      Promise.all(
        [a, b].map(({ teamId }) =>
          findTeamStorage(ctx, teamId).then((storage) => storage?.usedBytes),
        ),
      );
    expect(await totals()).toEqual([35, 0]);
    await ctx.db.patch(video, { fileSize: 30 });
    await ctx.db.patch(asset, { size: 18, ready: true });
    expect(await totals()).toEqual([48, 0]);
    // Processing failed: the file is kept for a retry, so it still counts.
    await ctx.db.patch(video, { status: "failed", s3Key: "cut.mp4" });
    expect(await totals()).toEqual([48, 0]);
    // Only part of a file is stored, then none of it.
    await ctx.db.patch(video, { s3MultipartUploadId: "session" });
    expect(await totals()).toEqual([18, 0]);
    await ctx.db.patch(video, { s3MultipartUploadId: undefined });
    expect(await totals()).toEqual([48, 0]);
    expect(await countTeamStorageBytes(ctx, a.teamId)).toBe(48);
    await ctx.db.patch(video, { s3Key: undefined });
    expect(await totals()).toEqual([18, 0]);
    await ctx.db.patch(video, { status: "ready" });
    await ctx.db.patch(video, { projectId: b.projectId });
    await ctx.db.patch(asset, { projectId: b.projectId });
    expect(await totals()).toEqual([0, 48]);
    await ctx.db.delete(video);
    await ctx.db.delete(asset);
    expect(await totals()).toEqual([0, 0]);

    const orphan = await ctx.db.insert("videos", {
      ...videoFields(b.projectId, "orphan"),
      fileSize: 9,
    });
    if (b.storageId) await ctx.db.delete(b.storageId);
    await ctx.db.delete(b.teamId);
    await ctx.db.patch(orphan, { projectId: a.projectId });
    expect(await getTeamStorageUsedBytes(ctx, a.teamId)).toBe(9);
    const orphanAsset = await ctx.db.insert("projectAssets", {
      projectId: b.projectId,
      owner: "owner",
      filename: "orphan",
      key: "orphan",
      ready: true,
      size: 7,
    });
    await ctx.db.delete(b.projectId);
    await ctx.db.patch(orphanAsset, { projectId: a.projectId });
    expect(await getTeamStorageUsedBytes(ctx, a.teamId)).toBe(16);
  });
});

test("comment totals count replies and track moves and removals", async () => {
  const t = convexTest(schema, modules);
  await t.run(async (plain) => {
    const ctx = triggers.wrapDB(plain);
    const { projectId } = await seedTeam(ctx, "team");
    const video = await ctx.db.insert("videos", {
      ...videoFields(projectId, "a"),
      commentCount: 0,
    });
    const other = await ctx.db.insert("videos", {
      ...videoFields(projectId, "b"),
      commentCount: 0,
    });
    const note = await ctx.db.insert("comments", noteFields(video));
    const reply = await ctx.db.insert("comments", { ...noteFields(video), parentId: note });
    expect((await ctx.db.get(video))?.commentCount).toBe(2);
    await ctx.db.patch(note, { resolved: true });
    expect((await ctx.db.get(video))?.commentCount).toBe(2);
    await ctx.db.patch(reply, { videoId: other, parentId: undefined });
    expect((await ctx.db.get(video))?.commentCount).toBe(1);
    expect((await ctx.db.get(other))?.commentCount).toBe(1);
    await ctx.db.delete(note);
    expect((await ctx.db.get(video))?.commentCount).toBe(0);
  });
});

test("legacy writes leave totals unset until migrations backfill them", async () => {
  vi.useFakeTimers();
  const t = convexTest(schema, modules);
  migrationsTest.register(t);
  const { teamId, projectId, video, note } = await t.run(async (plain) => {
    const ctx = triggers.wrapDB(plain);
    const { teamId, projectId } = await seedTeam(plain, "");
    const video = await ctx.db.insert("videos", { ...videoFields(projectId, "a"), fileSize: 11 });
    const note = await ctx.db.insert("comments", noteFields(video));
    const reply = await ctx.db.insert("comments", { ...noteFields(video), parentId: note });
    await ctx.db.delete(reply);
    await ctx.db.patch(video, { fileSize: 13 });
    expect(await findTeamStorage(ctx, teamId)).toBeNull();
    expect(await findFolderStats(ctx, projectId)).toBeNull();
    expect((await ctx.db.get(video))?.commentCount).toBeUndefined();
    expect(await getTeamStorageUsedBytes(ctx, teamId)).toBe(13);
    return { teamId, projectId, video, note };
  });

  for (let attempt = 0; attempt < 2; attempt++) {
    await t.mutation(internal.migrations.runAll, {});
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
    await t.run(async (ctx) => {
      expect((await findTeamStorage(ctx, teamId))?.usedBytes).toBe(13);
      expect(await findFolderStats(ctx, projectId)).toMatchObject({
        videoCount: 1,
        subfolderCount: 0,
      });
      expect((await ctx.db.get(teamId))?.slug).toBe("team");
      expect((await ctx.db.get(video))?.commentCount).toBe(1);
      expect((await ctx.db.get(note))?.teamId).toBe(teamId);
    });
  }
});

test("quota checks use stored bytes including a stored zero", async () => {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const { teamId, projectId, storageId } = await seedTeam(ctx, "team", 0);
    await ctx.db.patch(teamId, { compPlan: "basic" });
    const cap = TEAM_PLAN_STORAGE_LIMIT_BYTES.basic;
    await ctx.db.insert("videos", { ...videoFields(projectId, "a"), fileSize: cap });
    await expect(assertTeamCanStoreBytes(ctx, teamId, 1)).resolves.toMatchObject({
      storageUsedBytes: 0,
    });
    if (!storageId) throw new Error("Missing storage row");
    await ctx.db.patch(storageId, { usedBytes: cap });
    await expect(assertTeamCanStoreBytes(ctx, teamId, 1)).rejects.toThrow("Storage limit reached");
  });
});

test("inbox finds new notes on old videos and in new projects across teams", async () => {
  const t = convexTest(schema, modules);
  const { old, recent, since } = await t.run(async (ctx) => {
    const archived = await seedTeam(ctx, "archive");
    const old = await ctx.db.insert("videos", videoFields(archived.projectId, "old"));
    const oldNote = await ctx.db.insert("comments", {
      ...noteFields(old),
      teamId: archived.teamId,
    });
    const note = await ctx.db.get(oldNote);
    for (let i = 0; i < 51; i++)
      await ctx.db.insert("videos", videoFields(archived.projectId, `cut-${i}`));
    for (let i = 0; i < 300; i++)
      await ctx.db.insert("projects", { teamId: archived.teamId, name: `Folder ${i}` });
    const newer = await seedTeam(ctx, "new");
    const recent = await ctx.db.insert("videos", videoFields(newer.projectId, "recent"));
    await ctx.db.insert("comments", { ...noteFields(old), teamId: archived.teamId });
    await ctx.db.insert("comments", { ...noteFields(recent), teamId: newer.teamId });
    return { old, recent, since: note?._creationTime };
  });
  const user = t.withIdentity({ subject: "owner" });
  expect((await user.query(api.comments.inbox, { since })).map(({ videoId }) => videoId)).toEqual([
    recent,
    old,
  ]);
  await expect(user.query(api.comments.inbox, { since: Date.now() + 1000 })).resolves.toEqual([]);
});

test("private note authors lose editing and deletion when their membership ends", async () => {
  const t = convexTest(schema, modules);
  const { videoId, memberId } = await t.run(async (ctx) => {
    const { projectId, memberId } = await seedTeam(ctx, "team");
    return { memberId, videoId: await ctx.db.insert("videos", videoFields(projectId, "a")) };
  });
  const user = t.withIdentity({ subject: "owner" });
  const commentId = await user.mutation(api.comments.create, {
    videoId,
    text: "Comment",
    timestampSeconds: 1,
  });
  await t.run((ctx) => ctx.db.delete(memberId));
  await expect(user.mutation(api.comments.update, { commentId, text: "Edit" })).rejects.toThrow(
    "Not a team member",
  );
  await expect(user.mutation(api.comments.remove, { commentId })).rejects.toThrow(
    "Not a team member",
  );
});

test("member comments validate text and timestamps on create and edit", async () => {
  const t = convexTest(schema, modules);
  const videoId = await t.run(async (ctx) => {
    const { projectId } = await seedTeam(ctx, "team");
    return ctx.db.insert("videos", videoFields(projectId, "a"));
  });
  const user = t.withIdentity({ subject: "owner" });
  const commentId = await user.mutation(api.comments.create, {
    videoId,
    text: "Comment",
    timestampSeconds: 1,
  });
  await expect(user.mutation(api.comments.update, { commentId, text: " " })).rejects.toThrow(
    "Enter a comment",
  );
  await expect(
    user.mutation(api.comments.create, { videoId, text: "Note", timestampSeconds: Infinity }),
  ).rejects.toThrow("Choose a valid time");
});

test("team deletion disappears immediately and drains more than 1000 bucket files in batches", async () => {
  vi.useFakeTimers();
  deleteFile.mockClear();
  const t = convexTest(schema, modules);
  const { teamId, projectId } = await t.run(async (ctx) => {
    const result = await seedTeam(ctx, "team", 1001);
    for (let i = 0; i < 160; i++) {
      await ctx.db.insert("teamMembers", {
        teamId: result.teamId,
        userClerkId: `editor-${i}`,
        userEmail: `editor-${i}@example.test`,
        userName: "Editor",
        role: "viewer",
      });
    }
    const child = await ctx.db.insert("projects", {
      teamId: result.teamId,
      parentId: result.projectId,
      name: "Child",
    });
    await ctx.db.insert("projectAssetFolders", {
      projectId: child,
      name: "Assets",
      createdBy: "owner",
    });
    for (let i = 0; i < 1001; i++) {
      await ctx.db.insert("projectAssets", {
        projectId: child,
        owner: "owner",
        filename: String(i),
        key: `asset-${i}`,
        ready: true,
        size: 1,
      });
    }
    return result;
  });
  const user = t.withIdentity({ subject: "owner" });
  await user.mutation(api.teams.deleteTeam, { teamId });
  await expect(user.query(api.teams.list, {})).resolves.toEqual([]);
  expect(await t.run((ctx) => findTeamStorage(ctx, teamId))).toBeNull();
  expect(await t.run((ctx) => ctx.db.get(projectId))).not.toBeNull();
  await expect(
    t.withIdentity({ subject: "editor-159" }).query(api.projects.list, { teamId }),
  ).rejects.toThrow("Not a team member");
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  await t.run(async (ctx) => {
    expect(await ctx.db.query("teamMembers").first()).toBeNull();
    expect(await ctx.db.query("projects").first()).toBeNull();
    expect(await ctx.db.query("projectAssets").first()).toBeNull();
    expect(await ctx.db.query("projectAssetFolders").first()).toBeNull();
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    expect(jobs.filter(({ name }) => name.includes("continueTeamDelete")).length).toBeGreaterThan(
      6,
    );
  });
  expect(deleteFile).toHaveBeenCalledTimes(1001);
});

test("Polar ignores older changes to the same subscription and accepts a replacement", async () => {
  const t = convexTest(schema, modules);
  const { teamId } = await t.run((ctx) => seedTeam(ctx, "team"));
  const sync = (
    polarSubscriptionId: string,
    status: string,
    polarSubscriptionModifiedAt?: number,
  ) =>
    t.mutation(internal.billing.syncTeamSubscriptionFromPolar, {
      teamId,
      polarSubscriptionId,
      status,
      polarSubscriptionModifiedAt,
    });
  await sync("old", "active", 100);
  await sync("old", "canceled", 200);
  await sync("old", "active", 150);
  expect(await t.run((ctx) => ctx.db.get(teamId))).toMatchObject({
    billingStatus: "canceled",
    polarSubscriptionModifiedAt: 200,
  });
  await sync("new", "active", 50);
  await sync("new", "active");
  expect(await t.run((ctx) => ctx.db.get(teamId))).toMatchObject({
    billingStatus: "active",
    polarSubscriptionId: "new",
    polarSubscriptionModifiedAt: 50,
  });
});

test("starting an asset upload only inserts asset and scheduler rows and patches storage", async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: "owner" });
  const { teamId } = await user.mutation(api.teams.create, { name: "Uploads" });
  const projectId = await user.mutation(api.projects.create, { teamId, name: "Project" });
  const before = await t.run((ctx) => ctx.db.get(teamId));
  const runtime = Reflect.get(globalThis, "Convex");
  const writes: Array<{ op: string; table?: string; id?: string }> = [];
  const syscall = Object.getOwnPropertyDescriptor(runtime, "asyncSyscall");
  if (!syscall) throw new Error("Convex syscall unavailable");
  Object.defineProperty(runtime, "asyncSyscall", {
    configurable: true,
    value: async (op: string, input: string) => {
      if (["1.0/insert", "1.0/shallowMerge", "1.0/replace", "1.0/remove"].includes(op)) {
        const { table, id } = JSON.parse(input);
        writes.push({ op, table, id });
      }
      return (syscall.get?.call(runtime) ?? syscall.value)(op, input);
    },
  });
  try {
    await user.mutation(internal.projectAssets.create, {
      projectId,
      filename: "frame.png",
      size: 23,
    });
  } finally {
    Object.defineProperty(runtime, "asyncSyscall", syscall);
  }
  await t.run(async (ctx) => {
    expect(await ctx.db.get(teamId)).toEqual(before);
    const storage = await findTeamStorage(ctx, teamId);
    expect(storage?.usedBytes).toBe(23);
    expect(writes).toEqual([
      { op: "1.0/insert", table: "projectAssets" },
      { op: "1.0/shallowMerge", id: storage?._id },
    ]);
  });
});

test("folder stats track children, version rollback, video moves and folder deletion", async () => {
  const t = convexTest(schema, modules);
  await t.run(async (plain) => {
    const ctx = triggers.wrapDB(plain);
    const { teamId, projectId } = await seedTeam(ctx, "stats");
    const child = await ctx.db.insert("projects", { teamId, name: "Child", parentId: projectId });
    expect(await findFolderStats(ctx, projectId)).toMatchObject({ subfolderCount: 1 });
    await ctx.db.patch(child, { parentId: undefined });
    expect(await findFolderStats(ctx, projectId)).toMatchObject({ subfolderCount: 0 });

    const original = await ctx.db.insert("videos", videoFields(projectId, "original"));
    const replacement = await ctx.db.insert("videos", videoFields(projectId, "replacement"));
    await ctx.db.patch(original, { supersededByVideoId: replacement });
    expect(await findFolderStats(ctx, projectId)).toMatchObject({
      videoCount: 1,
      lastUploadedAt: (await ctx.db.get(replacement))?._creationTime,
    });
    await ctx.db.delete(replacement);
    await ctx.db.patch(original, { supersededByVideoId: undefined });
    const rolledBack = await findFolderStats(ctx, projectId);
    expect(rolledBack).toMatchObject({
      videoCount: 1,
      lastUploadedAt: (await ctx.db.get(original))?._creationTime,
    });
    await ctx.db.patch(original, { status: "uploading" });
    expect(await findFolderStats(ctx, projectId)).toEqual(rolledBack);
    await ctx.db.patch(original, { projectId: child });
    expect(await findFolderStats(ctx, projectId)).toMatchObject({ videoCount: 0 });
    expect((await findFolderStats(ctx, projectId))?.lastUploadedAt).toBeUndefined();
    expect(await findFolderStats(ctx, child)).toMatchObject({ videoCount: 1 });
    await ctx.db.patch(child, { parentId: projectId });
    await ctx.db.delete(original);
    await ctx.db.delete(child);
    expect(await findFolderStats(ctx, child)).toBeNull();
    expect(await findFolderStats(ctx, projectId)).toMatchObject({ subfolderCount: 0 });
  });
});

test("inboxSince traverses uneven bursts and advances through pages of the caller's notes", async () => {
  const t = convexTest(schema, modules);
  const expected = await t.run(async (ctx) => {
    const a = await seedTeam(ctx, "a");
    const b = await seedTeam(ctx, "b");
    const av = await ctx.db.insert("videos", videoFields(a.projectId, "a"));
    const bv = await ctx.db.insert("videos", videoFields(b.projectId, "b"));
    const others: Id<"comments">[] = [];
    for (let i = 0; i < 350; i++) {
      await ctx.db.insert("comments", {
        ...noteFields(av),
        teamId: a.teamId,
        userClerkId: "owner",
      });
    }
    for (let i = 0; i < 130; i++) {
      others.push(await ctx.db.insert("comments", { ...noteFields(av), teamId: a.teamId }));
      if (i % 8 === 0) {
        others.push(await ctx.db.insert("comments", { ...noteFields(bv), teamId: b.teamId }));
      }
    }
    return others;
  });
  const user = t.withIdentity({ subject: "owner" });
  let since = 0;
  const received: Id<"comments">[] = [];
  for (let attempt = 0; attempt < 10; attempt++) {
    const page = await user.query(api.comments.inboxSince, { since, limit: 100 });
    if (attempt === 0) expect(page.items).toEqual([]);
    expect(page.next).toBeGreaterThan(since);
    expect(page.items.length).toBeLessThanOrEqual(100);
    received.push(...page.items.map((item) => item.commentId));
    since = page.next;
    if (!page.hasMore) {
      expect(received).toEqual(expected);
      await expect(user.query(api.comments.inboxSince, { since })).resolves.toEqual({
        items: [],
        next: since,
        hasMore: false,
      });
      return;
    }
  }
  throw new Error("Inbox failed to finish paging");
});

test("team slugs fold accents, fall back for non-Latin names and fit after suffixing", async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: "owner" });
  await expect(user.mutation(api.teams.create, { name: "東京" })).resolves.toMatchObject({
    slug: "team",
  });
  await expect(user.mutation(api.teams.create, { name: "Québec" })).resolves.toMatchObject({
    slug: "quebec",
  });
  const createForUser = (name: string) =>
    t.mutation(internal.teams.createForUser, {
      name,
      userClerkId: "operator-created",
      userEmail: "o@example.test",
      userName: "Owner",
    });
  await expect(createForUser("東京")).resolves.toMatchObject({ slug: "team-1" });
  const long = "a".repeat(50);
  await createForUser(long);
  await expect(createForUser(long)).resolves.toMatchObject({ slug: "a".repeat(48) + "-1" });
});

test("moving asset folder subtrees enforces the depth limit for descendants", async () => {
  const t = convexTest(schema, modules);
  const { folderId, tooDeep, fits } = await t.run(async (ctx) => {
    const { projectId } = await seedTeam(ctx, "assets");
    const addFolder = (name: string, parentId?: Id<"projectAssetFolders">) =>
      ctx.db.insert("projectAssetFolders", { name, projectId, parentId, createdBy: "owner" });
    const folderId = await addFolder("Source");
    await addFolder("Child", folderId);
    let fits = await addFolder("Destination");
    for (let i = 1; i < 30; i++) fits = await addFolder("Nested", fits);
    const tooDeep = await addFolder("Too deep", fits);
    return { folderId, tooDeep, fits };
  });
  const owner = t.withIdentity({ subject: "owner" });
  await expect(
    owner.mutation(api.projectAssets.moveFolder, {
      folderId,
      parentId: tooDeep,
    }),
  ).rejects.toThrow("Folders can be nested at most 32 levels deep");
  await owner.mutation(api.projectAssets.moveFolder, { folderId, parentId: fits });
  expect(await t.run((ctx) => ctx.db.get(folderId))).toMatchObject({ parentId: fits });
});
