import { useEffect, useState, type ReactNode, type Ref } from "react";
import { useAction } from "convex/react";
import { Loader2 } from "lucide-react";
import { api } from "@convex/_generated/api";
import type { FrameDrawing } from "@/components/drawing/useFrameDrawing";
import { Button } from "@/components/ui/button";
import { VideoPlayer, type VideoPlayerHandle } from "@/components/video-player/VideoPlayer";
import { getErrorMessage } from "@/lib/errorMessage";
import type { PlaybackClock } from "@/lib/playbackClock";
import { useStagePlayback } from "./-useStagePlayback";
import type { VideoDetails } from "./-video.data";

const REVIEW_STREAM_ERROR = "The review stream could not be loaded.";
const MUX_STATUS_POLL_MS = 10_000;

type StagePlayback = ReturnType<typeof useStagePlayback>;

/** Asks for the Mux status while a video processes, in case its webhook is late. */
function usePollMuxStatus(video: VideoDetails) {
  const checkMuxAssetStatus = useAction(api.videoActions.checkMuxAssetStatus);
  const videoId = video._id;
  const enabled = video.status === "processing" && Boolean(video.muxAssetId);

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let timeoutId: number | undefined;

    const pollMuxStatus = async () => {
      try {
        await checkMuxAssetStatus({ videoId });
      } catch (error) {
        console.warn("Failed to check Mux asset status", error);
      }

      if (!cancelled) {
        timeoutId = window.setTimeout(pollMuxStatus, MUX_STATUS_POLL_MS);
      }
    };

    void pollMuxStatus();

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [checkMuxAssetStatus, enabled, videoId]);
}

function Notice({
  urgent = false,
  action,
  children,
}: {
  urgent?: boolean;
  action?: { label: string; onClick: () => void } | false;
  children: ReactNode;
}) {
  return (
    <div
      className="flex flex-shrink-0 items-center justify-between gap-3 bg-[#2a2114] px-4 py-2 text-sm text-[#fff1d5]"
      role={urgent ? "alert" : "status"}
      aria-live={urgent ? "assertive" : "polite"}
      aria-atomic="true"
    >
      {children}
      {action ? (
        <Button variant="outline" size="sm" onClick={action.onClick}>
          {action.label}
        </Button>
      ) : null}
    </div>
  );
}

function StageNotices({ playback, status }: { playback: StagePlayback; status: string }) {
  const { activeUrl, activeSource, review, original } = playback;
  const retryOriginal = {
    label: "Retry Original",
    onClick: () => playback.selectSource("original"),
  };

  return (
    <>
      {status === "processing" && activeUrl ? (
        <div className="flex flex-shrink-0 items-center gap-2 bg-[#171c17] px-4 py-2 text-sm text-[#e7ede4]">
          <span className="inline-flex h-2.5 w-2.5 animate-pulse rounded-full bg-[#7cb87c]" />
          <span className="font-semibold">Original playback active.</span>
          <span className="text-[#aeb9ac]">720p stream is still encoding.</span>
        </div>
      ) : null}

      {original.loadFailed ? (
        <Notice urgent action={retryOriginal}>
          <span>Original playback could not be prepared.</span>
        </Notice>
      ) : original.issue ? (
        <Notice action={!review.source && !original.isLoading && retryOriginal}>
          <span className="flex items-center gap-2">
            <span className="inline-flex h-2.5 w-2.5 rounded-full bg-[#f0b45d]" />
            <span className="font-semibold">
              {original.issue === "frozen-video"
                ? "Original playback stalled."
                : "Original playback was unavailable."}
            </span>
            <span className="text-[#d8c6a8]">
              {review.source
                ? "Switched to 720p."
                : original.isLoading
                  ? "Refreshing Original…"
                  : review.error
                    ? "720p needs another try."
                    : "Preparing 720p…"}
            </span>
          </span>
        </Notice>
      ) : null}

      {activeSource === "mux720" && (review.isLoading || review.error) ? (
        <Notice action={!review.isLoading && { label: "Retry", onClick: review.retry }}>
          <span>{review.isLoading ? "Repairing 720p playback…" : REVIEW_STREAM_ERROR}</span>
        </Notice>
      ) : null}
    </>
  );
}

function ProcessingFailed({
  video,
  canEdit,
  hasOtherVersions,
}: {
  video: VideoDetails;
  canEdit: boolean;
  hasOtherVersions: boolean;
}) {
  const retryFailedProcessing = useAction(api.videoActions.markUploadComplete);
  const [isRetrying, setIsRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  const handleRetry = async () => {
    setIsRetrying(true);
    setRetryError(null);
    try {
      await retryFailedProcessing({ videoId: video._id });
    } catch (error) {
      setRetryError(getErrorMessage(error, "Processing couldn't start. Try again."));
    } finally {
      setIsRetrying(false);
    }
  };

  return (
    <div className="flex max-w-md flex-col items-center gap-3 px-6">
      <p className="font-bold text-[#f87171]">Processing failed</p>
      {video.uploadError && <p className="text-sm text-white/60">{video.uploadError}</p>}
      {video.isLatestVersion && hasOtherVersions && (
        <p className="text-sm text-white/60">
          Previous versions are still available from the version menu.
        </p>
      )}
      {canEdit && video.s3Key && (
        <Button variant="outline" onClick={() => void handleRetry()} disabled={isRetrying}>
          {isRetrying && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          Retry processing
        </Button>
      )}
      {retryError && <p className="text-sm text-[#f87171]">{retryError}</p>}
    </div>
  );
}

/** What fills the stage while there is nothing to play. */
function StagePlaceholder({
  playback,
  video,
  canEdit,
  hasOtherVersions,
}: {
  playback: StagePlayback;
  video: VideoDetails;
  canEdit: boolean;
  hasOtherVersions: boolean;
}) {
  const { review, original } = playback;

  if (video.status === "failed") {
    return (
      <div className="text-center">
        <ProcessingFailed video={video} canEdit={canEdit} hasOtherVersions={hasOtherVersions} />
      </div>
    );
  }

  if (video.status === "ready" || original.issue) {
    return (
      <div className="flex flex-col items-center gap-3 text-white">
        {review.error ? (
          <>
            <p className="text-sm font-medium text-white/85">{REVIEW_STREAM_ERROR}</p>
            <Button variant="primary" onClick={review.retry}>
              Retry 720p
            </Button>
          </>
        ) : (
          <>
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/20 border-t-white/80" />
            <p className="text-sm font-medium text-white/85">
              {review.isLoading ? "Loading 720p stream..." : "Preparing stream..."}
            </p>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="text-center">
      <p className="text-white/60">
        {video.status === "uploading"
          ? "Uploading..."
          : (video.uploadError ??
            (original.isLoading ? "Preparing original playback..." : "Processing video..."))}
      </p>
    </div>
  );
}

/** The player of one video and everything that keeps it playing. */
export function VideoStage({
  video,
  comments,
  clock,
  playerRef,
  canEdit,
  hasOtherVersions,
  theaterMode,
  onToggleTheater,
  onMarkerClick,
  onError,
  drawing,
  startTime,
}: {
  video: VideoDetails;
  comments: Array<{ _id: string; timestampSeconds: number; resolved: boolean }>;
  clock: PlaybackClock;
  playerRef: Ref<VideoPlayerHandle>;
  canEdit: boolean;
  hasOtherVersions: boolean;
  theaterMode: boolean;
  onToggleTheater: () => void;
  onMarkerClick: (comment: { _id: string }) => void;
  onError: (message: string) => void;
  drawing: FrameDrawing;
  /** Where the video starts. Once the player is there, changes don't move it. */
  startTime?: number;
}) {
  const getDownloadUrl = useAction(api.videoActions.getDownloadUrl);
  const playback = useStagePlayback(video);
  const { activeUrl, activeSource, review, original } = playback;
  usePollMuxStatus(video);
  const startPlaying = drawing.start?.playing;
  const [start, setStart] = useState({ time: startTime, playing: startPlaying });
  if (!activeUrl && (start.time !== startTime || start.playing !== startPlaying)) {
    setStart({ time: startTime, playing: startPlaying });
  }

  const requestDownload = async () => {
    try {
      return await getDownloadUrl({ videoId: video._id });
    } catch (error) {
      onError(getErrorMessage(error, "Couldn't prepare the download. Try again."));
      return null;
    }
  };

  const handleTimeUpdate = (time: number) => {
    clock.set(time);
    review.reportTime(time);
    drawing.onTime(time);
  };

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-black">
      <StageNotices playback={playback} status={video.status} />

      {activeUrl ? (
        <VideoPlayer
          ref={playerRef}
          src={activeUrl}
          sourceRevision={activeSource === "mux720" ? (review.source?.revision ?? 0) : 0}
          initialTime={start.time}
          initialPlay={start.playing}
          poster={review.source?.posterUrl ?? video.thumbnailUrl}
          comments={comments}
          overlay={drawing.overlay}
          onTimeUpdate={handleTimeUpdate}
          onMarkerClick={onMarkerClick}
          allowDownload={video.status === "ready"}
          downloadFilename={`${video.title}.mp4`}
          onRequestDownload={requestDownload}
          controlsBelow
          editorControls
          theaterMode={theaterMode}
          onToggleTheater={onToggleTheater}
          qualityOptionsConfig={[
            {
              id: "mux720",
              label: review.source ? "720p" : "720p (encoding...)",
              disabled: !review.source,
            },
            {
              id: "original",
              label:
                playback.preferredSource === "original" && original.isLoading
                  ? "Original (preparing...)"
                  : "Original",
              disabled: !video.s3Key || video.status === "uploading" || original.isLoading,
            },
          ]}
          selectedQualityId={activeSource}
          onSelectQuality={playback.selectSource}
          onPlaybackIssue={(issue) => {
            // Another player may take over: it goes on here, unless a note is chosen first.
            drawing.startAt(issue.currentTime, issue.wasPlaying);
            playback.reportIssue(issue);
          }}
        />
      ) : (
        <div className="flex flex-1 items-center justify-center">
          <StagePlaceholder
            playback={playback}
            video={video}
            canEdit={canEdit}
            hasOtherVersions={hasOtherVersions}
          />
        </div>
      )}
    </div>
  );
}
