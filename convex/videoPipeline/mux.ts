"use node";

import {
  buildMuxThumbnailUrl,
  createMuxAssetFromInputUrl,
  createPublicPlaybackId,
  getMuxAsset,
} from "../mux";
import type { VideoProcessor } from "./contracts";

async function publicPlaybackReference(
  assetId: string,
  playbackIds: Array<{ id?: string; policy?: string }>,
) {
  const existing = playbackIds.find((entry) => entry.policy === "public" && entry.id);
  return existing?.id ?? (await createPublicPlaybackId(assetId)).id;
}

/** What `submit` stored on the asset, which Mux repeats in its webhook events. */
export function parseMuxPassthrough(passthrough: string): { videoId: string; attempt?: string } {
  const [videoId, attempt] = passthrough.split(":");
  return { videoId, attempt };
}

export const muxProcessor: VideoProcessor = {
  async submit(input) {
    const asset = await createMuxAssetFromInputUrl(
      `${input.videoId}:${input.attempt}`,
      input.sourceUrl,
    );
    return { id: asset.id };
  },

  async check(assetId: string) {
    const asset = await getMuxAsset(assetId);
    if (asset.status === "preparing") return { status: "preparing" };
    if (asset.status === "errored") {
      return {
        status: "errored",
        message:
          asset.errors?.messages?.find((message) => message.length > 0) ??
          "Mux failed to process this asset.",
      };
    }

    const reference = await publicPlaybackReference(assetId, asset.playback_ids ?? []);
    if (!reference) throw new Error("Mux asset is ready but has no public playback ID.");
    return {
      status: "ready",
      playbackReference: reference,
      duration: asset.duration,
      posterUrl: buildMuxThumbnailUrl(reference),
    };
  },
};
