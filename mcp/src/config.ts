export type Config = {
  port: number;
  /** Origin of the Convex API, e.g. http://convex-backend:3210. No trailing slash. */
  convexUrl: string;
  /** Where Convex serves HTTP actions (the agent token endpoint). Defaults to <convexUrl>/http. */
  convexSiteUrl: string;
  /** The public origin of this deployment, e.g. https://cutroom.example. Used in links and help text. */
  publicUrl?: string;
  ffmpegPath: string;
  ffmpegConcurrency: number;
  ffmpegTimeoutMs: number;
  maxFrameBytes: number;
  rateLimitPerMinute: number;
  signInFailuresPerMinute: number;
};

function positiveInt(env: Record<string, string | undefined>, name: string, fallback: number) {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got "${raw}".`);
  }
  return value;
}

function origin(env: Record<string, string | undefined>, name: string) {
  const raw = env[name];
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("not http(s)");
    return url.toString().replace(/\/$/, "");
  } catch {
    throw new Error(`${name} must be an http(s) URL, got "${raw}".`);
  }
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const convexUrl = origin(env, "CONVEX_URL");
  if (!convexUrl) throw new Error("Set CONVEX_URL to the Convex API origin.");
  return {
    port: positiveInt(env, "PORT", 3000),
    convexUrl,
    convexSiteUrl: origin(env, "CONVEX_SITE_URL") ?? `${convexUrl}/http`,
    publicUrl: origin(env, "PUBLIC_URL"),
    ffmpegPath: env.FFMPEG_PATH || "ffmpeg",
    ffmpegConcurrency: positiveInt(env, "FFMPEG_CONCURRENCY", 3),
    ffmpegTimeoutMs: positiveInt(env, "FFMPEG_TIMEOUT_MS", 30_000),
    maxFrameBytes: positiveInt(env, "MAX_FRAME_BYTES", 3 * 1024 * 1024),
    rateLimitPerMinute: positiveInt(env, "RATE_LIMIT_PER_MINUTE", 120),
    signInFailuresPerMinute: positiveInt(env, "SIGN_IN_FAILURES_PER_MINUTE", 20),
  };
}
