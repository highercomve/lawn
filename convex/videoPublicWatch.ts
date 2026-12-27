// What a public /watch/<publicId> link shows.
import type { Doc } from "./_generated/dataModel";
import { videoTeamExists } from "./shareAccess";
import { readStackVersions, type StackReadCtx } from "./videoStacks";

type PublicWatchResolution =
  | { state: "ready"; video: Doc<"videos">; allowVersionBrowsing: boolean }
  | { state: "processing"; title: string }
  | { state: "unavailable" };

// Version browsing is on unless explicitly disabled, so existing public videos
// keep working without a backfill.
export function publicVersionBrowsingEnabled(video: Doc<"videos">) {
  return video.allowPublicVersionBrowsing !== false;
}

export function isPublicReadyVersion(video: Doc<"videos">) {
  return video.visibility === "public" && video.status === "ready";
}

function latestPublicReadyVersion(stackVersions: Doc<"videos">[]) {
  for (let index = stackVersions.length - 1; index >= 0; index--) {
    if (isPublicReadyVersion(stackVersions[index])) {
      return stackVersions[index];
    }
  }
  return undefined;
}

/**
 * Resolves what a public `/watch/<publicId>` link should show.
 *
 * Each version in a stack is its own `videos` row with its own `publicId`, so the
 * shared link can point at a version that is not the one that should currently
 * play publicly — e.g. a freshly uploaded version that is still processing, or an
 * older superseded cut. Marking the linked version private still disables the URL.
 *
 * When version browsing is enabled (the default), the link resolves to its own
 * version when that version is ready, so viewers can switch between versions by
 * URL. When browsing is disabled, every link collapses to the latest ready
 * version and the switcher is hidden. Either way, if the chosen version isn't
 * ready we fall back to the latest ready version, and if nothing is ready yet but
 * a public version is still uploading/transcoding we report `processing` so the
 * viewer sees "ready soon" instead of "video unavailable".
 */
export async function resolvePublicWatch(
  ctx: StackReadCtx,
  publicId: string,
): Promise<PublicWatchResolution> {
  const matched = await ctx.db
    .query("videos")
    .withIndex("by_public_id", (q) => q.eq("publicId", publicId))
    .unique();

  if (!matched || matched.visibility !== "public" || !(await videoTeamExists(ctx, matched))) {
    return { state: "unavailable" };
  }

  const allowVersionBrowsing = publicVersionBrowsingEnabled(matched);
  const stackVersions = await readStackVersions(ctx, matched);

  const served =
    allowVersionBrowsing && isPublicReadyVersion(matched)
      ? matched
      : latestPublicReadyVersion(stackVersions);

  if (served) {
    return { state: "ready", video: served, allowVersionBrowsing };
  }

  // Nothing is playable yet — if a public version is still in flight, tell the
  // viewer it's on the way rather than treating it as missing.
  const hasInflightVersion = stackVersions.some(
    (candidate) =>
      candidate.visibility === "public" &&
      (candidate.status === "uploading" || candidate.status === "processing"),
  );
  if (hasInflightVersion) {
    return { state: "processing", title: matched.title };
  }

  return { state: "unavailable" };
}

/**
 * Resolves the ready video to serve for a public `/watch/<publicId>` link, or
 * null if nothing is currently playable. Used by the comment and download paths,
 * which only ever operate on a ready cut.
 */
export async function resolvePublicVideo(
  ctx: StackReadCtx,
  publicId: string,
): Promise<Doc<"videos"> | null> {
  const resolution = await resolvePublicWatch(ctx, publicId);
  return resolution.state === "ready" ? resolution.video : null;
}
