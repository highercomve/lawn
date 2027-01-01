import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type Hls from "hls.js";
import type { Level } from "hls.js";
import { loadHlsRuntime } from "@/lib/muxPlayback";
import { clamp } from "@/lib/utils";
import { watchPlayback } from "@/lib/videoPlaybackHealth";
import type { PlaybackState } from "./usePlaybackState";

export type VideoPlaybackIssue =
  | {
      type: "frozen-video";
      currentTime: number;
      wasPlaying: boolean;
    }
  | {
      type: "media-error";
      currentTime: number;
      wasPlaying: boolean;
      code: number;
      message: string;
    };

export const AUTO_QUALITY_LEVEL = -1 as const;

type QualityLevelOption = {
  level: number;
  label: string;
};

function isHlsSource(src: string) {
  return src.includes(".m3u8");
}

/** One choice per picture height, the best one of each, highest first. */
function listQualityOptions(levels: Level[]): QualityLevelOption[] {
  const dedupedByHeight = new Map<number, { level: number; bitrate: number }>();
  levels.forEach(({ height, bitrate = 0 }, level) => {
    if (!height) return;
    const existing = dedupedByHeight.get(height);
    if (!existing || bitrate >= existing.bitrate) dedupedByHeight.set(height, { level, bitrate });
  });
  return Array.from(dedupedByHeight.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([height, { level }]) => ({ level, label: `${height}p` }));
}

/** What a new source takes over from the one it replaces. */
type CarriedPlayback = { time: number | null; playing: boolean; isFirstSource: boolean };

/**
 * Moves the video to the carried position once its new source is loaded, and
 * goes on playing if it was. Returns a function that stops listening.
 */
function continuePlayback(
  video: HTMLVideoElement,
  carried: CarriedPlayback,
  {
    initialTime = 0,
    play,
    onStart,
  }: { initialTime?: number; play: () => void; onStart: (time: number) => void },
) {
  let metadataLoaded = false;
  let waitingForSeek = false;

  const playIfReady = () => {
    if (
      !metadataLoaded ||
      waitingForSeek ||
      !carried.playing ||
      video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA
    ) {
      return;
    }
    carried.playing = false;
    play();
  };
  const handleLoadedMetadata = () => {
    metadataLoaded = true;
    const resumeTime = carried.time ?? (carried.isFirstSource ? initialTime : 0);
    if (resumeTime > 0) {
      const nextTime = clamp(resumeTime, 0, video.duration || resumeTime);
      waitingForSeek = Math.abs(video.currentTime - nextTime) > 0.01;
      video.currentTime = nextTime;
    }
    carried.time = null;
    carried.isFirstSource = false;
    // A new video starts at its own time, not at the previous one's.
    onStart(video.currentTime);
    playIfReady();
  };
  const handleSeeked = () => {
    waitingForSeek = false;
    playIfReady();
  };

  video.addEventListener("loadedmetadata", handleLoadedMetadata);
  video.addEventListener("canplay", playIfReady);
  video.addEventListener("seeked", handleSeeked);
  return () => {
    video.removeEventListener("loadedmetadata", handleLoadedMetadata);
    video.removeEventListener("canplay", playIfReady);
    video.removeEventListener("seeked", handleSeeked);
  };
}

/**
 * Loads `src` into the player's video element, watches that it keeps playing,
 * and carries the position and playback over when the source is replaced.
 */
export function useVideoSource({
  src,
  sourceRevision,
  initialTime,
  initialPlay,
  playback,
  onTimeUpdate,
  onPlaybackIssue,
}: {
  src: string;
  sourceRevision: number;
  initialTime: number | undefined;
  initialPlay: boolean;
  playback: PlaybackState;
  onTimeUpdate?: (currentTime: number) => void;
  onPlaybackIssue?: (issue: VideoPlaybackIssue) => void;
}) {
  const {
    videoRef,
    play,
    pause,
    seekTo,
    wasPlaying,
    showControls,
    setCurrentTime,
    resetForNewSource,
  } = playback;
  const hlsRef = useRef<Hls | null>(null);
  const [qualityMenuOpen, setQualityMenuOpen] = useState(false);
  const [qualityOptions, setQualityOptions] = useState<QualityLevelOption[]>([]);
  const [selectedQualityLevel, setSelectedQualityLevel] = useState<number>(AUTO_QUALITY_LEVEL);
  const carriedRef = useRef<CarriedPlayback>({
    time: null,
    playing: initialPlay,
    isFirstSource: true,
  });
  const notifyPlaybackIssue = useEffectEvent((issue: VideoPlaybackIssue) => {
    onPlaybackIssue?.(issue);
  });
  const reportTimeUpdate = useEffectEvent((time: number) => {
    onTimeUpdate?.(time);
  });

  /** While a source loads, the last place asked for is where it starts. */
  const goTo = useCallback(
    (time: number, options?: { play?: boolean }) => {
      const video = videoRef.current;
      if (!video || video.readyState >= HTMLMediaElement.HAVE_METADATA) {
        seekTo(time, options);
        return;
      }
      carriedRef.current.time = time;
      if (options?.play) carriedRef.current.playing = true;
      seekTo(time);
    },
    [seekTo, videoRef],
  );
  const stop = useCallback(() => {
    carriedRef.current.playing = false;
    pause();
  }, [pause]);

  const applyQualityLevel = useCallback(
    (level: number) => {
      const hls = hlsRef.current;
      if (!hls) return;
      hls.currentLevel = level;
      setSelectedQualityLevel(level);
      setQualityMenuOpen(false);
      showControls();
    },
    [showControls],
  );

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const carried = carriedRef.current;
    let cancelled = false;
    let issueReported = false;
    let stopWatching = () => {};

    const reportIssue = (
      problem: { type: "frozen-video" } | { type: "media-error"; code: number; message: string },
    ) => {
      if (cancelled || issueReported) return;
      issueReported = true;
      stopWatching();
      carried.playing = wasPlaying();
      notifyPlaybackIssue({
        ...problem,
        currentTime: video.currentTime,
        wasPlaying: carried.playing,
      });
    };
    const handleError = () => {
      reportIssue({
        type: "media-error",
        code: video.error?.code ?? 0,
        message: video.error?.message ?? "The browser could not play this video source.",
      });
    };

    const attachHls = async () => {
      const hlsRuntime = await loadHlsRuntime();
      if (!hlsRuntime || cancelled) return;
      const { default: Hls } = hlsRuntime;
      if (!Hls.isSupported()) {
        video.src = src;
        return;
      }

      const hls = new Hls({ enableWorker: true });
      hlsRef.current = hls;
      hls.loadSource(src);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        setQualityOptions(listQualityOptions(hls.levels));
        setSelectedQualityLevel(AUTO_QUALITY_LEVEL);
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, () => {
        if (hls.autoLevelEnabled) setSelectedQualityLevel(AUTO_QUALITY_LEVEL);
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        reportIssue({
          type: "media-error",
          code: video.error?.code ?? 0,
          message: `HLS playback failed: ${data.details}`,
        });
      });
    };

    resetForNewSource();
    setQualityMenuOpen(false);
    setQualityOptions([]);
    setSelectedQualityLevel(AUTO_QUALITY_LEVEL);

    video.addEventListener("error", handleError);
    const stopContinuing = continuePlayback(video, carried, {
      initialTime,
      play,
      onStart: (time) => {
        setCurrentTime(time);
        reportTimeUpdate(time);
      },
    });

    // Reset the element source before attaching a new one.
    video.removeAttribute("src");
    video.load();
    if (isHlsSource(src)) {
      attachHls().catch(() => {
        // If HLS import fails, fall back to setting the src directly, unless
        // the element already plays something else.
        if (!cancelled) video.src = src;
      });
    } else {
      video.src = src;
      stopWatching = watchPlayback(video, () => reportIssue({ type: "frozen-video" }));
    }

    return () => {
      cancelled = true;

      // Save current time before teardown so a source change can resume.
      if (video.currentTime > 0) carried.time = video.currentTime;
      carried.playing = carried.playing || wasPlaying();

      pause();
      stopWatching();
      stopContinuing();
      video.removeEventListener("error", handleError);
      hlsRef.current?.destroy();
      hlsRef.current = null;

      video.removeAttribute("src");
      video.load();
    };
  }, [
    src,
    sourceRevision,
    initialTime,
    videoRef,
    play,
    pause,
    wasPlaying,
    setCurrentTime,
    resetForNewSource,
  ]);

  useEffect(() => {
    if (!qualityMenuOpen) return;

    const handleClose = () => setQualityMenuOpen(false);
    window.addEventListener("click", handleClose);
    window.addEventListener("blur", handleClose);

    return () => {
      window.removeEventListener("click", handleClose);
      window.removeEventListener("blur", handleClose);
    };
  }, [qualityMenuOpen]);

  return {
    goTo,
    stop,
    isHls: isHlsSource(src),
    quality: {
      options: qualityOptions,
      selectedLevel: selectedQualityLevel,
      selectLevel: applyQualityLevel,
      menuOpen: qualityMenuOpen,
      setMenuOpen: setQualityMenuOpen,
    },
  };
}

export type VideoSource = ReturnType<typeof useVideoSource>;
