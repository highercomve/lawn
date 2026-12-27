import { BusyError, ToolError } from "./errors";

export const MAX_FRAME_WIDTH = 1280;

export type FrameOptions = {
  ffmpegPath: string;
  /** How many ffmpeg processes may run at once. */
  concurrency: number;
  /** For one ffmpeg run, and for the wait before it. */
  timeoutMs: number;
  /** A frame larger than this is dropped rather than returned. */
  maxBytes: number;
  /** Replaceable in tests. */
  run?: RunFfmpeg;
};

export type RunFfmpeg = (
  args: string[],
  limits: { timeoutMs: number; maxBytes: number },
) => Promise<{
  stdout: Uint8Array;
  exitCode: number;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
}>;

/**
 * Only http(s) URLs with no credentials ever reach ffmpeg. The URLs come from
 * cutroom's own playback and download actions, never from tool arguments, so
 * an agent can't point ffmpeg at an internal address or a local file.
 */
export function assertMediaUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ToolError("cutroom returned a media link that isn't a valid URL.");
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
    throw new ToolError("cutroom returned a media link this server won't open.");
  }
  return url.toString();
}

export function ffmpegArgs(mediaUrl: string, seconds: number, timeoutMs: number) {
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    // Playlists may reference other files; only let them reach http(s).
    "-protocol_whitelist",
    "http,https,tcp,tls,crypto",
    // Give up on a stalled connection instead of hanging until the timeout.
    "-rw_timeout",
    String(Math.min(timeoutMs, 20_000) * 1000),
    // Seeking before -i jumps straight to the right place without reading the file.
    "-ss",
    seconds.toFixed(3),
    "-i",
    mediaUrl,
    "-frames:v",
    "1",
    "-an",
    "-sn",
    "-vf",
    `scale='min(${MAX_FRAME_WIDTH},iw)':-2`,
    "-q:v",
    "4",
    "-f",
    "image2pipe",
    "-c:v",
    "mjpeg",
    "pipe:1",
  ];
}

const MAX_STDERR_BYTES = 16 * 1024;

/** Strips anything that looks like a URL: ffmpeg echoes them, and they carry signatures. */
function redact(text: string) {
  return text.replace(/\bhttps?:\/\/\S+/g, "<url>").slice(0, 300);
}

/** Reads a stream to its end and keeps the first part, so a chatty process can't fill memory. */
async function readStart(stream: ReadableStream<Uint8Array>, maxBytes: number) {
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for await (const chunk of stream) {
    if (size < maxBytes) {
      text += decoder.decode(chunk.subarray(0, maxBytes - size), { stream: true });
    }
    size += chunk.byteLength;
  }
  return text;
}

const runWithBun: RunFfmpeg = async (args, limits) => {
  const proc = Bun.spawn(args, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill("SIGKILL");
  }, limits.timeoutMs);

  let truncated = false;
  const chunks: Uint8Array[] = [];
  const stdoutDone = (async () => {
    let size = 0;
    for await (const chunk of proc.stdout) {
      size += chunk.byteLength;
      if (size > limits.maxBytes) {
        truncated = true;
        proc.kill("SIGKILL");
        return;
      }
      chunks.push(chunk);
    }
  })();
  const stderrText = readStart(proc.stderr, MAX_STDERR_BYTES);

  await stdoutDone;
  const exitCode = await proc.exited;
  clearTimeout(timer);
  const stdout = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    stdout.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { stdout, exitCode, stderr: await stderrText, timedOut, truncated };
};

// Several full get_frames calls can wait per ffmpeg process; more are refused.
const WAITING_PER_SLOT = 10;

/** Runs a few tasks at once. The queue behind them is bounded in length and in time. */
class Semaphore {
  private active = 0;
  private readonly waiting = new Set<() => void>();

  constructor(
    private readonly limit: number,
    private readonly maxWaitMs: number,
  ) {}

  private async waitForSlot() {
    if (this.waiting.size >= this.limit * WAITING_PER_SLOT) throw busy();
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.waiting.delete(start);
        reject(busy());
      }, this.maxWaitMs);
      this.waiting.add(start);
    });
  }

  async use<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await this.waitForSlot();
    else this.active++;
    try {
      return await task();
    } finally {
      // Hand the slot straight to the next waiter, or free it.
      const [next] = this.waiting;
      if (next) {
        this.waiting.delete(next);
        next();
      } else {
        this.active--;
      }
    }
  }
}

function busy() {
  return new BusyError(
    "The server is reading too many frames at the moment. Wait a few seconds and try again, with fewer frames if you asked for several.",
  );
}

/** Pulls single JPEG frames out of cutroom media with ffmpeg, a few at a time. */
export class FrameExtractor {
  private readonly slots: Semaphore;
  private readonly run: RunFfmpeg;

  constructor(private readonly options: FrameOptions) {
    this.slots = new Semaphore(options.concurrency, options.timeoutMs);
    this.run = options.run ?? runWithBun;
  }

  async extract(mediaUrl: string, seconds: number): Promise<Uint8Array> {
    const url = assertMediaUrl(mediaUrl);
    const result = await this.slots.use(() =>
      this.run([this.options.ffmpegPath, ...ffmpegArgs(url, seconds, this.options.timeoutMs)], {
        timeoutMs: this.options.timeoutMs,
        maxBytes: this.options.maxBytes,
      }),
    );
    if (result.timedOut) {
      throw new ToolError(
        `Reading the frame at ${seconds.toFixed(1)}s took longer than ${Math.round(this.options.timeoutMs / 1000)}s. Try again, or pick a frame earlier in the video.`,
      );
    }
    if (result.truncated) {
      throw new ToolError("That frame is too large to return.");
    }
    if (result.exitCode !== 0 || result.stdout.byteLength === 0) {
      const detail = redact(result.stderr.trim());
      throw new ToolError(
        `Couldn't read a frame at ${seconds.toFixed(1)}s${detail ? ` (${detail})` : ""}. The time may be past the end of the video; check get_video for its duration.`,
      );
    }
    return result.stdout;
  }
}
