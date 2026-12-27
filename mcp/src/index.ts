import { loadConfig } from "./config";
import { ConvexClient } from "./convex";
import { FrameExtractor } from "./frames";
import { createHandler } from "./http";
import { RateLimiter } from "./ratelimit";
import { TokenCache } from "./tokens";

let config;
try {
  config = loadConfig();
} catch (error) {
  console.error(`cutroom-mcp: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}

const tokens = new TokenCache({ siteUrl: config.convexSiteUrl });
const handler = createHandler({
  config,
  tokens,
  convex: new ConvexClient({ url: config.convexUrl, tokens }),
  frames: new FrameExtractor({
    ffmpegPath: config.ffmpegPath,
    concurrency: config.ffmpegConcurrency,
    timeoutMs: config.ffmpegTimeoutMs,
    maxBytes: config.maxFrameBytes,
  }),
  limiter: new RateLimiter(config.rateLimitPerMinute),
  signInFailures: new RateLimiter(config.signInFailuresPerMinute),
});

const server = Bun.serve({
  port: config.port,
  // Reading a frame can take up to FFMPEG_TIMEOUT_MS; don't cut the request off first.
  idleTimeout: 120,
  fetch: handler,
});

console.log(
  JSON.stringify({
    level: "info",
    msg: "cutroom-mcp listening",
    port: server.port,
    convex: config.convexUrl,
  }),
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void server.stop().then(() => process.exit(0));
  });
}
