import { useSyncExternalStore } from "react";
import type { Id } from "@convex/_generated/dataModel";
import type { PlaybackClock } from "@/lib/playbackClock";
import { CommentInput } from "./CommentInput";

/** The composer for a new note at the player's current time. */
export function TimedCommentInput({
  videoId,
  clock,
  onStart,
}: {
  videoId: Id<"videos">;
  clock: PlaybackClock;
  onStart: () => void;
}) {
  const time = useSyncExternalStore(clock.subscribe, clock.get, clock.get);

  return (
    <CommentInput
      videoId={videoId}
      timestampSeconds={time}
      onStart={onStart}
      showTimestamp
      variant="seamless"
    />
  );
}
