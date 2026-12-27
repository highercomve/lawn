import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FrameExtractor, ffmpegArgs, assertMediaUrl, type RunFfmpeg } from "./frames";
import { BusyError, ToolError } from "./errors";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const okRun: RunFfmpeg = async () => ({
  stdout: JPEG,
  exitCode: 0,
  stderr: "",
  timedOut: false,
  truncated: false,
});

function extractor(
  run: RunFfmpeg,
  overrides: Partial<ConstructorParameters<typeof FrameExtractor>[0]> = {},
) {
  return new FrameExtractor({
    ffmpegPath: "ffmpeg",
    concurrency: 2,
    timeoutMs: 5000,
    maxBytes: 1024,
    run,
    ...overrides,
  });
}

describe("assertMediaUrl", () => {
  test("accepts http and https", () => {
    expect(assertMediaUrl("https://s3.example/videos/a.mp4?X-Amz-Signature=abc")).toContain(
      "X-Amz-Signature",
    );
    expect(assertMediaUrl("http://127.0.0.1:8080/a.m3u8")).toBe("http://127.0.0.1:8080/a.m3u8");
  });

  test("refuses anything else", () => {
    for (const url of [
      "file:///etc/passwd",
      "ftp://host/a.mp4",
      "concat:a|b",
      "pipe:0",
      "-i",
      "https://user:pass@host/a.mp4",
      "not a url",
      "data:text/plain,hi",
    ]) {
      expect(() => assertMediaUrl(url)).toThrow(ToolError);
    }
  });
});

describe("ffmpegArgs", () => {
  const args = ffmpegArgs("https://s3.example/a.mp4", 12.5, 30_000);

  test("seeks before the input, reads one frame, and limits protocols", () => {
    expect(args.indexOf("-ss")).toBeLessThan(args.indexOf("-i"));
    expect(args[args.indexOf("-ss") + 1]).toBe("12.500");
    expect(args[args.indexOf("-i") + 1]).toBe("https://s3.example/a.mp4");
    expect(args[args.indexOf("-frames:v") + 1]).toBe("1");
    expect(args[args.indexOf("-protocol_whitelist") + 1]).toBe("http,https,tcp,tls,crypto");
    expect(args.at(-1)).toBe("pipe:1");
  });

  test("caps the width at 1280 without upscaling", () => {
    expect(args[args.indexOf("-vf") + 1]).toBe("scale='min(1280,iw)':-2");
  });
});

describe("FrameExtractor", () => {
  test("runs the configured ffmpeg on the URL and returns the JPEG", async () => {
    let seen: string[] = [];
    const frames = extractor(async (args) => {
      seen = args;
      return okRun(args, { timeoutMs: 1, maxBytes: 1 });
    });
    expect(await frames.extract("https://s3.example/a.mp4", 3)).toEqual(JPEG);
    expect(seen[0]).toBe("ffmpeg");
    expect(seen).toContain("https://s3.example/a.mp4");
  });

  test("never runs ffmpeg on a URL it won't open", async () => {
    let ran = false;
    const frames = extractor(async (args, limits) => {
      ran = true;
      return okRun(args, limits);
    });
    await expect(frames.extract("file:///etc/passwd", 1)).rejects.toThrow(ToolError);
    expect(ran).toBe(false);
  });

  test("a timeout says so", async () => {
    const frames = extractor(async () => ({
      stdout: new Uint8Array(),
      exitCode: 137,
      stderr: "",
      timedOut: true,
      truncated: false,
    }));
    await expect(frames.extract("https://s3.example/a.mp4", 90)).rejects.toThrow(
      /took longer than 5s/,
    );
  });

  test("an oversized frame is refused", async () => {
    const frames = extractor(async () => ({
      stdout: new Uint8Array(),
      exitCode: 137,
      stderr: "",
      timedOut: false,
      truncated: true,
    }));
    await expect(frames.extract("https://s3.example/a.mp4", 1)).rejects.toThrow(/too large/);
  });

  test("an empty result is an error that points at the duration, without leaking the URL", async () => {
    const frames = extractor(async () => ({
      stdout: new Uint8Array(),
      exitCode: 0,
      stderr:
        "Output file is empty, nothing was encoded. https://s3.example/a.mp4?X-Amz-Signature=secret failed",
      timedOut: false,
      truncated: false,
    }));
    const error = await frames
      .extract("https://s3.example/a.mp4", 99)
      .catch((caught: Error) => caught);
    expect((error as Error).message).toContain("get_video");
    expect((error as Error).message).not.toContain("secret");
    expect((error as Error).message).not.toContain("X-Amz");
  });

  test("runs at most `concurrency` ffmpeg processes at once", async () => {
    let active = 0;
    let peak = 0;
    const frames = extractor(async (args, limits) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active--;
      return okRun(args, limits);
    });
    await Promise.all(
      Array.from({ length: 7 }, (_, i) => frames.extract("https://s3.example/a.mp4", i)),
    );
    expect(peak).toBe(2);
  });

  test("the queue is bounded: more work is refused at once, and the queued work still runs", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const frames = extractor(
      async (args, limits) => {
        await gate;
        return okRun(args, limits);
      },
      { concurrency: 1 },
    );
    const extract = () => frames.extract("https://s3.example/a.mp4", 1);
    const accepted = Array.from({ length: 11 }, extract);
    await expect(extract()).rejects.toThrow(BusyError);
    release();
    expect(await Promise.all(accepted)).toHaveLength(11);
    expect(await extract()).toEqual(JPEG);
  });

  test("work that waits too long gives up and leaves the queue", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let runs = 0;
    const frames = extractor(
      async (args, limits) => {
        runs++;
        await gate;
        return okRun(args, limits);
      },
      { concurrency: 1, timeoutMs: 20 },
    );
    const extract = () => frames.extract("https://s3.example/a.mp4", 1);
    const first = extract();
    await expect(extract()).rejects.toThrow(BusyError);
    release();
    await first;
    expect(runs).toBe(1);
    expect(await extract()).toEqual(JPEG);
  });

  test("a failed run frees its slot", async () => {
    let calls = 0;
    const frames = extractor(
      async (args, limits) => {
        calls++;
        if (calls === 1) throw new Error("spawn failed");
        return okRun(args, limits);
      },
      { concurrency: 1 },
    );
    await expect(frames.extract("https://s3.example/a.mp4", 1)).rejects.toThrow("spawn failed");
    expect(await frames.extract("https://s3.example/a.mp4", 1)).toEqual(JPEG);
  });
});

// Runs the real ffmpeg against a local HTTP server, with Range support like S3.
const hasFfmpeg = Bun.which("ffmpeg") !== null;
describe.skipIf(!hasFfmpeg)("with a real ffmpeg", () => {
  let directory: string;
  let server: ReturnType<typeof Bun.serve>;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "cutroom-mcp-"));
    const source = join(directory, "wide.mp4");
    const made = Bun.spawnSync([
      "ffmpeg",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=1920x1080:rate=24",
      "-t",
      "4",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      source,
    ]);
    if (made.exitCode !== 0) throw new Error("couldn't make the test video");
    const file = Bun.file(source);
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        const range = /bytes=(\d+)-(\d*)/.exec(request.headers.get("range") ?? "");
        if (!range) return new Response(file, { headers: { "Accept-Ranges": "bytes" } });
        const start = Number(range[1]);
        const end = range[2] ? Number(range[2]) : file.size - 1;
        return new Response(file.slice(start, end + 1), {
          status: 206,
          headers: {
            "Content-Range": `bytes ${start}-${end}/${file.size}`,
            "Content-Length": String(end - start + 1),
          },
        });
      },
    });
  });

  afterAll(() => {
    server?.stop(true);
    rmSync(directory, { recursive: true, force: true });
  });

  /** Reads width and height from a JPEG's start-of-frame marker. */
  function jpegSize(bytes: Uint8Array) {
    for (let i = 2; i < bytes.length - 9;) {
      if (bytes[i] !== 0xff) return null;
      const marker = bytes[i + 1]!;
      if (marker >= 0xc0 && marker <= 0xc3) {
        return {
          height: (bytes[i + 5]! << 8) | bytes[i + 6]!,
          width: (bytes[i + 7]! << 8) | bytes[i + 8]!,
        };
      }
      i += 2 + ((bytes[i + 2]! << 8) | bytes[i + 3]!);
    }
    return null;
  }

  test("returns a JPEG no wider than 1280 px", async () => {
    const frames = new FrameExtractor({
      ffmpegPath: "ffmpeg",
      concurrency: 1,
      timeoutMs: 20_000,
      maxBytes: 3_000_000,
    });
    const bytes = await frames.extract(`http://127.0.0.1:${server.port}/videos/wide.mp4`, 2);
    expect(bytes[0]).toBe(0xff);
    expect(bytes[1]).toBe(0xd8);
    expect(jpegSize(bytes)).toEqual({ width: 1280, height: 720 });
  });

  test("a time past the end is a tool error", async () => {
    const frames = new FrameExtractor({
      ffmpegPath: "ffmpeg",
      concurrency: 1,
      timeoutMs: 20_000,
      maxBytes: 3_000_000,
    });
    await expect(
      frames.extract(`http://127.0.0.1:${server.port}/videos/wide.mp4`, 60),
    ).rejects.toThrow(/Couldn't read a frame/);
  });
});
