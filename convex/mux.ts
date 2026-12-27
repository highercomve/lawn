"use node";

import Mux from "@mux/mux-node";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

let cachedMux: Mux | null = null;

export function getMuxClient(): Mux {
  if (cachedMux) return cachedMux;

  cachedMux = new Mux({
    tokenId: requireEnv("MUX_TOKEN_ID"),
    tokenSecret: requireEnv("MUX_TOKEN_SECRET"),
  });

  return cachedMux;
}

export async function createMuxAssetFromInputUrl(passthrough: string, inputUrl: string) {
  const mux = getMuxClient();
  return await mux.video.assets.create({
    inputs: [{ url: inputUrl }],
    playback_policies: ["public"],
    video_quality: "basic",
    // Mux currently supports 1080p as the lowest adaptive streaming max tier.
    max_resolution_tier: "1080p",
    mp4_support: "none",
    passthrough,
  });
}

export async function getMuxAsset(assetId: string) {
  const mux = getMuxClient();
  return await mux.video.assets.retrieve(assetId);
}

/** Deletes an asset and its playback. One that is already gone counts as deleted. */
export async function deleteMuxAsset(assetId: string) {
  try {
    await getMuxClient().video.assets.delete(assetId);
  } catch (error) {
    if (!(error instanceof Mux.NotFoundError)) throw error;
  }
}

export async function createPublicPlaybackId(assetId: string) {
  const mux = getMuxClient();
  return await mux.video.assets.createPlaybackId(assetId, {
    policy: "public",
  });
}

export function buildMuxPlaybackUrl(playbackId: string): string {
  const url = new URL(`https://stream.mux.com/${playbackId}.m3u8`);
  // Cap delivery cost at 720p while preserving lower adaptive renditions.
  url.searchParams.set("max_resolution", "720p");
  return url.toString();
}

export function buildMuxThumbnailUrl(playbackId: string): string {
  return `https://image.mux.com/${playbackId}/thumbnail.jpg?time=0`;
}

export function verifyMuxWebhookSignature(rawBody: string, signature: string | null) {
  if (!signature) {
    throw new Error("Missing mux-signature header");
  }

  const mux = getMuxClient();
  const webhookSecret = requireEnv("MUX_WEBHOOK_SECRET");

  mux.webhooks.verifySignature(
    rawBody,
    {
      "mux-signature": signature,
    },
    webhookSecret,
  );
}
