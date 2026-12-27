import assert from "node:assert/strict";
import test from "node:test";

import {
  buildMuxPlaybackHlsUrl,
  buildMuxPlaybackPosterUrl,
  getReviewPlaybackId,
  loadHlsRuntime,
} from "./muxPlayback";

test("builds the exact adaptive Mux manifest URL used by the server", () => {
  assert.equal(
    buildMuxPlaybackHlsUrl("playback-a"),
    "https://stream.mux.com/playback-a.m3u8?max_resolution=720p",
  );
  const url = new URL(buildMuxPlaybackHlsUrl("playback-a"));
  assert.equal(url.searchParams.get("max_resolution"), "720p");
  assert.equal(url.searchParams.has("min_resolution"), false);
});

test("builds the public Mux poster URL", () => {
  assert.equal(
    buildMuxPlaybackPosterUrl("playback-a"),
    "https://image.mux.com/playback-a/thumbnail.jpg?time=0",
  );
});

test("a video's bucket files win over its Mux asset", () => {
  const bucketPlayback = { prefix: "review-output/video-a/1" };
  assert.equal(
    getReviewPlaybackId({ bucketPlayback, muxPlaybackId: "playback-a" }),
    "bucket:review-output/video-a/1",
  );
  assert.equal(getReviewPlaybackId({ muxPlaybackId: "playback-a" }), "playback-a");
  assert.equal(getReviewPlaybackId({}), null);
  assert.equal(getReviewPlaybackId(undefined), null);
});

test("does not import the HLS browser runtime during SSR", () => {
  assert.equal(loadHlsRuntime(), null);
});
