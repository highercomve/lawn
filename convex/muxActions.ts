"use node";

import { v } from "convex/values";
import { internalAction, ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import { retryLater } from "./bucketCleanup";
import {
  buildMuxThumbnailUrl,
  deleteMuxAsset,
  getMuxAsset,
  verifyMuxWebhookSignature,
} from "./mux";
import { parseMuxPassthrough } from "./videoPipeline/mux";

type MuxData = {
  id?: string;
  upload_id?: string;
  asset_id?: string;
  passthrough?: string;
  duration?: number;
  errors?: Array<{ message?: string }>;
  error?: { message?: string };
  playback_ids?: Array<{ id?: string; policy?: string }>;
};

function summarizePlaybackIds(playbackIds: MuxData["playback_ids"]) {
  if (!playbackIds || playbackIds.length === 0) return [];
  return playbackIds.slice(0, 5).map((item) => ({
    id: asString(item?.id),
    policy: asString(item?.policy),
  }));
}

function summarizeMuxData(data: MuxData) {
  return {
    id: asString(data.id),
    assetId: asString(data.asset_id),
    uploadId: asString(data.upload_id),
    passthrough: asString(data.passthrough),
    duration: typeof data.duration === "number" ? data.duration : undefined,
    playbackIds: summarizePlaybackIds(data.playback_ids),
    errorMessage: getErrorMessage(data),
  };
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function getErrorMessage(data: MuxData): string | undefined {
  const nested = data.errors?.find((item) => typeof item?.message === "string")?.message;
  if (nested) return nested;
  return asString(data.error?.message);
}

function getPreferredPlaybackId(playbackIds: MuxData["playback_ids"]): string | undefined {
  if (!playbackIds || playbackIds.length === 0) return undefined;

  const publicPlayback = playbackIds.find((item) => item.policy === "public" && item.id);
  if (publicPlayback?.id) return publicPlayback.id;

  const signedPlayback = playbackIds.find((item) => item.policy === "signed" && item.id);
  if (signedPlayback?.id) return signedPlayback.id;

  return playbackIds.find((item) => typeof item.id === "string")?.id;
}

async function resolveVideoIdFromMuxRefs(
  ctx: ActionCtx,
  data: MuxData,
): Promise<Id<"videos"> | null> {
  const assetId = asString(data.asset_id);
  if (assetId) {
    const fromAsset = (await ctx.runQuery(internal.videoProcessing.getVideoByMuxAssetId, {
      muxAssetId: assetId,
    })) as { videoId?: Id<"videos"> } | null;
    if (fromAsset?.videoId) {
      return fromAsset.videoId;
    }
  }

  const passthrough = asString(data.passthrough);
  if (!passthrough) return null;

  const { videoId } = parseMuxPassthrough(passthrough);
  const [existing] = await ctx.runQuery(internal.videoDeletion.existingVideoIds, {
    ids: [videoId],
  });
  return existing ? (videoId as Id<"videos">) : null;
}

/** Deletes an asset no video uses anymore. An action, because it calls Mux. */
export const deleteAsset = internalAction({
  args: { assetId: v.string(), attempt: v.optional(v.number()) },
  handler: async (ctx, { assetId, attempt = 0 }): Promise<void> => {
    try {
      await deleteMuxAsset(assetId);
    } catch (error) {
      await retryLater(
        ctx,
        attempt,
        (delay, next) =>
          ctx.scheduler.runAfter(delay, internal.muxActions.deleteAsset, {
            assetId,
            attempt: next,
          }),
        error,
        `delete the Mux asset ${assetId}`,
      );
    }
  },
});

export const processWebhook = internalAction({
  args: {
    rawBody: v.string(),
    signature: v.optional(v.string()),
  },
  returns: v.object({
    status: v.number(),
    message: v.string(),
  }),
  handler: async (ctx, args) => {
    try {
      verifyMuxWebhookSignature(args.rawBody, args.signature ?? null);
    } catch (error) {
      console.error("Mux webhook signature verification failed", {
        signaturePresent: Boolean(args.signature),
        rawBodyBytes: args.rawBody.length,
        error,
      });
      return { status: 401, message: "Invalid signature" };
    }

    let event: { type?: string; data?: MuxData };
    try {
      event = JSON.parse(args.rawBody) as { type?: string; data?: MuxData };
    } catch (error) {
      console.error("Mux webhook payload is not valid JSON", {
        rawBodyBytes: args.rawBody.length,
        error,
      });
      return { status: 400, message: "Invalid payload" };
    }

    const eventType = asString(event.type);
    const data = event.data ?? {};
    const eventSummary = summarizeMuxData(data);

    console.log("Mux webhook received", {
      eventType: eventType ?? "unknown",
      ...eventSummary,
    });

    try {
      switch (eventType) {
        case "video.asset.created": {
          const assetId = asString(data.id) ?? asString(data.asset_id);
          if (!assetId) {
            console.error("Mux asset.created missing asset id");
            break;
          }

          const videoId =
            (await resolveVideoIdFromMuxRefs(ctx, {
              ...data,
              asset_id: assetId,
            })) ?? null;

          // An asset that names no video and attempt of ours may belong to another
          // app on the same Mux account, so it is left alone.
          const passthrough = asString(data.passthrough);
          const attempt = passthrough && parseMuxPassthrough(passthrough).attempt;
          if (!videoId || !attempt) {
            console.error("Could not resolve video for Mux asset.created", {
              eventType,
              ...eventSummary,
            });
            break;
          }

          await ctx.runMutation(internal.videoProcessing.setMuxAssetReference, {
            videoId,
            muxAssetId: assetId,
            attempt,
          });
          console.log("Handled the asset of a Mux attempt", {
            eventType,
            videoId,
            assetId,
          });
          break;
        }

        case "video.asset.ready": {
          const assetId = asString(data.id) ?? asString(data.asset_id);
          if (!assetId) {
            console.error("Mux asset.ready missing asset id");
            break;
          }

          let resolvedPassthrough = asString(data.passthrough);
          let playbackId = getPreferredPlaybackId(data.playback_ids);
          let duration = typeof data.duration === "number" ? data.duration : undefined;

          if (!resolvedPassthrough || !playbackId || duration === undefined) {
            const asset = await getMuxAsset(assetId);
            const assetPlaybackIds = asset.playback_ids as MuxData["playback_ids"];

            resolvedPassthrough = resolvedPassthrough ?? asString(asset.passthrough);
            playbackId = playbackId ?? getPreferredPlaybackId(assetPlaybackIds);
            duration =
              duration ?? (typeof asset.duration === "number" ? asset.duration : undefined);
          }

          if (!playbackId) {
            console.error("Mux asset.ready missing playback id", {
              eventType,
              assetId,
              dataPlaybackIds: summarizePlaybackIds(data.playback_ids),
            });
            break;
          }

          const videoId =
            (await resolveVideoIdFromMuxRefs(ctx, {
              ...data,
              asset_id: assetId,
              passthrough: resolvedPassthrough,
            })) ?? null;

          if (!videoId) {
            console.error("Could not resolve video for Mux asset.ready", {
              eventType,
              assetId,
              uploadId: asString(data.upload_id),
              passthrough: resolvedPassthrough,
            });
            break;
          }

          await ctx.runMutation(internal.videoProcessing.markAsReady, {
            videoId,
            muxAssetId: assetId,
            muxPlaybackId: playbackId,
            duration,
            thumbnailUrl: buildMuxThumbnailUrl(playbackId),
          });
          console.log("Marked video ready from Mux webhook", {
            eventType,
            videoId,
            assetId,
            playbackId,
          });

          break;
        }

        case "video.asset.errored": {
          const assetId = asString(data.id) ?? asString(data.asset_id);
          if (!assetId) {
            console.error("Mux asset.errored missing asset id");
            break;
          }

          const videoId = await resolveVideoIdFromMuxRefs(ctx, {
            ...data,
            asset_id: assetId,
          });

          if (!videoId) {
            console.error("Could not resolve video for Mux asset.errored", {
              eventType,
              ...eventSummary,
              assetId,
            });
            break;
          }

          const errorMessage = getErrorMessage(data) ?? "Mux failed to process this asset.";
          console.error("Marking video failed from Mux asset.errored", {
            eventType,
            videoId,
            assetId,
            errorMessage,
          });
          await ctx.runMutation(internal.videoProcessing.markMuxAssetAsFailed, {
            videoId,
            muxAssetId: assetId,
            uploadError: errorMessage,
          });
          break;
        }

        case "video.asset.non_standard_input_detected": {
          const assetId = asString(data.id) ?? asString(data.asset_id);
          console.warn("Mux reported non-standard input", {
            eventType,
            ...eventSummary,
            assetId,
          });
          break;
        }

        default:
          console.log("Ignoring unsupported Mux webhook event", {
            eventType: eventType ?? "unknown",
            ...eventSummary,
          });
      }
    } catch (error) {
      console.error("Mux webhook handler failed", {
        eventType: eventType ?? "unknown",
        ...eventSummary,
        error,
      });
      return { status: 500, message: "Webhook processing failed" };
    }

    return { status: 200, message: "OK" };
  },
});
