"use node";

import { HeadObjectCommand } from "@aws-sdk/client-s3";
import { BUCKET_NAME, getS3Client } from "../s3";

export type ExternalProvider = "coconut" | "chunkify";
export type BucketPlayback = { playlistKey: string; posterKey: string; prefix: string };

export function requiredSetting(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}.`);
  return value;
}

export class ProviderRequestError extends Error {
  constructor(readonly status: number) {
    super(`Transcoding API returned HTTP ${status}.`);
  }
}

async function request<T>(base: string, path: string, authorization: string, body?: object) {
  const response = await fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: authorization, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
    redirect: "error",
  });
  if (!response.ok) throw new ProviderRequestError(response.status);
  return (await response.json()) as T;
}

function coconut<T>(path: string, body?: object) {
  const token = Buffer.from(requiredSetting("COCONUT_API_KEY") + ":").toString("base64");
  return request<T>("https://api.coconut.co/v2", path, "Basic " + token, body);
}

async function chunkify<T>(path: string, body?: object) {
  const { data } = await request<{ data: T }>(
    "https://api.chunkify.dev/v1",
    path,
    "Bearer " + requiredSetting("CHUNKIFY_PROJECT_ACCESS_TOKEN"),
    body,
  );
  return data;
}

export type JobStatus =
  | { status: "preparing" | "failed" }
  | { status: "ready"; output: BucketPlayback; duration?: number };

interface ExternalProcessor {
  submit(sourceUrl: string, prefix: string): Promise<string>;
  check(jobId: string, prefix: string): Promise<JobStatus>;
}

export const externalProcessors: Record<ExternalProvider, ExternalProcessor> = {
  coconut: {
    async submit(sourceUrl: string, prefix: string) {
      const result = await coconut<{ id: string }>("/jobs", {
        input: { url: sourceUrl },
        storage: {
          service: "backblaze",
          bucket_id: requiredSetting("COCONUT_B2_BUCKET_ID"),
          credentials: {
            app_key_id: requiredSetting("COCONUT_B2_KEY_ID"),
            app_key: requiredSetting("COCONUT_B2_APPLICATION_KEY"),
          },
        },
        notification: { type: "http", url: requiredSetting("CONVEX_SITE_URL") + "/coconut/events" },
        outputs: {
          httpstream: {
            hls: { path: `/${prefix}hls`, version: 3 },
            variants: ["mp4:360p", "mp4:720p"],
          },
          "jpg:640x": { path: `/${prefix}poster.jpg` },
        },
      });
      return result.id;
    },
    async check(jobId: string, prefix: string): Promise<JobStatus> {
      const job = await coconut<{
        status: string;
        input?: { metadata?: { format?: { duration?: string } } };
      }>("/jobs/" + encodeURIComponent(jobId));
      if (job.status === "job.failed") return { status: "failed" };
      if (job.status !== "job.completed") return { status: "preparing" };
      return {
        status: "ready",
        output: {
          prefix,
          playlistKey: prefix + "hls/master.m3u8",
          posterKey: prefix + "poster.jpg",
        },
        duration: parseDuration(job.input?.metadata?.format?.duration),
      };
    },
  },
  chunkify: {
    async submit(sourceUrl: string, prefix: string) {
      const storageId = requiredSetting("CHUNKIFY_STORAGE_ID");
      const { id: sourceId } = await chunkify<{ id: string }>("/sources", { url: sourceUrl });
      const { id } = await chunkify<{ id: string }>("/assets", {
        source_id: sourceId,
        storage: { id: storageId },
        path_template: prefix.slice(0, -1),
        max_resolution: "1080p",
        preview_enabled: false,
        workflow_id: null,
      });
      return id;
    },
    async check(jobId: string, prefix: string): Promise<JobStatus> {
      const asset = await chunkify<{
        status: string;
        playback_path?: string;
        poster?: { path: string };
        source_metadata?: { duration?: number };
      }>("/assets/" + encodeURIComponent(jobId));
      if (asset.status === "failed" || asset.status === "expired") return { status: "failed" };
      if (asset.status !== "ready") return { status: "preparing" };
      // playback_path (manifest.m3u8) lists renditions on Chunkify's own
      // streaming CDN. playback.m3u8 next to it is a self-contained playlist
      // with relative segments in our bucket, which bucket delivery can sign.
      const playlistKey = asset.playback_path
        ?.replace(/^\//, "")
        .replace(/[^/]+\.m3u8$/, "playback.m3u8");
      const posterKey = asset.poster?.path.replace(/^\//, "");
      if (!playlistKey?.startsWith(prefix) || !posterKey?.startsWith(prefix))
        return { status: "failed" };
      return {
        status: "ready",
        output: { prefix, playlistKey, posterKey },
        duration: parseDuration(asset.source_metadata?.duration),
      };
    },
  },
};

export function outputPrefix(videoId: string, attempt: string) {
  return `review-output/${videoId}/${attempt}/`;
}

function parseDuration(raw: number | string | undefined) {
  const duration = Number(raw);
  return Number.isFinite(duration) && duration > 0 ? duration : undefined;
}

export async function verifyBucketPlayback(output: BucketPlayback) {
  await Promise.all(
    [output.playlistKey, output.posterKey].map((Key) =>
      getS3Client().send(new HeadObjectCommand({ Bucket: BUCKET_NAME, Key })),
    ),
  );
}
