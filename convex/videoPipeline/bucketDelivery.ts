"use node";

import { createHmac, timingSafeEqual } from "node:crypto";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { BUCKET_NAME, getS3Client } from "../s3";
import { requiredSetting, type BucketPlayback } from "./external";

const lifetime = 6 * 60 * 60;
const route = "/review-media/";

function signature(value: string) {
  return createHmac("sha256", requiredSetting("REVIEW_MEDIA_SIGNING_KEY")).update(value).digest();
}

// Thumbnails are stored on the video, so their links can't expire like playback
// sessions do. A poster link is signed for one image key only, under its own
// "poster." domain, so it can never be used to fetch the playlist or segments.
const posterRoute = "/review-media/poster/";
const posterPattern = /^\/review-media\/poster\/([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/;
const posterSignature = (payload: string) => signature("poster." + payload);

export function bucketPosterUrl(posterKey: string) {
  const siteUrl = requiredSetting("CONVEX_SITE_URL").replace(/\/$/, "");
  const payload = Buffer.from(posterKey, "utf8").toString("base64url");
  return `${siteUrl}${posterRoute}${payload}.${posterSignature(payload).toString("base64url")}`;
}

function authorizedPoster(path: string) {
  const match = posterPattern.exec(path);
  if (!match) return null;
  const [, payload, mac] = match;
  const provided = Buffer.from(mac, "base64url");
  if (provided.length !== 32 || !timingSafeEqual(provided, posterSignature(payload))) return null;
  const key = Buffer.from(payload, "base64url").toString("utf8");
  return key.startsWith("review-output/") && key.endsWith(".jpg") ? key : null;
}

function encodePath(key: string) {
  return key.split("/").map(encodeURIComponent).join("/");
}

export function bucketPlaybackSession(output: BucketPlayback) {
  const siteUrl = requiredSetting("CONVEX_SITE_URL").replace(/\/$/, "");
  const payload = Buffer.from(
    JSON.stringify({ prefix: output.prefix, exp: Math.floor(Date.now() / 1000) + lifetime }),
  ).toString("base64url");
  const token = `${payload}.${signature(payload).toString("base64url")}`;
  const urlForKey = (key: string) => {
    if (!key.startsWith(output.prefix))
      throw new Error("Playback key is outside its output folder.");
    return `${siteUrl}${route}${token}/${encodePath(key.slice(output.prefix.length))}`;
  };
  return { url: urlForKey(output.playlistKey), posterUrl: urlForKey(output.posterKey) };
}

function authorizedMedia(path: string) {
  const match = /^\/review-media\/([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})\/(.+)$/.exec(path);
  if (!match) return null;
  const [, payload, mac, filename] = match;
  const provided = Buffer.from(mac, "base64url");
  if (provided.length !== 32 || !timingSafeEqual(provided, signature(payload))) return null;
  const { prefix, exp } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  if (exp <= Date.now() / 1000 || typeof prefix !== "string") return null;
  let segments: string[];
  try {
    segments = filename.split("/").map(decodeURIComponent);
  } catch {
    return null;
  }
  if (
    segments.some(
      // eslint-disable-next-line no-control-regex
      (part) => !part || part === "." || part === ".." || /[\\/\u0000-\u001f]/u.test(part),
    )
  )
    return null;
  return { key: prefix + segments.join("/"), prefix, token: `${payload}.${mac}`, exp };
}

export async function loadBucketMedia(path: string) {
  if (path.startsWith(posterRoute)) {
    const posterKey = authorizedPoster(path);
    if (!posterKey) return { status: 403 };
    const command = new GetObjectCommand({ Bucket: BUCKET_NAME, Key: posterKey });
    return {
      status: 307,
      location: await getSignedUrl(getS3Client(), command, { expiresIn: 3600 }),
    };
  }
  const media = authorizedMedia(path);
  if (!media) return { status: 403 };
  const { key, prefix, token, exp } = media;
  const s3 = getS3Client();
  const command = new GetObjectCommand({ Bucket: BUCKET_NAME, Key: key });
  if (!key.endsWith(".m3u8")) {
    return { status: 307, location: await getSignedUrl(s3, command, { expiresIn: 300 }) };
  }
  const object = await s3.send(command);
  const body = await object.Body?.transformToString();
  if (!body?.startsWith("#EXTM3U")) return { status: 404 };
  const base = "https://storage.invalid/" + encodePath(key);
  const expiresIn = Math.min(3600, Math.ceil(exp - Date.now() / 1000));
  if (expiresIn <= 0) return { status: 403 };
  const rewrite = async (uri: string) => {
    const resolved = new URL(uri, base);
    const path = decodeURIComponent(resolved.pathname.slice(1));
    if (!path.startsWith(prefix))
      throw new Error("Playlist references media outside its output folder.");
    if (path.endsWith(".m3u8")) {
      const siteUrl = requiredSetting("CONVEX_SITE_URL").replace(/\/$/, "");
      return `${siteUrl}${route}${token}/${encodePath(path.slice(prefix.length))}`;
    }
    return getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET_NAME, Key: path }), {
      expiresIn,
    });
  };
  const lines = await Promise.all(
    body.split(/\r?\n/).map(async (line) => {
      if (!line.trim()) return line;
      if (!line.startsWith("#")) return rewrite(line.trim());
      const attribute = /\bURI="([^"]+)"/.exec(line);
      if (!attribute) return line;
      const url = await rewrite(attribute[1]);
      return line.replace(attribute[0], `URI="${url}"`);
    }),
  );
  return { status: 200, body: lines.join("\n") };
}
