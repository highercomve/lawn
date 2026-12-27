import type { Id } from "@convex/_generated/dataModel";
import { watchPath } from "@/lib/routes";

export type ShareableVideo = {
  _id: Id<"videos">;
  publicId?: string;
  visibility: "public" | "private";
};

/**
 * What Share does for a video in a project. A client can't open the dashboard
 * link of a private video, so whoever can create a restricted link gets the
 * share dialog instead. Viewers can't, and only have the dashboard link to give.
 */
export function getShareAction(video: ShareableVideo, canManageSharing: boolean) {
  if (video.visibility === "public" && video.publicId) {
    return { kind: "copy-public", path: watchPath(video.publicId) } as const;
  }
  return { kind: canManageSharing ? "open-dialog" : "copy-dashboard" } as const;
}
