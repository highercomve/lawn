import assert from "node:assert/strict";
import test from "node:test";
import {
  bucketPlaybackSession,
  bucketPosterUrl,
  loadBucketMedia,
} from "../../convex/videoPipeline/bucketDelivery";
import { externalProcessors } from "../../convex/videoPipeline/external";

test("external processors publish HLS and a poster inside the attempt's output folder", async () => {
  const settings = {
    COCONUT_API_KEY: "coconut",
    COCONUT_B2_BUCKET_ID: "bucket",
    COCONUT_B2_KEY_ID: "key",
    COCONUT_B2_APPLICATION_KEY: "secret",
    CHUNKIFY_PROJECT_ACCESS_TOKEN: "chunkify",
    CHUNKIFY_STORAGE_ID: "storage",
    CONVEX_SITE_URL: "https://app.example.test/http",
  };
  const old = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  const fetchOriginal = globalThis.fetch;
  const prefix = "review-output/video/attempt/";
  const calls: { url: string; body: unknown }[] = [];
  const replies = [
    { id: "coconut-job" },
    { status: "job.completed" },
    { data: { id: "chunkify-source" } },
    { data: { id: "chunkify-asset" } },
    {
      data: {
        status: "ready",
        playback_path: prefix + "manifest.m3u8",
        poster: { path: prefix + "poster.jpg" },
      },
    },
  ];
  globalThis.fetch = (async (url, options) => {
    calls.push({ url: String(url), body: options?.body ? JSON.parse(String(options.body)) : null });
    return Response.json(replies.shift());
  }) as typeof fetch;

  try {
    const sourceUrl = "https://storage.example.test/source.mov";
    assert.equal(await externalProcessors.coconut.submit(sourceUrl, prefix), "coconut-job");
    assert.deepEqual(await externalProcessors.coconut.check("coconut-job", prefix), {
      status: "ready",
      output: { prefix, playlistKey: prefix + "hls/master.m3u8", posterKey: prefix + "poster.jpg" },
      duration: undefined,
    });
    assert.equal(await externalProcessors.chunkify.submit(sourceUrl, prefix), "chunkify-asset");
    assert.deepEqual(await externalProcessors.chunkify.check("chunkify-asset", prefix), {
      status: "ready",
      // Chunkify's manifest.m3u8 points at its CDN; the bucket copy is playback.m3u8.
      output: { prefix, playlistKey: prefix + "playback.m3u8", posterKey: prefix + "poster.jpg" },
      duration: undefined,
    });
    assert.deepEqual(
      calls.map(({ url }) => url),
      [
        "https://api.coconut.co/v2/jobs",
        "https://api.coconut.co/v2/jobs/coconut-job",
        "https://api.chunkify.dev/v1/sources",
        "https://api.chunkify.dev/v1/assets",
        "https://api.chunkify.dev/v1/assets/chunkify-asset",
      ],
    );
    assert.deepEqual(calls[3].body, {
      source_id: "chunkify-source",
      storage: { id: "storage" },
      path_template: prefix.slice(0, -1),
      max_resolution: "1080p",
      preview_enabled: false,
      workflow_id: null,
    });
  } finally {
    globalThis.fetch = fetchOriginal;
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("bucket media rejects tampered tokens and encoded path traversal before accessing storage", async () => {
  const site = process.env.CONVEX_SITE_URL;
  const key = process.env.REVIEW_MEDIA_SIGNING_KEY;
  process.env.CONVEX_SITE_URL = "https://app.example.test";
  process.env.REVIEW_MEDIA_SIGNING_KEY = "test-signing-key";
  try {
    const prefix = "review-output/video/attempt/";
    const { url } = bucketPlaybackSession({
      prefix,
      playlistKey: prefix + "master.m3u8",
      posterKey: prefix + "poster.jpg",
    });
    const path = new URL(url).pathname;
    assert.deepEqual(
      await loadBucketMedia(
        path.replace(
          /\.[A-Za-z0-9_-]{43}\//,
          (mac) => "." + (mac[1] === "a" ? "b" : "a") + mac.slice(2),
        ),
      ),
      { status: 403 },
    );
    assert.deepEqual(await loadBucketMedia(path.replace("master.m3u8", "%2e%2e%2fprivate")), {
      status: 403,
    });
  } finally {
    if (site === undefined) delete process.env.CONVEX_SITE_URL;
    else process.env.CONVEX_SITE_URL = site;
    if (key === undefined) delete process.env.REVIEW_MEDIA_SIGNING_KEY;
    else process.env.REVIEW_MEDIA_SIGNING_KEY = key;
  }
});

test("a stored poster link opens only its poster, without expiring", async () => {
  const saved = Object.fromEntries(
    ["CONVEX_SITE_URL", "REVIEW_MEDIA_SIGNING_KEY", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"].map(
      (name) => [name, process.env[name]],
    ),
  );
  process.env.CONVEX_SITE_URL = "https://app.example.test";
  process.env.REVIEW_MEDIA_SIGNING_KEY = "test-signing-key";
  process.env.S3_ACCESS_KEY_ID = "test-access-key";
  process.env.S3_SECRET_ACCESS_KEY = "test-secret-key";
  try {
    const prefix = "review-output/video/attempt/";
    const path = new URL(bucketPosterUrl(prefix + "poster.jpg")).pathname;
    assert.match(path, /^\/review-media\/poster\//);

    const ok = await loadBucketMedia(path);
    assert.equal(ok.status, 307);
    assert.match(String("location" in ok ? ok.location : ""), /poster\.jpg/);

    // Tampered signature.
    const tampered = path.replace(
      /\.([A-Za-z0-9_-])/,
      (_m, c: string) => "." + (c === "a" ? "b" : "a"),
    );
    assert.deepEqual(await loadBucketMedia(tampered), { status: 403 });

    // A valid playback token can't be replayed as a poster link, and a poster
    // link can't be pointed at the playlist.
    const { url } = bucketPlaybackSession({
      prefix,
      playlistKey: prefix + "master.m3u8",
      posterKey: prefix + "poster.jpg",
    });
    const token = new URL(url).pathname.split("/")[2];
    assert.deepEqual(await loadBucketMedia("/review-media/poster/" + token), { status: 403 });
    const playlistAsPoster = new URL(bucketPosterUrl(prefix + "master.m3u8")).pathname;
    assert.deepEqual(await loadBucketMedia(playlistAsPoster), { status: 403 });
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
