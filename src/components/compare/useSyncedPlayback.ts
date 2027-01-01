import { useCallback, useEffect, useRef, useState } from "react";
import { followCorrection, holdAt } from "@/lib/videoSync";

const FRAME_SECONDS = 1 / 30;
const CHECK_EVERY_MS = 100;
const NEAR_END_SECONDS = 0.5;

/**
 * One set of controls for two videos. The longer one leads; the other is kept in
 * step, and holds its last frame when it ends first. While either loads, both wait.
 */
export function useSyncedPlayback() {
  const refs = [useRef<HTMLVideoElement>(null), useRef<HTMLVideoElement>(null)] as const;
  const [firstRef, secondRef] = refs;
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [time, setTime] = useState(0);
  const [durations, setDurations] = useState<[number, number]>([0, 0]);
  const [rate, setRate] = useState(1);
  const duration = Math.max(...durations);
  const leads = durations[1] > durations[0] ? 1 : 0;

  const both = useCallback(() => {
    const videos = [firstRef.current, secondRef.current];
    return videos.filter((video): video is HTMLVideoElement => video !== null);
  }, [firstRef, secondRef]);

  const onDuration = useCallback(
    (index: 0 | 1, value: number) =>
      setDurations((old) => (index === 0 ? [value, old[1]] : [old[0], value])),
    [],
  );

  const seek = useCallback(
    (to: number) => {
      const target = Math.max(0, Math.min(to, duration));
      for (const video of both()) video.currentTime = holdAt(target, video.duration);
      setTime(target);
    },
    [both, duration],
  );

  /** The time on screen; `time` follows it only a few times a second. */
  const exactTime = () => {
    const leader = refs[leads].current;
    // One that is still loading is at zero; the shared time is right then.
    return leader && leader.readyState >= HTMLMediaElement.HAVE_METADATA
      ? leader.currentTime
      : time;
  };

  useEffect(() => {
    if (!playing) {
      for (const video of both()) video.pause();
      return;
    }
    let held = false;
    const check = () => {
      const videos = both();
      if (videos.length < 2) return;
      const [leader, follower] = leads === 0 ? videos : [videos[1], videos[0]];
      if (leader.ended) {
        // Both on their last frame: the follower may still be some frames behind.
        follower.currentTime = holdAt(leader.currentTime, follower.duration);
        setTime(leader.currentTime);
        setPlaying(false);
        return;
      }
      const finished =
        Number.isFinite(follower.duration) &&
        leader.currentTime >= holdAt(leader.currentTime, follower.duration) + 0.01;
      if (!finished) held = false;
      const active = finished ? [leader] : videos;
      const ready = active.every(
        (video) =>
          !video.seeking &&
          // Near its end there is nothing more to load.
          (video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA ||
            video.duration - video.currentTime < NEAR_END_SECONDS),
      );
      setWaiting(!ready);
      // A version just chosen starts at zero until it loads, and then goes to this time.
      if (leader.readyState >= HTMLMediaElement.HAVE_METADATA) setTime(leader.currentTime);
      if (!ready) {
        for (const video of videos) video.pause();
        return;
      }
      leader.playbackRate = rate;
      if (leader.paused) void leader.play().catch(() => setPlaying(false));
      if (finished) {
        follower.pause();
        const lastFrame = holdAt(leader.currentTime, follower.duration);
        // Once, however near: it may have stopped a frame or two early.
        if (!held || Math.abs(follower.currentTime - lastFrame) > FRAME_SECONDS) {
          follower.currentTime = lastFrame;
          held = true;
        }
        return;
      }
      const correction = followCorrection(leader.currentTime, follower.currentTime, rate);
      follower.playbackRate = correction.rate;
      if (correction.seekTo !== undefined) follower.currentTime = correction.seekTo;
      else if (follower.paused) void follower.play().catch(() => undefined);
    };
    check();
    const interval = window.setInterval(check, CHECK_EVERY_MS);
    return () => window.clearInterval(interval);
  }, [both, leads, playing, rate]);

  return {
    firstRef,
    secondRef,
    playing,
    waiting: playing && waiting,
    time,
    duration,
    rate,
    setRate,
    onDuration,
    seek,
    toggle: () => {
      if (playing) {
        // Stopping is for looking closely: put both on exactly the same moment.
        for (const video of both()) video.pause();
        seek(exactTime());
      } else if (duration && time >= duration - 0.1) {
        seek(0);
      }
      setPlaying(!playing);
    },
    step: (frames: number) => {
      setPlaying(false);
      for (const video of both()) video.pause();
      seek(exactTime() + frames * FRAME_SECONDS);
    },
  };
}
