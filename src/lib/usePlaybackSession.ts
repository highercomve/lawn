import { useCallback, useEffect, useEffectEvent, useReducer, useRef } from "react";
import { prefetchHlsRuntime } from "@/lib/muxPlayback";
import {
  createPlaybackSessionState,
  getRepairDelayMs,
  isSamePlaybackTarget,
  playbackSessionReducer,
  type PlaybackUrls,
} from "@/lib/playbackSession";

// Playback reports the time about four times a second; a bigger step is a seek.
const MAX_PLAYED_STEP_SECONDS = 2;

/**
 * The review stream of one video: its source, and repairs when the player
 * reports that the source stopped working (signed URLs expire).
 */
export function usePlaybackSession({
  scopeKey,
  playbackId,
  loadSession,
}: {
  scopeKey: string | null | undefined;
  playbackId: string | null;
  loadSession: (scopeKey: string) => Promise<PlaybackUrls>;
}) {
  const target = scopeKey && playbackId ? { scopeKey, playbackId } : null;
  const [state, dispatch] = useReducer(playbackSessionReducer, target, createPlaybackSessionState);
  // Reset during render, so a source never shows for the wrong video.
  if (!isSamePlaybackTarget(state.target, target)) dispatch({ type: "retarget", target });

  const { request, source } = state;
  const requestSession = useEffectEvent(loadSession);
  const playedRef = useRef({ seconds: 0, lastTime: 0 });

  useEffect(() => {
    if (playbackId) prefetchHlsRuntime();
  }, [playbackId]);

  useEffect(() => {
    playedRef.current = { seconds: 0, lastTime: 0 };
  }, [source]);

  useEffect(() => {
    const requestTarget = state.target;
    if (!request || !requestTarget) return;
    const answer = { target: requestTarget, requestId: request.id };
    let cancelled = false;
    const load = async () => {
      try {
        const urls = await requestSession(requestTarget.scopeKey);
        if (!cancelled) dispatch({ type: "loaded", ...answer, urls });
      } catch {
        if (!cancelled) dispatch({ type: "failed", ...answer });
      }
    };

    const delayMs = getRepairDelayMs(request.attempt);
    let timeoutId: number | undefined;
    if (delayMs === 0) void load();
    else timeoutId = window.setTimeout(load, delayMs);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [request, state.target]);

  const reportTime = useCallback((time: number) => {
    const played = playedRef.current;
    const step = time - played.lastTime;
    if (step > 0 && step <= MAX_PLAYED_STEP_SECONDS) played.seconds += step;
    played.lastTime = time;
  }, []);

  const reportIssue = useCallback(
    () => dispatch({ type: "issue", playedSeconds: playedRef.current.seconds }),
    [],
  );
  const retry = useCallback(() => dispatch({ type: "retry" }), []);

  return {
    source,
    isLoading: request !== null,
    error: state.error,
    reportTime,
    reportIssue,
    retry,
  };
}

export type PlaybackSession = ReturnType<typeof usePlaybackSession>;
