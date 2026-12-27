export const VIDEO_FREEZE_GRACE_MS = 8_000;
const CHECK_INTERVAL_MS = 500;

export type VideoPlaybackHealthState = {
  lastMediaTime: number | null;
  lastPresentedFrames: number | null;
  frozenSinceMs: number | null;
  hasSeenPresentedFrame: boolean;
  monitoringComplete: boolean;
};

export type VideoPlaybackObservation = {
  nowMs: number;
  mediaTime: number;
  presentedFrames: number;
  playing: boolean;
  seeking: boolean;
  buffering: boolean;
  visible: boolean;
};

export function createVideoPlaybackHealthState(): VideoPlaybackHealthState {
  return {
    lastMediaTime: null,
    lastPresentedFrames: null,
    frozenSinceMs: null,
    hasSeenPresentedFrame: false,
    monitoringComplete: false,
  };
}

export function resetVideoPlaybackHealthWindow(
  state: VideoPlaybackHealthState,
  mediaTime: number | null = null,
  presentedFrames: number | null = null,
) {
  return {
    lastMediaTime: mediaTime,
    lastPresentedFrames: presentedFrames,
    frozenSinceMs: null,
    hasSeenPresentedFrame: state.hasSeenPresentedFrame,
    monitoringComplete: state.monitoringComplete,
  };
}

export function observeVideoPlayback(
  state: VideoPlaybackHealthState,
  observation: VideoPlaybackObservation,
  freezeGraceMs = VIDEO_FREEZE_GRACE_MS,
) {
  const baseline = {
    lastMediaTime: observation.mediaTime,
    lastPresentedFrames: observation.presentedFrames,
  };

  if (
    state.monitoringComplete ||
    !observation.visible ||
    !observation.playing ||
    observation.seeking ||
    observation.buffering
  ) {
    return {
      state: {
        ...state,
        ...baseline,
        frozenSinceMs: null,
      },
      issueDetected: false,
    };
  }

  if (state.lastMediaTime === null || state.lastPresentedFrames === null) {
    return {
      state: {
        ...state,
        ...baseline,
        hasSeenPresentedFrame: state.hasSeenPresentedFrame || observation.presentedFrames > 0,
        monitoringComplete: state.monitoringComplete || observation.presentedFrames > 1,
      },
      issueDetected: false,
    };
  }

  const mediaAdvanced = observation.mediaTime > state.lastMediaTime + 0.01;
  const framesAdvanced = observation.presentedFrames > state.lastPresentedFrames;
  const presentedFrameDelta = observation.presentedFrames - state.lastPresentedFrames;
  const monitoringComplete =
    framesAdvanced && mediaAdvanced && (state.hasSeenPresentedFrame || presentedFrameDelta > 1);
  const hasSeenPresentedFrame =
    state.hasSeenPresentedFrame || observation.presentedFrames > state.lastPresentedFrames;
  const frozenSinceMs =
    monitoringComplete || framesAdvanced || !mediaAdvanced
      ? null
      : (state.frozenSinceMs ?? observation.nowMs);
  const issueDetected =
    frozenSinceMs !== null && observation.nowMs - frozenSinceMs >= freezeGraceMs;

  return {
    state: {
      ...state,
      ...baseline,
      frozenSinceMs: issueDetected ? null : frozenSinceMs,
      hasSeenPresentedFrame,
      monitoringComplete,
    },
    issueDetected,
  };
}

/**
 * Calls `onIssue` once if the video's clock runs while its picture stays frozen
 * at the start. Ends by itself then, or once the picture is seen to move.
 * Returns a function that stops it earlier.
 */
export function watchPlayback(video: HTMLVideoElement, onIssue: () => void) {
  if (typeof video.requestVideoFrameCallback !== "function") return () => undefined;

  let health = createVideoPlaybackHealthState();
  let presentedFrames = 0;

  const reset = () => {
    health = resetVideoPlaybackHealthWindow(health, video.currentTime, presentedFrames);
  };
  const handleVisibilityChange = () => {
    if (document.visibilityState === "hidden") reset();
  };
  const recordPresentedFrame: VideoFrameRequestCallback = (_now, metadata) => {
    presentedFrames = metadata.presentedFrames;
    frameCallbackId = video.requestVideoFrameCallback(recordPresentedFrame);
  };
  const check = () => {
    const result = observeVideoPlayback(health, {
      nowMs: performance.now(),
      mediaTime: video.currentTime,
      presentedFrames,
      playing: !video.paused && !video.ended,
      seeking: video.seeking,
      buffering: video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA,
      visible: document.visibilityState === "visible",
    });
    health = result.state;
    if (health.monitoringComplete || result.issueDetected) stop();
    if (result.issueDetected) onIssue();
  };
  const stop = () => {
    video.cancelVideoFrameCallback(frameCallbackId);
    window.clearInterval(intervalId);
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    for (const name of ["pause", "seeking", "seeked"]) video.removeEventListener(name, reset);
  };

  let frameCallbackId = video.requestVideoFrameCallback(recordPresentedFrame);
  const intervalId = window.setInterval(check, CHECK_INTERVAL_MS);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  for (const name of ["pause", "seeking", "seeked"]) video.addEventListener(name, reset);
  return stop;
}
