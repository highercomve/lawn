import {
  buildMuxPlaybackHlsUrl,
  buildMuxPlaybackPosterUrl,
  isBucketPlaybackId,
} from "@/lib/muxPlayback";

/** A failed repair request is sent again this many times in total. */
export const MAX_REPAIR_ATTEMPTS = 3;

/**
 * How much must play after an automatic repair before another one may run.
 * hls.js reports a missing segment while it buffers ahead, within a few seconds
 * of attaching, so a stream that is really broken never gets this far.
 */
export const PLAYED_SECONDS_BEFORE_NEXT_REPAIR = 10;

/** What is being played, for whom: an answer for another target is ignored. */
export type PlaybackTarget = {
  /** The video, public id or share grant the session is requested for. */
  scopeKey: string;
  playbackId: string;
};

export type PlaybackUrls = {
  url: string;
  posterUrl: string;
};

/** `revision` changes with every new session, so the player reloads even if the URL is equal. */
export type PlaybackSource = PlaybackUrls & { revision: number };

type SessionRequest = {
  id: number;
  attempt: number;
  isRepair: boolean;
};

export type PlaybackSessionState = {
  target: PlaybackTarget | null;
  source: PlaybackSource | null;
  /** The session request in flight, or waiting for its delay. */
  request: SessionRequest | null;
  error: "session" | "stream" | null;
  /** A repair already ran; see PLAYED_SECONDS_BEFORE_NEXT_REPAIR. */
  repaired: boolean;
};

export type PlaybackSessionAction =
  | { type: "retarget"; target: PlaybackTarget | null }
  | { type: "loaded"; target: PlaybackTarget; requestId: number; urls: PlaybackUrls }
  | { type: "failed"; target: PlaybackTarget; requestId: number }
  | { type: "issue"; playedSeconds: number }
  | { type: "retry" };

export function isSamePlaybackTarget(a: PlaybackTarget | null, b: PlaybackTarget | null) {
  return a?.scopeKey === b?.scopeKey && a?.playbackId === b?.playbackId;
}

export function createPlaybackSessionState(target: PlaybackTarget | null): PlaybackSessionState {
  const state = { target, source: null, request: null, error: null, repaired: false };
  if (!target) return state;
  // Bucket files are only readable through signed URLs, which need a session.
  if (isBucketPlaybackId(target.playbackId)) {
    return { ...state, request: { id: 1, attempt: 1, isRepair: false } };
  }
  return {
    ...state,
    source: {
      url: buildMuxPlaybackHlsUrl(target.playbackId),
      posterUrl: buildMuxPlaybackPosterUrl(target.playbackId),
      revision: 0,
    },
  };
}

export function getRepairDelayMs(attempt: number) {
  return (attempt - 1) * 1_000;
}

function startRepair(state: PlaybackSessionState): PlaybackSessionState {
  return {
    ...state,
    request: { id: (state.source?.revision ?? 0) + 1, attempt: 1, isRepair: true },
    error: null,
    repaired: true,
  };
}

export function playbackSessionReducer(
  state: PlaybackSessionState,
  action: PlaybackSessionAction,
): PlaybackSessionState {
  switch (action.type) {
    case "retarget":
      return isSamePlaybackTarget(state.target, action.target)
        ? state
        : createPlaybackSessionState(action.target);

    case "loaded":
    case "failed": {
      const { request } = state;
      if (request?.id !== action.requestId || !isSamePlaybackTarget(state.target, action.target)) {
        return state;
      }
      if (action.type === "loaded") {
        return {
          ...state,
          source: { ...action.urls, revision: request.id },
          request: null,
          error: null,
        };
      }
      if (request.isRepair && request.attempt < MAX_REPAIR_ATTEMPTS) {
        return {
          ...state,
          request: { ...request, id: request.id + 1, attempt: request.attempt + 1 },
        };
      }
      return { ...state, request: null, error: "session" };
    }

    case "issue":
      if (!state.source || state.request) return state;
      return state.repaired && action.playedSeconds < PLAYED_SECONDS_BEFORE_NEXT_REPAIR
        ? { ...state, error: "stream" }
        : startRepair(state);

    case "retry":
      return !state.target || state.request ? state : startRepair(state);
  }
}
