import assert from "node:assert/strict";
import test from "node:test";

import {
  createVideoPlaybackHealthState,
  observeVideoPlayback,
  watchPlayback,
} from "./videoPlaybackHealth";

const playingSample = {
  mediaTime: 0,
  presentedFrames: 1,
  playing: true,
  seeking: false,
  buffering: false,
  visible: true,
};

test("allows a five-second opening hold before confirming a startup freeze", () => {
  let state = createVideoPlaybackHealthState();
  state = observeVideoPlayback(state, { ...playingSample, nowMs: 0 }).state;
  state = observeVideoPlayback(state, { ...playingSample, nowMs: 500, mediaTime: 0.5 }).state;
  const result = observeVideoPlayback(state, {
    ...playingSample,
    nowMs: 5_500,
    mediaTime: 5.5,
  });

  assert.equal(result.issueDetected, false);
});

test("confirms a startup freeze after eight seconds of media-clock-only progress", () => {
  let state = createVideoPlaybackHealthState();
  state = observeVideoPlayback(state, { ...playingSample, nowMs: 0 }).state;
  state = observeVideoPlayback(state, { ...playingSample, nowMs: 500, mediaTime: 0.5 }).state;
  const result = observeVideoPlayback(state, {
    ...playingSample,
    nowMs: 8_500,
    mediaTime: 8.5,
  });

  assert.equal(result.issueDetected, true);
});

test("healthy frame progress completes startup monitoring before a held frame", () => {
  let state = createVideoPlaybackHealthState();
  state = observeVideoPlayback(state, { ...playingSample, nowMs: 0 }).state;
  const healthy = observeVideoPlayback(state, {
    ...playingSample,
    nowMs: 500,
    mediaTime: 0.5,
    presentedFrames: 2,
  });
  const later = observeVideoPlayback(
    healthy.state,
    { ...playingSample, nowMs: 30_000, mediaTime: 30, presentedFrames: 2 },
    2_500,
  );

  assert.equal(healthy.state.monitoringComplete, true);
  assert.equal(later.issueDetected, false);
});

test("does not confirm a freeze without future buffered data", () => {
  let state = createVideoPlaybackHealthState();
  state = observeVideoPlayback(state, { ...playingSample, nowMs: 0 }).state;
  const result = observeVideoPlayback(state, {
    ...playingSample,
    nowMs: 10_000,
    mediaTime: 10,
    playing: true,
    buffering: true,
  });

  assert.equal(result.issueDetected, false);
  assert.equal(result.state.frozenSinceMs, null);
});

test("seeking and pausing reset the freeze window", () => {
  let state = createVideoPlaybackHealthState();
  state = observeVideoPlayback(state, { ...playingSample, nowMs: 0 }).state;
  state = observeVideoPlayback(state, { ...playingSample, nowMs: 500, mediaTime: 0.5 }).state;
  state = observeVideoPlayback(state, {
    ...playingSample,
    nowMs: 2_000,
    mediaTime: 10,
    seeking: true,
  }).state;
  const paused = observeVideoPlayback(state, {
    ...playingSample,
    nowMs: 5_000,
    mediaTime: 10,
    playing: false,
  });

  assert.equal(paused.issueDetected, false);
  assert.equal(paused.state.frozenSinceMs, null);
});

test("hidden playback resets and gates the startup freeze window", () => {
  let state = createVideoPlaybackHealthState();
  state = observeVideoPlayback(state, { ...playingSample, nowMs: 0 }).state;
  state = observeVideoPlayback(state, { ...playingSample, nowMs: 500, mediaTime: 0.5 }).state;
  const hidden = observeVideoPlayback(state, {
    ...playingSample,
    nowMs: 10_000,
    mediaTime: 10,
    visible: false,
  });
  const visibleAgain = observeVideoPlayback(
    hidden.state,
    { ...playingSample, nowMs: 10_500, mediaTime: 10.5 },
    2_500,
  );

  assert.equal(hidden.issueDetected, false);
  assert.equal(hidden.state.frozenSinceMs, null);
  assert.equal(visibleAgain.issueDetected, false);
});

/** A video whose clock runs with the mocked time, and whose picture moves only when told. */
function fakeVideo() {
  const video = Object.assign(new EventTarget(), {
    currentTime: 0,
    paused: false,
    ended: false,
    seeking: false,
    readyState: 4,
    frame: undefined as VideoFrameRequestCallback | undefined,
    requestVideoFrameCallback(callback: VideoFrameRequestCallback) {
      video.frame = callback;
      return 1;
    },
    cancelVideoFrameCallback() {
      video.frame = undefined;
    },
  });
  return video;
}

function watchFor(run: (video: ReturnType<typeof fakeVideo>, play: (ms: number) => void) => void) {
  const replaced = ["window", "document", "HTMLMediaElement", "performance"].map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  );
  let now = 0;
  let check: (() => void) | undefined;
  const fakes = {
    window: {
      setInterval: (callback: () => void) => {
        check = callback;
        return 1;
      },
      clearInterval: () => {
        check = undefined;
      },
    },
    document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
    HTMLMediaElement: { HAVE_FUTURE_DATA: 3 },
    performance: { now: () => now },
  };
  for (const [name, value] of Object.entries(fakes)) {
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  const video = fakeVideo();
  let issues = 0;
  const stop = watchPlayback(video as unknown as HTMLVideoElement, () => {
    issues += 1;
  });
  try {
    run(video, (ms) => {
      for (const end = now + ms; now < end;) {
        now += 500;
        video.currentTime += 0.5;
        check?.();
      }
    });
    return { issues, watching: check !== undefined };
  } finally {
    stop();
    for (const [name, descriptor] of replaced) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
}

test("watching reports a frozen picture once and ends", () => {
  const { issues, watching } = watchFor((_video, play) => play(30_000));

  assert.equal(issues, 1);
  assert.equal(watching, false);
});

test("watching ends without an issue once the picture moves", () => {
  const { issues, watching } = watchFor((video, play) => {
    play(1_000);
    video.frame?.(0, { presentedFrames: 2 } as VideoFrameCallbackMetadata);
    play(30_000);
  });

  assert.equal(issues, 0);
  assert.equal(watching, false);
});

test("a pause or a seek starts the wait for a frozen picture again", () => {
  for (const name of ["pause", "seeking", "seeked"]) {
    const { issues, watching } = watchFor((video, play) => {
      play(6_000);
      video.dispatchEvent(new Event(name));
      play(6_000);
    });

    assert.equal(issues, 0, name);
    assert.equal(watching, true, name);
  }
});
