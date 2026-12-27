const BUCKET_PLAYBACK_PREFIX = "bucket:";

/** Identifies a video's review stream: files in our bucket win over a Mux asset. */
export function getReviewPlaybackId(
  video: { bucketPlayback?: { prefix: string }; muxPlaybackId?: string } | null | undefined,
) {
  if (video?.bucketPlayback) return BUCKET_PLAYBACK_PREFIX + video.bucketPlayback.prefix;
  return video?.muxPlaybackId ?? null;
}

export function isBucketPlaybackId(playbackId: string) {
  return playbackId.startsWith(BUCKET_PLAYBACK_PREFIX);
}

export function buildMuxPlaybackHlsUrl(playbackId: string) {
  const url = new URL(`https://stream.mux.com/${playbackId}.m3u8`);
  url.searchParams.set("max_resolution", "720p");
  return url.toString();
}

export function buildMuxPlaybackPosterUrl(playbackId: string) {
  return `https://image.mux.com/${playbackId}/thumbnail.jpg?time=0`;
}

const prefetchedPlaybackIds = new Set<string>();
let hlsRuntimePromise: Promise<typeof import("hls.js")> | null = null;

export function prefetchMuxPlaybackManifest(playbackId: string) {
  if (typeof window === "undefined") return;
  if (prefetchedPlaybackIds.has(playbackId)) return;
  prefetchedPlaybackIds.add(playbackId);

  const url = buildMuxPlaybackHlsUrl(playbackId);
  fetch(url, {
    method: "GET",
    mode: "cors",
    credentials: "omit",
    cache: "force-cache",
  }).catch(() => {
    prefetchedPlaybackIds.delete(playbackId);
    // Best effort only; route transitions should not depend on this.
  });
}

export function loadHlsRuntime() {
  if (typeof window === "undefined") return null;
  if (hlsRuntimePromise) return hlsRuntimePromise;

  hlsRuntimePromise = import("hls.js").catch((error) => {
    hlsRuntimePromise = null;
    throw error;
  });
  return hlsRuntimePromise;
}

export function prefetchHlsRuntime() {
  loadHlsRuntime()?.catch(() => {
    // Best effort only; if this fails, the player will lazy-load on demand.
  });
}
