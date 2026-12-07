// What a project asset is, from its filename: how to preview it, the content
// type to serve it with, and whether a preview copy can be made when the
// viewer can't play the original. Shared by Convex, the website and (through
// the same rules) the desktop app.

export type AssetKind = "video" | "audio" | "image" | "pdf" | "text" | "other";

const types: Record<string, { kind: AssetKind; contentType: string }> = {
  // Video
  mp4: { kind: "video", contentType: "video/mp4" },
  m4v: { kind: "video", contentType: "video/x-m4v" },
  mov: { kind: "video", contentType: "video/quicktime" },
  webm: { kind: "video", contentType: "video/webm" },
  mkv: { kind: "video", contentType: "video/x-matroska" },
  avi: { kind: "video", contentType: "video/x-msvideo" },
  mxf: { kind: "video", contentType: "application/mxf" },
  mts: { kind: "video", contentType: "video/mp2t" },
  m2ts: { kind: "video", contentType: "video/mp2t" },
  ts: { kind: "video", contentType: "video/mp2t" },
  mpg: { kind: "video", contentType: "video/mpeg" },
  mpeg: { kind: "video", contentType: "video/mpeg" },
  wmv: { kind: "video", contentType: "video/x-ms-wmv" },
  flv: { kind: "video", contentType: "video/x-flv" },
  "3gp": { kind: "video", contentType: "video/3gpp" },
  // Audio
  mp3: { kind: "audio", contentType: "audio/mpeg" },
  m4a: { kind: "audio", contentType: "audio/mp4" },
  aac: { kind: "audio", contentType: "audio/aac" },
  wav: { kind: "audio", contentType: "audio/wav" },
  ogg: { kind: "audio", contentType: "audio/ogg" },
  oga: { kind: "audio", contentType: "audio/ogg" },
  opus: { kind: "audio", contentType: "audio/ogg" },
  flac: { kind: "audio", contentType: "audio/flac" },
  aif: { kind: "audio", contentType: "audio/aiff" },
  aiff: { kind: "audio", contentType: "audio/aiff" },
  // Images
  jpg: { kind: "image", contentType: "image/jpeg" },
  jpeg: { kind: "image", contentType: "image/jpeg" },
  png: { kind: "image", contentType: "image/png" },
  gif: { kind: "image", contentType: "image/gif" },
  webp: { kind: "image", contentType: "image/webp" },
  avif: { kind: "image", contentType: "image/avif" },
  svg: { kind: "image", contentType: "image/svg+xml" },
  heic: { kind: "image", contentType: "image/heic" },
  heif: { kind: "image", contentType: "image/heif" },
  tif: { kind: "image", contentType: "image/tiff" },
  tiff: { kind: "image", contentType: "image/tiff" },
  // Documents
  pdf: { kind: "pdf", contentType: "application/pdf" },
  txt: { kind: "text", contentType: "text/plain; charset=utf-8" },
  md: { kind: "text", contentType: "text/plain; charset=utf-8" },
  srt: { kind: "text", contentType: "text/plain; charset=utf-8" },
  vtt: { kind: "text", contentType: "text/plain; charset=utf-8" },
  csv: { kind: "text", contentType: "text/plain; charset=utf-8" },
  json: { kind: "text", contentType: "text/plain; charset=utf-8" },
  xml: { kind: "text", contentType: "text/plain; charset=utf-8" },
  edl: { kind: "text", contentType: "text/plain; charset=utf-8" },
};

export function assetExtension(filename: string) {
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(dot + 1).toLowerCase() : "";
}

export function assetType(filename: string): { kind: AssetKind; contentType: string } {
  return (
    types[assetExtension(filename)] ?? { kind: "other", contentType: "application/octet-stream" }
  );
}

/** A preview copy (HLS) can be made for videos the viewer can't play as-is. */
export function canMakePreview(filename: string) {
  return assetType(filename).kind === "video";
}

/**
 * Preview copies live next to their original, under `<key>.preview/`, so
 * deleting the original's object can delete them too and the orphan sweep
 * can tell they belong to a live asset.
 */
export const PREVIEW_SUFFIX = ".preview/";

export function previewPrefix(key: string) {
  return key + PREVIEW_SUFFIX;
}

/** The original's key for a key under its preview folder, else null. */
export function previewOwnerKey(key: string) {
  const at = key.indexOf(PREVIEW_SUFFIX);
  return at > 0 ? key.slice(0, at) : null;
}
