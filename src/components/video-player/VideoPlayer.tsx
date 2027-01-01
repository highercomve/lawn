"use client";

import {
  useRef,
  useEffect,
  useEffectEvent,
  useState,
  useCallback,
  forwardRef,
  useImperativeHandle,
} from "react";
import { Download, Pause, Play, Timer } from "lucide-react";
import { triggerDownload } from "@/lib/download";
import { clamp, cn, formatTimestamp } from "@/lib/utils";
import type { FrameOverlay } from "@/components/drawing/useFrameDrawing";
import { PictureOverlay } from "./PictureOverlay";
import { PlayerControls, type PlayerComment, type PlayerQualityOption } from "./PlayerControls";
import { bindPlaybackShortcuts, type PlaybackAction } from "./shuttle";
import { usePlaybackState } from "./usePlaybackState";
import { useVideoSource, type VideoPlaybackIssue } from "./useVideoSource";

export type { VideoPlaybackIssue };

interface DownloadResult {
  url: string;
  filename?: string;
}

interface VideoPlayerProps {
  src: string;
  sourceRevision?: number;
  poster?: string;
  comments?: PlayerComment[];
  onTimeUpdate?: (currentTime: number) => void;
  onMarkerClick?: (comment: PlayerComment) => void;
  initialTime?: number;
  initialPlay?: boolean;
  onPlaybackIssue?: (issue: VideoPlaybackIssue) => void;
  className?: string;
  allowDownload?: boolean;
  downloadUrl?: string;
  downloadFilename?: string;
  onRequestDownload?: () =>
    Promise<DownloadResult | null | undefined> | DownloadResult | null | undefined;
  qualityOptionsConfig?: PlayerQualityOption[];
  selectedQualityId?: string;
  onSelectQuality?: (id: string) => void;
  /** Render controls below the video frame instead of overlaid. Ideal for mobile. */
  controlsBelow?: boolean;
  editorControls?: boolean;
  theaterMode?: boolean;
  onToggleTheater?: () => void;
  /** Something over the picture itself, without the black bars. */
  overlay?: FrameOverlay;
}

export interface VideoPlayerHandle {
  seekTo: (time: number, options?: { play?: boolean }) => void;
  /** Pauses, and reports the exact time through `onTimeUpdate` before it returns. */
  pause: () => void;
}

export const VideoPlayer = forwardRef<VideoPlayerHandle, VideoPlayerProps>(function VideoPlayer(
  {
    src,
    sourceRevision = 0,
    poster,
    comments = [],
    onTimeUpdate,
    onMarkerClick,
    initialTime,
    initialPlay = false,
    onPlaybackIssue,
    className,
    allowDownload = false,
    downloadUrl,
    downloadFilename,
    onRequestDownload,
    qualityOptionsConfig,
    selectedQualityId,
    onSelectQuality,
    controlsBelow = false,
    editorControls = false,
    theaterMode = false,
    onToggleTheater,
    overlay,
  },
  ref,
) {
  // Playing, or a stray key, would take the frame away from under the pen.
  const isDrawing = overlay?.active ?? false;
  const wrapperRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const playback = usePlaybackState({ onTimeUpdate });
  const {
    videoRef,
    displayTime,
    isPlaying,
    isMediaReady,
    isBuffering,
    controlsVisible,
    setControlsVisible,
    showControls,
    loopEnabled,
    toggleLoop,
    command,
    step,
    seekTo,
    seekBy,
    pause,
    stop,
    togglePlay,
    toggleMute,
  } = playback;
  const source = useVideoSource({
    src,
    sourceRevision,
    initialTime,
    initialPlay,
    playback,
    onTimeUpdate,
    onPlaybackIssue,
  });

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  useImperativeHandle(ref, () => ({ seekTo, pause: stop }), [seekTo, stop]);

  const toggleFullscreen = useCallback(async () => {
    const target = controlsBelow ? wrapperRef.current : containerRef.current;
    if (!target) return;

    showControls();

    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await target.requestFullscreen();
      }
    } catch {
      // Fullscreen can fail in some embedded contexts; ignore gracefully.
    }
  }, [controlsBelow, showControls]);

  const runShortcut = useEffectEvent((action: PlaybackAction) => {
    showControls();
    switch (action) {
      case "toggle":
        togglePlay();
        break;
      case "pause":
        pause();
        break;
      case "reverse":
        command((shuttle) => shuttle.shuttle(-1));
        break;
      case "forward":
        command((shuttle) => shuttle.shuttle(1));
        break;
      case "reverseNormal":
        command((shuttle) => shuttle.playAt(-1));
        break;
      case "slowReverse":
        command((shuttle) => shuttle.playAt(-0.5));
        break;
      case "slowForward":
        command((shuttle) => shuttle.playAt(0.5));
        break;
      case "stepBackTen":
        step(-10);
        break;
      case "stepForwardTen":
        step(10);
        break;
      case "stepBack":
        step(-1);
        break;
      case "stepForward":
        step(1);
        break;
      case "seekBack":
        seekBy(-5);
        break;
      case "seekForward":
        seekBy(5);
        break;
      case "fullscreen":
        void toggleFullscreen();
        break;
      case "mute":
        toggleMute();
        break;
    }
  });
  useEffect(() => {
    const root = wrapperRef.current;
    if (!root || isDrawing) return;
    return bindPlaybackShortcuts(root, editorControls, runShortcut);
  }, [editorControls, isDrawing]);

  const handleDownload = useCallback(async () => {
    if (!allowDownload || isDownloading) return;

    showControls();
    setIsDownloading(true);

    try {
      if (onRequestDownload) {
        const result = await onRequestDownload();
        if (result?.url) {
          triggerDownload(result.url, result.filename ?? downloadFilename);
          return;
        }
      }

      if (downloadUrl) {
        triggerDownload(downloadUrl, downloadFilename);
      }
    } finally {
      setContextMenu(null);
      setIsDownloading(false);
    }
  }, [
    allowDownload,
    isDownloading,
    onRequestDownload,
    downloadUrl,
    downloadFilename,
    showControls,
  ]);

  const copyTimestamp = async () => {
    try {
      await navigator.clipboard.writeText(formatTimestamp(displayTime));
    } catch {
      // Clipboard access may fail on some browsers; ignore silently.
    }
    setContextMenu(null);
    showControls();
  };

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
    };
  }, []);

  useEffect(() => {
    if (!contextMenu) return;

    const handleClose = () => setContextMenu(null);
    window.addEventListener("click", handleClose);
    window.addEventListener("blur", handleClose);
    window.addEventListener("contextmenu", handleClose);

    return () => {
      window.removeEventListener("click", handleClose);
      window.removeEventListener("blur", handleClose);
      window.removeEventListener("contextmenu", handleClose);
    };
  }, [contextMenu]);

  const canDownload = allowDownload && (Boolean(downloadUrl) || Boolean(onRequestDownload));
  const isExternalControls = controlsBelow && !isFullscreen;

  const controls = (
    <PlayerControls
      playback={playback}
      source={source}
      comments={comments}
      onMarkerClick={onMarkerClick}
      qualityOptionsConfig={qualityOptionsConfig}
      selectedQualityId={selectedQualityId}
      onSelectQuality={onSelectQuality}
      canDownload={canDownload}
      isDownloading={isDownloading}
      onDownload={() => void handleDownload()}
      theaterMode={theaterMode}
      onToggleTheater={onToggleTheater}
      isFullscreen={isFullscreen}
      onToggleFullscreen={() => void toggleFullscreen()}
    />
  );

  return (
    <div
      ref={wrapperRef}
      className={cn(
        "relative",
        controlsBelow ? "flex min-h-0 flex-1 flex-col bg-black" : "",
        className,
      )}
    >
      {overlay?.tools && (
        // Over the picture where there is room; above it on a phone, where it would cover half.
        <div className="border-2 border-(--border)! bg-(--background) px-1 py-0.5 sm:absolute sm:top-2 sm:left-1/2 sm:z-20 sm:w-max sm:-translate-x-1/2">
          {overlay.tools}
        </div>
      )}
      <div
        ref={containerRef}
        className={cn(
          "relative w-full overflow-hidden bg-black",
          controlsBelow
            ? "min-h-0 flex-1"
            : cn("aspect-video border border-zinc-800/80", isFullscreen && "border-none"),
        )}
        tabIndex={0}
        role="region"
        aria-label="Video player"
        aria-description={
          editorControls
            ? "Space toggles playback. K pauses. J and L shuttle backward and forward up to 32 times speed. Hold K and tap J or L to step, or hold both for half speed. Arrows step one frame; Shift and arrows step ten frames, using 30 fps. F toggles fullscreen. M toggles mute."
            : "Space toggles playback. K pauses. Arrows seek five seconds. F toggles fullscreen. M toggles mute."
        }
        onMouseMove={showControls}
        onMouseEnter={showControls}
        onMouseLeave={() => {
          if (isPlaying) {
            setControlsVisible(false);
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          showControls();
          source.quality.setMenuOpen(false);
          const rect = e.currentTarget.getBoundingClientRect();
          const menuWidth = 180;
          const menuHeight = 120;
          const x = clamp(e.clientX - rect.left, 8, rect.width - menuWidth - 8);
          const y = clamp(e.clientY - rect.top, 8, rect.height - menuHeight - 8);
          setContextMenu({ x, y });
        }}
      >
        <video
          ref={videoRef}
          poster={poster}
          className={cn(
            "h-full w-full object-contain transition-opacity duration-200",
            isMediaReady ? "opacity-100" : "opacity-0",
          )}
          playsInline
          preload="auto"
          onClick={(e) => {
            e.stopPropagation();
            if (isDrawing) return;
            containerRef.current?.focus({ preventScroll: true });
            togglePlay();
          }}
        />

        {!isMediaReady && (
          <div className="pointer-events-none absolute inset-0 z-[5]">
            {poster ? (
              <img src={poster} alt="" className="h-full w-full object-cover blur-[4px]" />
            ) : (
              <div className="h-full w-full bg-zinc-900" />
            )}
            <div className="absolute inset-0 bg-black/40" />
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-white">
              <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/20 border-t-white/80" />
              <p className="text-sm font-medium text-white/85">Loading stream...</p>
            </div>
          </div>
        )}

        {/* Big play button */}
        {!isPlaying && !overlay && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                togglePlay();
              }}
              className="pointer-events-auto inline-flex h-20 w-20 items-center justify-center rounded-full border border-white/15 bg-black/60 text-white shadow-lg transition hover:scale-[1.03] hover:border-white/30 hover:bg-black/75"
              aria-label="Play video"
            >
              <Play className="ml-1 h-9 w-9" />
            </button>
          </div>
        )}

        {/* Buffering indicator */}
        {isBuffering && isPlaying && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
            <div className="h-9 w-9 animate-spin rounded-full border-2 border-white/20 border-t-white/80" />
          </div>
        )}

        {overlay && isMediaReady && <PictureOverlay videoRef={videoRef} render={overlay.render} />}

        {/* Overlay controls — inside video frame (default or fullscreen) */}
        {!isExternalControls && !isDrawing && (
          <div
            className={cn(
              "absolute inset-x-0 bottom-0 z-20 transition-opacity",
              controlsVisible ? "opacity-100" : "opacity-0",
            )}
          >
            <div className="pointer-events-auto bg-gradient-to-t from-black/90 via-black/70 to-transparent px-4 pt-10 pb-4">
              {controls}
            </div>
          </div>
        )}

        {/* Custom context menu */}
        {contextMenu && (
          <div
            className="absolute z-30 w-44 rounded-lg border border-white/10 bg-black/90 p-1.5 text-sm text-white shadow-2xl backdrop-blur"
            style={{ left: contextMenu.x, top: contextMenu.y }}
          >
            {canDownload && (
              <button
                type="button"
                onClick={() => void handleDownload()}
                disabled={isDownloading}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-white/95 transition hover:bg-white/10 disabled:opacity-60"
              >
                <Download className="h-4 w-4" />
                {isDownloading ? "Preparing download..." : "Download video"}
              </button>
            )}
            <button
              type="button"
              onClick={() => void copyTimestamp()}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-white/95 transition hover:bg-white/10"
            >
              <Timer className="h-4 w-4" />
              Copy timestamp ({formatTimestamp(displayTime)})
            </button>
            <button
              type="button"
              onClick={() => {
                toggleLoop();
                setContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-white/95 transition hover:bg-white/10"
            >
              {loopEnabled ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              {loopEnabled ? "Disable loop" : "Loop video"}
            </button>
          </div>
        )}
      </div>

      {/* External controls — pinned to bottom */}
      {isExternalControls && (
        <div
          // The drawing belongs to this frame: no moving away from it meanwhile.
          inert={isDrawing}
          className={cn("flex-shrink-0 bg-black px-4 pt-2 pb-3", isDrawing && "opacity-40")}
          onMouseMove={showControls}
          onMouseEnter={showControls}
        >
          {controls}
        </div>
      )}
    </div>
  );
});

VideoPlayer.displayName = "VideoPlayer";
