import assert from "node:assert/strict";
import test from "node:test";
import {
  createPlaybackSessionState,
  getRepairDelayMs,
  playbackSessionReducer,
  type PlaybackSessionAction,
  type PlaybackSessionState,
  type PlaybackTarget,
} from "./playbackSession";

const bucket: PlaybackTarget = { scopeKey: "grant-a", playbackId: "bucket:review-output/a" };
const mux: PlaybackTarget = { scopeKey: "video-a", playbackId: "playback-a" };
const urls = { url: "https://media.example/a.m3u8", posterUrl: "https://media.example/a.jpg" };

function run(state: PlaybackSessionState, ...actions: PlaybackSessionAction[]) {
  return actions.reduce(playbackSessionReducer, state);
}

/** The answer to whatever request `state` has in flight. */
function answer(state: PlaybackSessionState, type: "loaded" | "failed"): PlaybackSessionState {
  assert.ok(state.target && state.request);
  const reply = { target: state.target, requestId: state.request.id };
  return run(state, type === "loaded" ? { type, ...reply, urls } : { type, ...reply });
}

test("a Mux video plays without waiting for a session", () => {
  const state = createPlaybackSessionState(mux);

  assert.equal(state.request, null);
  assert.deepEqual(state.source, {
    url: "https://stream.mux.com/playback-a.m3u8?max_resolution=720p",
    posterUrl: "https://image.mux.com/playback-a/thumbnail.jpg?time=0",
    revision: 0,
  });
});

test("a bucket video asks for a session before it has a source", () => {
  const state = createPlaybackSessionState(bucket);
  assert.equal(state.source, null);
  assert.ok(state.request);

  const loaded = answer(state, "loaded");
  assert.deepEqual(loaded.source, { ...urls, revision: 1 });
  assert.equal(loaded.request, null);
});

test("there is nothing to play or retry without a playback id", () => {
  const state = createPlaybackSessionState(null);
  assert.equal(state.source, null);
  assert.equal(run(state, { type: "retry" }), state);
  assert.equal(run(state, { type: "issue", playedSeconds: 60 }), state);
});

test("a bucket video that loaded fine is repaired when its signed URLs expire", () => {
  const playing = answer(createPlaybackSessionState(bucket), "loaded");
  const repairing = run(playing, { type: "issue", playedSeconds: 3_600 });

  assert.equal(repairing.error, null);
  assert.ok(repairing.request);
  assert.equal(repairing.source, playing.source, "keeps the old source until the new one is here");

  assert.equal(answer(repairing, "loaded").source?.revision, 2);
});

test("a broken video is repaired once, then shows an error", () => {
  const playing = answer(createPlaybackSessionState(bucket), "loaded");
  const repaired = answer(run(playing, { type: "issue", playedSeconds: 0 }), "loaded");
  const broken = run(repaired, { type: "issue", playedSeconds: 3 });

  assert.equal(broken.error, "stream");
  assert.equal(broken.request, null);
});

test("another automatic repair is allowed after playback has progressed", () => {
  const playing = answer(createPlaybackSessionState(bucket), "loaded");
  const repaired = answer(run(playing, { type: "issue", playedSeconds: 3_600 }), "loaded");

  assert.ok(run(repaired, { type: "issue", playedSeconds: 3_600 }).request);
});

test("a failed first load can be retried", () => {
  const failed = answer(createPlaybackSessionState(bucket), "failed");
  assert.equal(failed.error, "session");
  assert.equal(failed.source, null);
  assert.equal(failed.request, null);

  const retrying = run(failed, { type: "retry" });
  assert.equal(retrying.error, null);
  assert.deepEqual(answer(retrying, "loaded").source, { ...urls, revision: 1 });
});

test("a repair whose request fails is sent three times, waiting longer each time", () => {
  let state = run(createPlaybackSessionState(mux), { type: "issue", playedSeconds: 0 });
  const delays: number[] = [];
  while (state.request) {
    delays.push(getRepairDelayMs(state.request.attempt));
    state = answer(state, "failed");
  }

  assert.deepEqual(delays, [0, 1_000, 2_000]);
  assert.equal(state.error, "session");
});

test("a second issue or retry does not restart a running repair", () => {
  const repairing = run(createPlaybackSessionState(mux), { type: "issue", playedSeconds: 0 });

  assert.equal(run(repairing, { type: "issue", playedSeconds: 0 }, { type: "retry" }), repairing);
});

test("answers for a previous video, version or grant are ignored", () => {
  const first = createPlaybackSessionState(bucket);
  assert.ok(first.request);
  const requestId = first.request.id;

  for (const target of [
    { ...bucket, scopeKey: "grant-b" },
    { ...bucket, playbackId: "bucket:review-output/b" },
  ]) {
    const next = run(first, { type: "retarget", target });
    assert.equal(run(next, { type: "loaded", target: bucket, requestId, urls }), next);
    assert.equal(run(next, { type: "failed", target: bucket, requestId }), next);
  }
});

test("an answer to a request that was replaced is ignored", () => {
  const first = run(createPlaybackSessionState(mux), { type: "issue", playedSeconds: 0 });
  assert.ok(first.request);
  const requestId = first.request.id;
  const second = answer(first, "failed");

  assert.equal(run(second, { type: "loaded", target: mux, requestId, urls }), second);
});

test("changing the target drops the old source, error and repairs", () => {
  const broken = run(
    answer(run(createPlaybackSessionState(mux), { type: "issue", playedSeconds: 0 }), "loaded"),
    { type: "issue", playedSeconds: 0 },
  );
  assert.equal(broken.error, "stream");

  assert.deepEqual(
    run(broken, { type: "retarget", target: bucket }),
    createPlaybackSessionState(bucket),
  );
  assert.equal(run(broken, { type: "retarget", target: { ...mux } }), broken);
});
