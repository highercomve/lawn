import { useEffect, useEffectEvent, useState } from "react";
import { useAction } from "convex/react";
import { api } from "@convex/_generated/api";
import type { VideoPlaybackIssue } from "@/components/video-player/VideoPlayer";
import {
  selectDashboardPlaybackUrl,
  shouldRequestDashboardOriginalPlayback,
  type DashboardPlaybackSource,
} from "@/lib/dashboardPlaybackSource";
import { getReviewPlaybackId } from "@/lib/muxPlayback";
import { usePlaybackSession } from "@/lib/usePlaybackSession";
import type { VideoDetails } from "./-video.data";

const MAX_AUTOMATIC_ORIGINAL_PLAYBACK_ATTEMPTS = 2;

/**
 * Chooses between the 720p review stream and the original file, and recovers
 * when one of them stops playing. The state belongs to one video: mount it with
 * the video as the key.
 */
export function useStagePlayback(video: VideoDetails) {
  const getPlaybackSession = useAction(api.videoActions.getPlaybackSession);
  const getOriginalPlaybackUrl = useAction(api.videoActions.getOriginalPlaybackUrl);

  const [preferredSource, setPreferredSource] = useState<DashboardPlaybackSource>("mux720");
  const [resume, setResume] = useState<{ currentTime: number; wasPlaying: boolean } | null>(null);
  /** Why the original stopped playing, until a fresh URL for it arrives. */
  const [originalIssue, setOriginalIssue] = useState<VideoPlaybackIssue["type"] | null>(null);
  const [originalAttempt, setOriginalAttempt] = useState(0);
  const [originalAnswer, setOriginalAnswer] = useState<{
    attempt: number;
    url: string | null;
  } | null>(null);

  const isReady = video.status === "ready";
  const review = usePlaybackSession({
    scopeKey: video._id,
    playbackId: isReady ? getReviewPlaybackId(video) : null,
    loadSession: () => getPlaybackSession({ videoId: video._id }),
  });
  const reviewUrl = review.source?.url ?? null;

  const wantsOriginal = shouldRequestDashboardOriginalPlayback({
    preferredSource,
    videoStatus: video.status,
    hasOriginalFile: Boolean(video.s3Key),
  });
  const hasOriginalAnswer = originalAnswer?.attempt === originalAttempt;
  const originalUrl = hasOriginalAnswer ? originalAnswer.url : null;
  const isLoadingOriginal = wantsOriginal && !hasOriginalAnswer;
  const originalLoadFailed = wantsOriginal && hasOriginalAnswer && originalUrl === null;

  const requestOriginal = useEffectEvent(() => getOriginalPlaybackUrl({ videoId: video._id }));
  useEffect(() => {
    if (!isLoadingOriginal) return;
    let cancelled = false;
    requestOriginal().then(
      ({ url }) => {
        if (cancelled) return;
        setOriginalAnswer({ attempt: originalAttempt, url });
        setOriginalIssue(null);
      },
      () => {
        if (!cancelled) setOriginalAnswer({ attempt: originalAttempt, url: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [isLoadingOriginal, originalAttempt]);

  const activeUrl = selectDashboardPlaybackUrl({
    preferredSource,
    muxPlaybackReady: isReady && getReviewPlaybackId(video) !== null,
    muxUrl: reviewUrl,
    originalUrl: originalIssue ? null : originalUrl,
  });
  const activeSource: DashboardPlaybackSource =
    activeUrl !== null && activeUrl === reviewUrl ? "mux720" : "original";

  const requestFreshOriginal = () => {
    setOriginalIssue(null);
    setOriginalAttempt((attempt) => attempt + 1);
  };

  const selectSource = (source: string) => {
    if (source === "original") {
      if (isLoadingOriginal) return;
      requestFreshOriginal();
      setPreferredSource("original");
    } else if (source === "mux720") {
      if (review.error) review.retry();
      setPreferredSource("mux720");
    }
  };

  const reportIssue = (issue: VideoPlaybackIssue) => {
    if (activeSource === "mux720" && review.isLoading) return;
    setResume({ currentTime: issue.currentTime, wasPlaying: issue.wasPlaying });
    if (activeSource === "mux720") {
      review.reportIssue();
      return;
    }

    setOriginalIssue(issue.type);
    setPreferredSource("mux720");
    if (!reviewUrl && originalAttempt < MAX_AUTOMATIC_ORIGINAL_PLAYBACK_ATTEMPTS) {
      setOriginalAttempt(originalAttempt + 1);
    }
  };

  return {
    activeUrl,
    activeSource,
    preferredSource,
    resume,
    review,
    original: {
      isLoading: isLoadingOriginal,
      loadFailed: originalLoadFailed,
      issue: originalIssue,
    },
    selectSource,
    reportIssue,
  };
}
