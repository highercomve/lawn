import { useState, useSyncExternalStore } from "react";
import { formatTimestamp } from "@/lib/utils";

/**
 * The player's current time, kept outside React state: it changes about four
 * times a second, and only the few components that show it should re-render.
 */
export function createPlaybackClock(startTime = 0) {
  const listeners = new Set<() => void>();
  let time = startTime;

  return {
    get: () => time,
    set: (nextTime: number) => {
      if (nextTime === time) return;
      time = nextTime;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type PlaybackClock = ReturnType<typeof createPlaybackClock>;

/**
 * The clock of one video: another key gets a new one, so no time carries over. It says
 * `startTime` until the player is there.
 */
export function usePlaybackClock(videoKey: string | undefined, startTime = 0) {
  const [current, setCurrent] = useState(() => ({
    videoKey,
    clock: createPlaybackClock(startTime),
  }));
  if (current.videoKey === videoKey) return current.clock;
  const next = { videoKey, clock: createPlaybackClock(startTime) };
  setCurrent(next);
  return next.clock;
}

/** The clock as a label; re-renders only when the label changes. */
export function usePlaybackTimestamp(clock: PlaybackClock) {
  const getTimestamp = () => formatTimestamp(clock.get());
  return useSyncExternalStore(clock.subscribe, getTimestamp, getTimestamp);
}
