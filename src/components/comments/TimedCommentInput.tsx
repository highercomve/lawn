import { useSyncExternalStore } from "react";
import type { Id } from "@convex/_generated/dataModel";
import type { PlaybackClock } from "@/lib/playbackClock";
import type { FrameDrawing } from "@/components/drawing/useFrameDrawing";
import { CommentInput } from "./CommentInput";
import type { CommentDraft } from "./useCommentDraft";

/** The composer for a new note at the player's current time. */
export function TimedCommentInput({
  videoId,
  clock,
  onStart,
  drawing,
  draft,
}: {
  videoId: Id<"videos">;
  clock: PlaybackClock;
  onStart: () => void;
  drawing: FrameDrawing["composer"];
  draft: CommentDraft;
}) {
  const time = useSyncExternalStore(clock.subscribe, clock.get, clock.get);

  return (
    <CommentInput
      videoId={videoId}
      timestampSeconds={time}
      onStart={onStart}
      drawing={drawing}
      draft={draft}
      showTimestamp
      variant="seamless"
    />
  );
}
