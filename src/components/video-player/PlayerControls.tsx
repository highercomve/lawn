import { useMemo } from "react";
import {
  Check,
  ChevronDown,
  Download,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RectangleHorizontal,
  RotateCcw,
  RotateCw,
  Settings2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { clamp, cn, formatDuration, formatTimestamp } from "@/lib/utils";
import type { PlaybackState } from "./usePlaybackState";
import { AUTO_QUALITY_LEVEL, type VideoSource } from "./useVideoSource";

export interface PlayerComment {
  _id: string;
  timestampSeconds: number;
  resolved: boolean;
}

/** Qualities the page offers itself, instead of the levels of an HLS stream. */
export type PlayerQualityOption = {
  id: string;
  label: string;
  disabled?: boolean;
};

type PlayerControlsProps = {
  playback: PlaybackState;
  source: VideoSource;
  comments: PlayerComment[];
  onMarkerClick?: (comment: PlayerComment) => void;
  qualityOptionsConfig?: PlayerQualityOption[];
  selectedQualityId?: string;
  onSelectQuality?: (id: string) => void;
  canDownload: boolean;
  isDownloading: boolean;
  onDownload: () => void;
  theaterMode: boolean;
  onToggleTheater?: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
};

type TimelineProps = Pick<PlayerControlsProps, "playback" | "comments" | "onMarkerClick">;

function Timeline({ playback, comments, onMarkerClick }: TimelineProps) {
  const { trackRef, duration, displayTime, bufferedPercent, showControls, startScrub, applyTime } =
    playback;
  const playedPercent = duration > 0 ? clamp(displayTime / duration, 0, 1) : 0;

  const groupedMarkers = useMemo(() => {
    if (!duration || comments.length === 0)
      return [] as { position: number; comment: PlayerComment }[];

    const markers: { position: number; comment: PlayerComment }[] = [];
    for (const comment of comments) {
      const position = (comment.timestampSeconds / duration) * 100;
      const existing = markers.find((m) => Math.abs(m.position - position) < 1);
      if (!existing) {
        markers.push({ position, comment });
      }
    }
    return markers;
  }, [comments, duration]);

  return (
    <div
      ref={trackRef}
      className="relative mb-3 h-3 w-full cursor-pointer rounded-full border border-white/10 bg-white/10"
      onPointerDown={(e) => {
        e.preventDefault();
        showControls();
        startScrub(e.clientX);
      }}
    >
      <div
        className="absolute inset-y-0 left-0 rounded-full bg-white/20"
        style={{ width: `${bufferedPercent * 100}%` }}
      />
      <div
        className="absolute inset-y-0 left-0 rounded-full bg-[color:var(--accent)]"
        style={{ width: `${playedPercent * 100}%` }}
      />

      {/* Comment markers */}
      {groupedMarkers.map((marker) => {
        const isResolved = marker.comment.resolved;
        const isActive = Math.abs(displayTime - marker.comment.timestampSeconds) < 1.5;
        return (
          <button
            key={marker.comment._id}
            type="button"
            className={cn(
              "absolute top-1/2 z-10 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#1a1a1a]",
              // Brand colours: open notes in green, resolved ones in cream.
              isResolved ? "bg-[#f0f0e8]" : "bg-[#7cb87c]",
              isActive && "ring-2 ring-white/60",
            )}
            style={{ left: `${marker.position}%` }}
            onPointerDown={(e) => {
              e.stopPropagation();
            }}
            onClick={(e) => {
              e.stopPropagation();
              applyTime(marker.comment.timestampSeconds);
              onMarkerClick?.(marker.comment);
              showControls();
            }}
            aria-label={`Jump to comment at ${formatTimestamp(marker.comment.timestampSeconds)}`}
            title={`Comment at ${formatTimestamp(marker.comment.timestampSeconds)}`}
          />
        );
      })}

      {/* Scrubber */}
      <div
        className="absolute top-1/2 z-20 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/30 bg-white shadow"
        style={{ left: `${playedPercent * 100}%` }}
      />
    </div>
  );
}

type QualityMenuProps = Pick<
  PlayerControlsProps,
  "playback" | "source" | "qualityOptionsConfig" | "selectedQualityId" | "onSelectQuality"
>;

function QualityMenu({
  playback,
  source,
  qualityOptionsConfig,
  selectedQualityId,
  onSelectQuality,
}: QualityMenuProps) {
  const { showControls } = playback;
  const { isHls, quality } = source;
  const {
    options: qualityOptions,
    selectedLevel: selectedQualityLevel,
    selectLevel: applyQualityLevel,
    menuOpen: qualityMenuOpen,
    setMenuOpen: setQualityMenuOpen,
  } = quality;
  const hasExternalQualityOptions = Boolean(
    qualityOptionsConfig && qualityOptionsConfig.length > 0,
  );
  const qualityLabel = useMemo(() => {
    if (hasExternalQualityOptions) {
      return (
        qualityOptionsConfig?.find((option) => option.id === selectedQualityId)?.label ?? "Quality"
      );
    }
    if (!isHls) return "Original";
    if (selectedQualityLevel === AUTO_QUALITY_LEVEL) return "Auto";
    return qualityOptions.find((option) => option.level === selectedQualityLevel)?.label ?? "Auto";
  }, [
    hasExternalQualityOptions,
    isHls,
    qualityOptions,
    qualityOptionsConfig,
    selectedQualityId,
    selectedQualityLevel,
  ]);
  const hasManualQualityOptions = isHls && qualityOptions.length > 0;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          showControls();
          setQualityMenuOpen((c) => !c);
        }}
        className="inline-flex h-9 min-w-[108px] items-center justify-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 text-xs font-medium text-white/95 transition hover:border-white/25 hover:bg-white/15"
        aria-label={`Quality ${qualityLabel}`}
        title="Quality settings"
      >
        <Settings2 className="h-3.5 w-3.5" />
        {qualityLabel}
        <ChevronDown className="h-3.5 w-3.5" />
      </button>

      {qualityMenuOpen && (
        <div
          className="absolute right-0 bottom-11 z-30 min-w-[170px] rounded-lg border border-white/10 bg-black/90 p-1.5 text-sm text-white shadow-2xl backdrop-blur"
          onClick={(e) => e.stopPropagation()}
        >
          {hasExternalQualityOptions ? (
            <>
              {qualityOptionsConfig?.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => {
                    if (option.disabled) return;
                    onSelectQuality?.(option.id);
                    setQualityMenuOpen(false);
                    showControls();
                  }}
                  disabled={option.disabled}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-white/95 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span>{option.label}</span>
                  {selectedQualityId === option.id && <Check className="h-4 w-4" />}
                </button>
              ))}
            </>
          ) : hasManualQualityOptions ? (
            <>
              <button
                type="button"
                onClick={() => applyQualityLevel(AUTO_QUALITY_LEVEL)}
                className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-white/95 transition hover:bg-white/10"
              >
                <span>Auto</span>
                {selectedQualityLevel === AUTO_QUALITY_LEVEL && <Check className="h-4 w-4" />}
              </button>
              {qualityOptions.map((option) => (
                <button
                  key={option.level}
                  type="button"
                  onClick={() => applyQualityLevel(option.level)}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-white/95 transition hover:bg-white/10"
                >
                  <span>{option.label}</span>
                  {selectedQualityLevel === option.level && <Check className="h-4 w-4" />}
                </button>
              ))}
            </>
          ) : (
            <div className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-white/85">
              <span>{isHls ? "Auto (browser)" : "Original source"}</span>
              <Check className="h-4 w-4" />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The timeline and the buttons, shown over the video frame or below it. */
export function PlayerControls({
  playback,
  source,
  comments,
  onMarkerClick,
  qualityOptionsConfig,
  selectedQualityId,
  onSelectQuality,
  canDownload,
  isDownloading,
  onDownload,
  theaterMode,
  onToggleTheater,
  isFullscreen,
  onToggleFullscreen,
}: PlayerControlsProps) {
  const {
    duration,
    displayTime,
    isPlaying,
    volume,
    isMuted,
    playbackRate,
    togglePlay,
    toggleMute,
    setVideoVolume,
    seekBy,
    cyclePlaybackRate,
  } = playback;

  return (
    <>
      <Timeline playback={playback} comments={comments} onMarkerClick={onMarkerClick} />

      {/* Control row */}
      <div className="flex flex-wrap items-center gap-2 text-white">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            togglePlay();
          }}
          className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-white/10 transition hover:border-white/25 hover:bg-white/20"
          aria-label={isPlaying ? "Pause" : "Play"}
          title={isPlaying ? "Pause (Space)" : "Play (Space)"}
          aria-keyshortcuts="Space"
        >
          {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" />}
        </button>

        <div className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2 py-1 sm:flex">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              toggleMute();
            }}
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-white/90 transition hover:bg-white/10"
            aria-label={isMuted ? "Unmute" : "Mute"}
          >
            {isMuted || volume === 0 ? (
              <VolumeX className="h-4 w-4" />
            ) : (
              <Volume2 className="h-4 w-4" />
            )}
          </button>
          <input
            aria-label="Volume"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={isMuted ? 0 : volume}
            onChange={(e) => {
              e.stopPropagation();
              setVideoVolume(Number(e.target.value));
            }}
            className="h-1 w-24 cursor-pointer accent-[color:var(--accent)]"
          />
        </div>

        <div className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs text-white/90">
          <span className="font-mono">
            {formatDuration(displayTime)} / {formatDuration(duration || 0)}
          </span>
        </div>

        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              seekBy(-10);
            }}
            className="hidden h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-white/5 transition hover:border-white/25 hover:bg-white/15 sm:inline-flex"
            aria-label="Rewind 10 seconds"
            title="Rewind 10 seconds"
          >
            <RotateCcw className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              seekBy(10);
            }}
            className="hidden h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-white/5 transition hover:border-white/25 hover:bg-white/15 sm:inline-flex"
            aria-label="Forward 10 seconds"
            title="Forward 10 seconds"
          >
            <RotateCw className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              cyclePlaybackRate();
            }}
            className="inline-flex h-9 min-w-[56px] items-center justify-center rounded-full border border-white/10 bg-white/5 px-3 text-xs font-medium text-white/95 transition hover:border-white/25 hover:bg-white/15"
            aria-label={`Playback speed ${playbackRate}x`}
            title="Change playback speed"
          >
            {playbackRate}x
          </button>

          <QualityMenu
            playback={playback}
            source={source}
            qualityOptionsConfig={qualityOptionsConfig}
            selectedQualityId={selectedQualityId}
            onSelectQuality={onSelectQuality}
          />

          {canDownload && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDownload();
              }}
              disabled={isDownloading}
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3 text-xs font-medium text-white transition hover:border-white/25 hover:bg-white/20 disabled:opacity-60 sm:px-3"
              aria-label="Download video"
              title="Download video"
            >
              <Download className="h-3.5 w-3.5 flex-shrink-0" />
              <span className="hidden sm:inline">
                {isDownloading ? "Preparing..." : "Download"}
              </span>
            </button>
          )}

          {onToggleTheater && (
            <button
              type="button"
              onClick={onToggleTheater}
              aria-label={theaterMode ? "Exit theater mode" : "Enter theater mode"}
              aria-pressed={theaterMode}
              title={theaterMode ? "Exit theater mode" : "Theater mode"}
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-white/10 transition hover:border-white/25 hover:bg-white/20"
            >
              <RectangleHorizontal className="h-4 w-4" aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleFullscreen();
            }}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-white/10 transition hover:border-white/25 hover:bg-white/20"
            aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
            title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </>
  );
}
