"use node";

// Removing files from the bucket. Backblaze keeps earlier versions of a file
// after a plain delete, so every delete here removes all versions and delete
// markers. A daily sweep removes whatever a failed delete left behind.
import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  ListObjectVersionsCommand,
} from "@aws-sdk/client-s3";
import { internal } from "./_generated/api";
import { previewOwnerKey } from "./assetTypes";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { BUCKET_NAME, getS3Client } from "./s3";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 6;

type Entry = { Key: string; VersionId?: string; LastModified?: Date };

async function listVersions(prefix: string): Promise<Entry[]> {
  const s3 = getS3Client();
  const entries: Entry[] = [];
  let keyMarker: string | undefined;
  let versionIdMarker: string | undefined;
  for (;;) {
    const page = await s3.send(
      new ListObjectVersionsCommand({
        Bucket: BUCKET_NAME,
        Prefix: prefix,
        KeyMarker: keyMarker,
        VersionIdMarker: versionIdMarker,
        MaxKeys: 1000,
      }),
    );
    for (const entry of [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])]) {
      if (entry.Key?.startsWith(prefix)) {
        entries.push({
          Key: entry.Key,
          VersionId: entry.VersionId,
          LastModified: entry.LastModified,
        });
      }
    }
    if (!page.IsTruncated) return entries;
    keyMarker = page.NextKeyMarker;
    versionIdMarker = page.NextVersionIdMarker;
  }
}

async function deleteEntries(entries: Entry[]) {
  const s3 = getS3Client();
  for (let i = 0; i < entries.length; i += 1000) {
    const batch = entries.slice(i, i + 1000).map(({ Key, VersionId }) => ({ Key, VersionId }));
    await s3.send(
      new DeleteObjectsCommand({ Bucket: BUCKET_NAME, Delete: { Objects: batch, Quiet: true } }),
    );
  }
  return entries.length;
}

/** Deletes every version of every object under `prefix`. */
export async function deleteAllVersionsUnder(prefix: string) {
  return deleteEntries(await listVersions(prefix));
}

/** Deletes every version of exactly `key`. */
export async function deleteAllVersionsOf(key: string) {
  return deleteEntries((await listVersions(key)).filter((entry) => entry.Key === key));
}

/** Retries a failed cleanup with backoff; the daily sweep catches anything left. */
export async function retryLater(
  ctx: ActionCtx,
  attempt: number,
  schedule: (delayMs: number, nextAttempt: number) => Promise<unknown>,
  error: unknown,
  what: string,
) {
  if (attempt >= MAX_ATTEMPTS) {
    console.error(`Giving up on ${what}; the daily sweep will remove it`, error);
    return;
  }
  console.warn(`Couldn't ${what}; retrying`, { attempt, error: String(error) });
  await schedule(60_000 * 2 ** attempt, attempt + 1);
}

/** The first path segment under each "folder" of `root` (e.g. video ids under videos/). */
async function listFolders(root: string) {
  const s3 = getS3Client();
  const folders: string[] = [];
  let token: string | undefined;
  for (;;) {
    const page = await s3.send(
      new ListObjectsV2Command({
        Bucket: BUCKET_NAME,
        Prefix: root,
        Delimiter: "/",
        ContinuationToken: token,
      }),
    );
    for (const common of page.CommonPrefixes ?? []) {
      const name = common.Prefix?.slice(root.length).replace(/\/$/, "");
      if (name) folders.push(name);
    }
    if (!page.IsTruncated) return folders;
    token = page.NextContinuationToken;
  }
}

const olderThanADay = (entries: Entry[], now: number) =>
  entries.every((entry) => (entry.LastModified?.getTime() ?? 0) < now - DAY_MS);

export const sweepOrphanedFiles = internalAction({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    let removed = 0;

    // Video uploads and processed output, one folder per video id.
    for (const root of ["videos/", "review-output/"]) {
      const ids = await listFolders(root);
      const live = new Set(await ctx.runQuery(internal.videos.existingVideoIds, { ids }));
      for (const id of ids.filter((id) => !live.has(id))) {
        const entries = await listVersions(`${root}${id}/`);
        if (olderThanADay(entries, now)) removed += await deleteEntries(entries);
      }
    }

    // Project assets: whole folders of deleted projects, and files no asset uses.
    const projectIds = await listFolders("project-assets/");
    const liveProjects = new Set(
      await ctx.runQuery(internal.projects.existingProjectIds, { ids: projectIds }),
    );
    for (const projectId of projectIds) {
      const entries = await listVersions(`project-assets/${projectId}/`);
      const used = liveProjects.has(projectId)
        ? new Set(
            await ctx.runQuery(internal.projectAssets.storageKeysForProject, {
              projectId: projectId as Id<"projects">,
            }),
          )
        : new Set<string>();
      const byKey = new Map<string, Entry[]>();
      for (const entry of entries) byKey.set(entry.Key, [...(byKey.get(entry.Key) ?? []), entry]);
      for (const [key, versions] of byKey) {
        // A preview copy (`<key>.preview/...`) belongs to its original's file.
        const owner = previewOwnerKey(key);
        const inUse = used.has(key) || (owner !== null && used.has(owner));
        if (!inUse && olderThanADay(versions, now)) removed += await deleteEntries(versions);
      }
    }

    if (removed) console.log("Removed orphaned bucket files", { removed });
    return removed;
  },
});
