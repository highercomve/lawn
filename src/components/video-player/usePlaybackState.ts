import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { clamp } from "@/lib/utils";
import { createShuttleController } from "./shuttle";

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

/**
 * What the video element is doing, as React state, and the commands that change
 * it. Which file it plays is up to useVideoSource.
 */
export function usePlaybackState({
  onTimeUpdate,
}: {
  onTimeUpdate?: (currentTime: number) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const shuttleRef = useRef<ReturnType<typeof createShuttleController> | null>(null);
  const trackRef = useRef<HTMLDivElement>(null);

  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [bufferedPercent, setBufferedPercent] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMediaReady, setIsMediaReady] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubTime, setScrubTime] = useState(0);
  const [loopEnabled, setLoopEnabled] = useState(false);

  const hideControlsTimeoutRef = useRef<number | null>(null);
  const wasPlayingBeforeScrubRef = useRef(false);
  const scrubTimeRef = useRef(0);
  const volumeBeforeMuteRef = useRef(1);
  const isPlayingRef = useRef(false);
  const isScrubbingRef = useRef(false);
  /**
   * Where the next source starts, and whether it plays. Until its metadata is there,
   * every command changes this, so the last one counts.
   */
  const pendingRef = useRef<{ time: number | null; playing: boolean }>({
    time: null,
    playing: false,
  });
  const isLoading = useCallback(
    () => (videoRef.current?.readyState ?? 0) < HTMLMediaElement.HAVE_METADATA,
    [],
  );
  const reportTimeUpdate = useEffectEvent((time: number) => {
    onTimeUpdate?.(time);
  });

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const shuttle = createShuttleController(video, (playing, rate) => {
      isPlayingRef.current = playing;
      setIsPlaying(playing);
      setPlaybackRate(rate);
    });
    shuttleRef.current = shuttle;
    return () => {
      shuttle.dispose();
      shuttleRef.current = null;
    };
  }, []);

  const showControls = useCallback(() => {
    setControlsVisible(true);
    if (hideControlsTimeoutRef.current !== null) {
      window.clearTimeout(hideControlsTimeoutRef.current);
      hideControlsTimeoutRef.current = null;
    }
    if (isPlayingRef.current) {
      hideControlsTimeoutRef.current = window.setTimeout(() => {
        setControlsVisible(false);
      }, 2500);
    }
  }, []);

  const updateBuffered = useCallback(() => {
    const video = videoRef.current;
    if (!video || !video.duration || video.buffered.length === 0) return;
    const end = video.buffered.end(video.buffered.length - 1);
    setBufferedPercent(clamp(end / video.duration, 0, 1));
  }, []);

  const applyTime = useCallback(
    (time: number) => {
      const video = videoRef.current;
      if (!video) return;
      const actualDuration = duration || video.duration || 0;
      const next = actualDuration > 0 ? clamp(time, 0, actualDuration) : Math.max(time, 0);
      if (isLoading()) pendingRef.current.time = next;
      else video.currentTime = next;
      setCurrentTime(next);
      onTimeUpdate?.(next);
    },
    [duration, isLoading, onTimeUpdate],
  );

  /** Runs a command that starts or stops playback, also for a source still loading. */
  const command = useCallback(
    (run: (shuttle: ReturnType<typeof createShuttleController>) => void, starts = true) => {
      const shuttle = shuttleRef.current;
      if (!shuttle) return;
      // The element gets it too: some browsers only allow playing from the click itself.
      run(shuttle);
      const pending = pendingRef.current;
      // Backwards needs somewhere to go: the element itself is still at zero.
      const canStart = shuttle.rate > 0 || (pending.time ?? 0) > 0;
      pending.playing = isLoading() && starts && canStart;
    },
    [isLoading],
  );
  const play = useCallback(() => command((shuttle) => shuttle.play()), [command]);
  const pause = useCallback(() => command((shuttle) => shuttle.pause(), false), [command]);

  /** Stops, and says exactly where: the last time reported can be some frames old. */
  const stop = useCallback(() => {
    pause();
    const video = videoRef.current;
    if (!video || isLoading()) return;
    setCurrentTime(video.currentTime);
    onTimeUpdate?.(video.currentTime);
  }, [isLoading, onTimeUpdate, pause]);

  const seekTo = useCallback(
    (time: number, options?: { play?: boolean }) => {
      applyTime(time);
      if (options?.play) play();
      showControls();
    },
    [applyTime, play, showControls],
  );

  const handleSeekBy = useCallback(
    (delta: number) => {
      const from = isLoading() ? pendingRef.current.time : videoRef.current?.currentTime;
      applyTime((from ?? 0) + delta);
      showControls();
    },
    [applyTime, isLoading, showControls],
  );

  const step = useCallback(
    (frames: number) => {
      pause();
      if (isLoading()) handleSeekBy(frames / 30);
      else shuttleRef.current?.step(frames);
    },
    [handleSeekBy, isLoading, pause],
  );

  const togglePlay = useCallback(() => {
    showControls();
    if (pendingRef.current.playing || shuttleRef.current?.playing) pause();
    else play();
  }, [pause, play, showControls]);

  const setVideoVolume = useCallback((nextVolume: number) => {
    const video = videoRef.current;
    if (!video) return;
    const clamped = clamp(nextVolume, 0, 1);
    video.volume = clamped;
    video.muted = clamped === 0;
    setVolume(clamped);
    setIsMuted(video.muted);
  }, []);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;

    showControls();

    if (video.muted || video.volume === 0) {
      const restored = volumeBeforeMuteRef.current > 0 ? volumeBeforeMuteRef.current : 1;
      setVideoVolume(restored);
      video.muted = false;
      setIsMuted(false);
    } else {
      volumeBeforeMuteRef.current = video.volume;
      video.muted = true;
      setIsMuted(true);
    }
  }, [setVideoVolume, showControls]);

  const cyclePlaybackRate = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;

    showControls();

    const currentRate = Math.abs(shuttleRef.current?.rate ?? video.playbackRate);
    const currentIndex = PLAYBACK_RATES.findIndex((rate) => rate === currentRate);
    const nextIndex = currentIndex === -1 ? 2 : (currentIndex + 1) % PLAYBACK_RATES.length;
    const nextRate = PLAYBACK_RATES[nextIndex];
    shuttleRef.current?.setRate(nextRate);
  }, [showControls]);

  const toggleLoop = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const next = !loopEnabled;
    video.loop = next;
    setLoopEnabled(next);
    showControls();
  }, [loopEnabled, showControls]);

  const getTimeFromClientX = useCallback(
    (clientX: number) => {
      const track = trackRef.current;
      if (!track || !duration) return 0;
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      const percent = clamp((clientX - rect.left) / rect.width, 0, 1);
      return percent * duration;
    },
    [duration],
  );

  const startScrub = useCallback(
    (clientX: number) => {
      const video = videoRef.current;
      if (!video || !duration) return;

      wasPlayingBeforeScrubRef.current =
        pendingRef.current.playing || (shuttleRef.current?.playing ?? !video.paused);
      pause();
      setIsScrubbing(true);

      const nextTime = getTimeFromClientX(clientX);
      scrubTimeRef.current = nextTime;
      setScrubTime(nextTime);
      setCurrentTime(nextTime);
      onTimeUpdate?.(nextTime);
    },
    [duration, getTimeFromClientX, onTimeUpdate, pause],
  );

  const updateScrub = useCallback(
    (clientX: number) => {
      // Without a length, while the source is replaced, a place on the track means nothing.
      if (!isScrubbingRef.current || !duration) return;
      const nextTime = getTimeFromClientX(clientX);
      scrubTimeRef.current = nextTime;
      setScrubTime(nextTime);
      setCurrentTime(nextTime);
      onTimeUpdate?.(nextTime);
    },
    [duration, getTimeFromClientX, onTimeUpdate],
  );

  const endScrub = useCallback(() => {
    setIsScrubbing(false);
    applyTime(scrubTimeRef.current);
    if (wasPlayingBeforeScrubRef.current) play();
  }, [applyTime, play]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    isScrubbingRef.current = isScrubbing;
  }, [isScrubbing]);

  useEffect(() => {
    return () => {
      if (hideControlsTimeoutRef.current !== null) {
        window.clearTimeout(hideControlsTimeoutRef.current);
        hideControlsTimeoutRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isScrubbing) return;

    const handleMove = (e: PointerEvent) => updateScrub(e.clientX);
    const handleUp = () => endScrub();

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp, { once: true });
    window.addEventListener("pointercancel", handleUp, { once: true });

    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
    };
  }, [endScrub, isScrubbing, updateScrub]);

  /** Whether playback should go on once the source has been replaced. */
  const wasPlaying = useCallback(() => {
    const video = videoRef.current;
    return isPlayingRef.current || (video !== null && !video.paused && !video.ended);
  }, []);

  const resetForNewSource = useCallback(() => {
    setDuration(0);
    setCurrentTime(pendingRef.current.time ?? 0);
    setBufferedPercent(0);
    setIsMediaReady(false);
    setIsBuffering(false);
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const handleLoadedMetadata = () => {
      video.playbackRate = Math.min(Math.abs(shuttleRef.current?.rate ?? 1), 16);
      setDuration(video.duration || 0);
      updateBuffered();
    };
    const handleReady = () => {
      setIsMediaReady(true);
      setIsBuffering(false);
    };
    const handleCanPlay = () => setIsMediaReady(true);
    const handleDurationChange = () => setDuration(video.duration || 0);
    const handleTimeUpdate = () => {
      if (isScrubbingRef.current) return;
      // Replacing the source sends the element back to 0 for a moment. That is
      // not where the person is: the new source continues at the old position.
      if (video.readyState === HTMLMediaElement.HAVE_NOTHING) return;
      const time = video.currentTime || 0;
      setCurrentTime(time);
      reportTimeUpdate(time);
    };
    const handlePlay = () => {
      setIsPlaying(true);
      setIsBuffering(false);
      showControls();
    };
    const handlePause = () => {
      setIsPlaying(shuttleRef.current?.playing ?? false);
      setIsBuffering(false);
      setControlsVisible(true);
    };
    const handleWaiting = () => setIsBuffering(true);
    const handleVolumeChange = () => {
      setVolume(video.volume);
      setIsMuted(video.muted || video.volume === 0);
    };
    const handleRateChange = () => {
      setPlaybackRate(shuttleRef.current?.rate ?? video.playbackRate ?? 1);
    };
    const handleEnded = () => {
      setIsPlaying(false);
      setControlsVisible(true);
    };

    const listeners = {
      loadedmetadata: handleLoadedMetadata,
      loadeddata: handleReady,
      durationchange: handleDurationChange,
      timeupdate: handleTimeUpdate,
      play: handlePlay,
      pause: handlePause,
      waiting: handleWaiting,
      playing: handleReady,
      canplay: handleCanPlay,
      error: handleReady,
      volumechange: handleVolumeChange,
      ratechange: handleRateChange,
      progress: updateBuffered,
      ended: handleEnded,
    };
    for (const [name, listener] of Object.entries(listeners)) {
      video.addEventListener(name, listener);
    }
    return () => {
      for (const [name, listener] of Object.entries(listeners)) {
        video.removeEventListener(name, listener);
      }
    };
  }, [showControls, updateBuffered]);

  return {
    videoRef,
    shuttleRef,
    pendingRef,
    isLoading,
    trackRef,
    duration,
    displayTime: isScrubbing ? scrubTime : currentTime,
    bufferedPercent,
    isPlaying,
    isMediaReady,
    isBuffering,
    controlsVisible,
    setControlsVisible,
    showControls,
    volume,
    isMuted,
    playbackRate,
    loopEnabled,
    toggleLoop,
    applyTime,
    setCurrentTime,
    seekTo,
    seekBy: handleSeekBy,
    play,
    pause,
    stop,
    command,
    step,
    togglePlay,
    setVideoVolume,
    toggleMute,
    cyclePlaybackRate,
    startScrub,
    wasPlaying,
    resetForNewSource,
  };
}

export type PlaybackState = ReturnType<typeof usePlaybackState>;
