import { usePlaybackTimestamp, type PlaybackClock } from "@/lib/playbackClock";

/** The player's current time. Keeps the re-renders of a playing video in here. */
export function PlaybackTimestamp({ clock }: { clock: PlaybackClock }) {
  return usePlaybackTimestamp(clock);
}
