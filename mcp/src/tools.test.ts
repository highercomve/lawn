import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Convex } from "./convex";
import { ConvexFunctionError } from "./errors";
import { FrameExtractor, type RunFfmpeg } from "./frames";
import { createMcpServer } from "./server";
import { frameTimes, validateTimestamp } from "./tools";

type Route = (args: Record<string, unknown>) => unknown;

function fakeConvex(routes: Record<string, Route>) {
  const calls: Array<{ kind: string; path: string; args: Record<string, unknown> }> = [];
  const call =
    (kind: string) =>
    async (path: string, args: Record<string, unknown> = {}) => {
      calls.push({ kind, path, args });
      const route = routes[path];
      if (!route) throw new Error(`no route for ${path}`);
      return route(args);
    };
  return { convex: { query: call("query"), action: call("action") } as unknown as Convex, calls };
}

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

function fakeFrames() {
  const requests: Array<{ url: string; seconds: number }> = [];
  const run: RunFfmpeg = async (args) => {
    const url = args[args.indexOf("-i") + 1]!;
    const seconds = Number(args[args.indexOf("-ss") + 1]);
    requests.push({ url, seconds });
    if (url.includes("broken")) {
      return {
        stdout: new Uint8Array(),
        exitCode: 1,
        stderr: "Server returned 403",
        timedOut: false,
        truncated: false,
      };
    }
    return { stdout: JPEG, exitCode: 0, stderr: "", timedOut: false, truncated: false };
  };
  return {
    requests,
    frames: new FrameExtractor({
      ffmpegPath: "ffmpeg",
      concurrency: 2,
      timeoutMs: 1000,
      maxBytes: 1000,
      run,
    }),
  };
}

async function connect(routes: Record<string, Route>) {
  const { convex, calls } = fakeConvex(routes);
  const { frames, requests } = fakeFrames();
  const server = createMcpServer({ convex, frames, publicUrl: "https://cutroom.test" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return { client, calls, requests };
}

type Block = { type: string; text?: string; data?: string; mimeType?: string };

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as Block[];
  return {
    isError: result.isError === true,
    content,
    text: content.map((block) => block.text ?? "").join("\n"),
  };
}

const readyVideo = {
  _id: "v1",
  projectId: "p1",
  title: "Cut 3",
  status: "ready",
  workflowStatus: "review",
  duration: 20,
  uploaderName: "Ana",
  _creationTime: 1_700_000_000_000,
};

const videoRoutes: Record<string, Route> = {
  "videos:get": () => readyVideo,
  "videoActions:getPlaybackUrl": () => ({ url: "https://media.test/play.m3u8" }),
  "videoActions:getOriginalPlaybackUrl": () => ({ url: "https://media.test/original.mp4" }),
};

describe("tools/list", () => {
  test("lists the phase 1 read tools, each with a description and an input schema", async () => {
    const { client } = await connect({});
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "get_download_url",
      "get_frame",
      "get_frames",
      "get_inbox",
      "get_video",
      "list_comments",
      "list_projects",
      "list_videos",
    ]);
    for (const tool of tools) {
      expect(tool.description?.length).toBeGreaterThan(40);
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.annotations?.readOnlyHint).toBe(true);
    }
    const frame = tools.find((tool) => tool.name === "get_frame")!;
    expect(frame.inputSchema.required).toEqual(["videoId", "timestampSeconds"]);
  });

  test("offers the review prompt", async () => {
    const { client } = await connect({});
    const { prompts } = await client.listPrompts();
    expect(prompts.map((prompt) => prompt.name)).toEqual(["address_review_notes"]);
    const prompt = await client.getPrompt({
      name: "address_review_notes",
      arguments: { videoId: "v1" },
    });
    const body = (prompt.messages[0]!.content as { text: string }).text;
    expect(body).toContain("v1");
    expect(body).toContain("get_frame");
    expect(body).toMatch(/approve/);
  });
});

describe("argument validation", () => {
  test("a missing argument is a tool error that names it", async () => {
    const { client, calls } = await connect(videoRoutes);
    const result = await call(client, "get_frame", { timestampSeconds: 3 });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/videoId/);
    expect(calls).toHaveLength(0);
  });

  test("count above 6, negative times and wrong types are refused before anything runs", async () => {
    const { client, calls } = await connect(videoRoutes);
    expect(
      (await call(client, "get_frames", { videoId: "v1", fromSeconds: 0, toSeconds: 5, count: 7 }))
        .text,
    ).toMatch(/count/);
    expect((await call(client, "get_frame", { videoId: "v1", timestampSeconds: -1 })).isError).toBe(
      true,
    );
    expect(
      (await call(client, "get_frame", { videoId: "v1", timestampSeconds: "soon" })).isError,
    ).toBe(true);
    expect((await call(client, "list_comments", { videoId: "v1", status: "maybe" })).isError).toBe(
      true,
    );
    expect((await call(client, "get_inbox", { since: "yesterday" })).isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  test("tools that don't exist can't be called: there is no write tool", async () => {
    const { client } = await connect({});
    const result = await call(client, "add_comment", { videoId: "v1", text: "hi" });
    expect(result.isError).toBe(true);
  });
});

describe("reading", () => {
  test("list_projects nests folders and reports roles", async () => {
    const { client, calls } = await connect({
      "teams:list": () => [
        { _id: "t1", name: "Garden", slug: "garden", role: "admin", ownerClerkId: "secret" },
      ],
      "projects:list": () => [
        { _id: "p1", name: "Campaign", videoCount: 2, subfolderCount: 1, parentId: undefined },
      ],
      "projects:listChildren": (args) =>
        args.projectId === "p1"
          ? [{ _id: "p2", name: "Cutdowns", videoCount: 0, subfolderCount: 0 }]
          : [],
    });
    const result = await call(client, "list_projects");
    const body = JSON.parse(result.text);
    expect(body.teams[0]).toMatchObject({ id: "t1", slug: "garden", role: "admin" });
    expect(body.teams[0].folders[0]).toMatchObject({ id: "p1", name: "Campaign" });
    expect(body.teams[0].folders[0].folders[0]).toMatchObject({ id: "p2", name: "Cutdowns" });
    expect(result.text).not.toContain("secret");
    expect(calls.every((entry) => entry.kind === "query")).toBe(true);
  });

  test("list_projects stops expanding at maxDepth", async () => {
    const { client } = await connect({
      "teams:list": () => [{ _id: "t1", name: "Garden", slug: "garden", role: "owner" }],
      "projects:list": () => [{ _id: "p1", name: "Campaign", videoCount: 0, subfolderCount: 1 }],
      "projects:listChildren": () => [
        { _id: "p2", name: "Deeper", videoCount: 0, subfolderCount: 0 },
      ],
    });
    const body = JSON.parse((await call(client, "list_projects", { maxDepth: 1 })).text);
    expect(body.teams[0].folders[0].folders).toBeUndefined();
    expect(body.teams[0].folders[0].subfolderCount).toBe(1);
  });

  test("list_videos pages and lists subfolders", async () => {
    const { client, calls } = await connect({
      "videos:list": () => ({
        page: [{ ...readyVideo, versionNumber: 2, commentCount: 3 }],
        isDone: false,
        continueCursor: "cursor-2",
      }),
      "projects:listChildren": () => [
        { _id: "p2", name: "Cutdowns", videoCount: 1, subfolderCount: 0 },
      ],
    });
    const body = JSON.parse(
      (await call(client, "list_videos", { projectId: "p1", limit: 10, cursor: "cursor-1" })).text,
    );
    expect(body.videos[0]).toMatchObject({
      id: "v1",
      title: "Cut 3",
      versionNumber: 2,
      duration: "0:20",
      commentCount: 3,
    });
    expect(body.nextCursor).toBe("cursor-2");
    expect(body.subfolders[0].name).toBe("Cutdowns");
    expect(calls.find((entry) => entry.path === "videos:list")?.args).toEqual({
      projectId: "p1",
      paginationOpts: { numItems: 10, cursor: "cursor-1" },
    });
  });

  test("get_video shows versions and the open note count", async () => {
    const { client } = await connect({
      ...videoRoutes,
      "videos:listVersions": () => [
        {
          _id: "v0",
          title: "Cut 2",
          status: "ready",
          versionNumber: 1,
          isLatestVersion: false,
          createdAt: 1_690_000_000_000,
        },
        {
          _id: "v1",
          title: "Cut 3",
          status: "ready",
          versionNumber: 2,
          isLatestVersion: true,
          createdAt: 1_700_000_000_000,
        },
      ],
      "comments:getThreaded": () => [
        {
          _id: "c1",
          resolved: false,
          text: "a",
          timestampSeconds: 1,
          userName: "x",
          _creationTime: 1,
          replies: [],
        },
        {
          _id: "c2",
          resolved: true,
          text: "b",
          timestampSeconds: 2,
          userName: "x",
          _creationTime: 1,
          replies: [],
        },
      ],
    });
    const body = JSON.parse((await call(client, "get_video", { videoId: "v1" })).text);
    expect(body).toMatchObject({
      id: "v1",
      title: "Cut 3",
      status: "ready",
      workflowStatus: "review",
      durationSeconds: 20,
      notes: { open: 1, resolved: 1 },
    });
    expect(body.versions.map((version: { id: string }) => version.id)).toEqual(["v0", "v1"]);
  });

  const threads = [
    {
      _id: "c1",
      _creationTime: 1_700_000_000_000,
      text: "Logo too small",
      timestampSeconds: 83.4,
      resolved: false,
      userName: "Client",
      userClerkId: "guest:abc",
      isGuest: true,
      replies: [
        {
          _id: "c3",
          _creationTime: 1_700_000_100_000,
          text: "Agreed",
          timestampSeconds: 83.4,
          resolved: false,
          userName: "Ana",
          userClerkId: "user_ana",
        },
      ],
    },
    {
      _id: "c2",
      _creationTime: 1_700_000_200_000,
      text: "Typo",
      timestampSeconds: 3725,
      resolved: true,
      userName: "Ana",
      userClerkId: "user_ana",
      replies: [],
    },
  ];

  test("list_comments returns open threads with m:ss times, authors and guest flags", async () => {
    const { client } = await connect({ "comments:getThreaded": () => threads });
    const result = await call(client, "list_comments", { videoId: "v1" });
    const body = JSON.parse(result.text);
    expect(body).toMatchObject({ status: "open", total: 2, returned: 1 });
    expect(body.threads[0]).toMatchObject({
      id: "c1",
      timestampSeconds: 83.4,
      timestamp: "1:23",
      text: "Logo too small",
      author: { name: "Client", isGuest: true },
      resolved: false,
    });
    expect(body.threads[0].replies[0]).toMatchObject({
      text: "Agreed",
      author: { name: "Ana", isGuest: false },
    });
    // Internal user ids don't leave the server.
    expect(result.text).not.toContain("userClerkId");
    expect(result.text).not.toContain("guest:abc");
  });

  test("list_comments filters by status", async () => {
    const { client } = await connect({ "comments:getThreaded": () => threads });
    const resolved = JSON.parse(
      (await call(client, "list_comments", { videoId: "v1", status: "resolved" })).text,
    );
    expect(resolved.threads.map((thread: { id: string }) => thread.id)).toEqual(["c2"]);
    expect(resolved.threads[0].timestamp).toBe("1:02:05");
    const all = JSON.parse(
      (await call(client, "list_comments", { videoId: "v1", status: "all" })).text,
    );
    expect(all.threads).toHaveLength(2);
  });

  test("get_inbox wraps comments:inbox, converts since, and links to the web app", async () => {
    const { client, calls } = await connect({
      "comments:inbox": () => [
        {
          commentId: "c1",
          videoId: "v1",
          videoTitle: "Cut 3",
          projectId: "p1",
          projectName: "Campaign",
          teamName: "Garden",
          teamSlug: "garden",
          authorName: "Client",
          isGuest: true,
          text: "Logo",
          timestampSeconds: 12,
          createdAt: 1_700_000_000_123,
          webPath: "/dashboard/garden/p1/v1",
        },
      ],
    });
    const body = JSON.parse(
      (await call(client, "get_inbox", { limit: 5, since: "2023-11-14T22:13:20Z" })).text,
    );
    expect(calls[0]?.args).toEqual({ limit: 5, since: Date.parse("2023-11-14T22:13:20Z") });
    expect(body.notes[0]).toMatchObject({
      commentId: "c1",
      timestamp: "0:12",
      author: { name: "Client", isGuest: true },
      video: { id: "v1", title: "Cut 3" },
      createdAtMs: 1_700_000_000_123,
      url: "https://cutroom.test/dashboard/garden/p1/v1",
    });
    await call(client, "get_inbox", { since: 5 });
    expect(calls[1]?.args).toEqual({ limit: 30, since: 5 });
  });

  test("get_download_url returns the short-lived link", async () => {
    const { client } = await connect({
      "videoActions:getDownloadUrl": () => ({
        url: "https://s3.test/a.mp4?sig=1",
        filename: "Cut_3.mp4",
      }),
    });
    const body = JSON.parse((await call(client, "get_download_url", { videoId: "v1" })).text);
    expect(body).toEqual({
      url: "https://s3.test/a.mp4?sig=1",
      filename: "Cut_3.mp4",
      expiresInSeconds: 600,
    });
  });
});

describe("frames", () => {
  test("get_frame returns an image block and reads the review rendition", async () => {
    const { client, requests } = await connect(videoRoutes);
    const result = await call(client, "get_frame", { videoId: "v1", timestampSeconds: 12 });
    expect(result.isError).toBe(false);
    const image = result.content.find((block) => block.type === "image")!;
    expect(image.mimeType).toBe("image/jpeg");
    expect(Buffer.from(image.data!, "base64")).toEqual(Buffer.from(JPEG));
    expect(result.content[0]?.text).toContain("0:12");
    expect(requests).toEqual([{ url: "https://media.test/play.m3u8", seconds: 12 }]);
  });

  test("a time past the duration is refused with the duration, without calling ffmpeg", async () => {
    const { client, requests, calls } = await connect(videoRoutes);
    const result = await call(client, "get_frame", { videoId: "v1", timestampSeconds: 21 });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/past the end of "Cut 3".*20s/);
    expect(requests).toHaveLength(0);
    expect(calls.some((entry) => entry.kind === "action")).toBe(false);
  });

  test("the very last instant is nudged back so there is a frame to read", async () => {
    const { client, requests } = await connect(videoRoutes);
    await call(client, "get_frame", { videoId: "v1", timestampSeconds: 20 });
    expect(requests[0]!.seconds).toBeCloseTo(19.9, 3);
  });

  test("a video that is still processing has no frames yet", async () => {
    const { client, requests } = await connect({
      ...videoRoutes,
      "videos:get": () => ({ ...readyVideo, status: "processing" }),
    });
    const result = await call(client, "get_frame", { videoId: "v1", timestampSeconds: 1 });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/processing.*Try again/);
    expect(requests).toHaveLength(0);
  });

  test("it falls back to the original file when there is no review rendition", async () => {
    const { client, requests } = await connect({
      ...videoRoutes,
      "videoActions:getPlaybackUrl": () => {
        throw new ConvexFunctionError("Uncaught Error: Video not found or not ready");
      },
    });
    const result = await call(client, "get_frame", { videoId: "v1", timestampSeconds: 5 });
    expect(result.isError).toBe(false);
    expect(requests).toEqual([{ url: "https://media.test/original.mp4", seconds: 5 }]);
  });

  test("it falls back to the original file when the rendition can't be read", async () => {
    const { client, requests } = await connect({
      ...videoRoutes,
      "videoActions:getPlaybackUrl": () => ({ url: "https://media.test/broken.m3u8" }),
    });
    const result = await call(client, "get_frame", { videoId: "v1", timestampSeconds: 5 });
    expect(result.isError).toBe(false);
    expect(requests.map((request) => request.url)).toEqual([
      "https://media.test/broken.m3u8",
      "https://media.test/original.mp4",
    ]);
  });

  test("get_frames spreads frames evenly and labels each one", async () => {
    const { client, requests } = await connect(videoRoutes);
    const result = await call(client, "get_frames", {
      videoId: "v1",
      fromSeconds: 2,
      toSeconds: 12,
      count: 3,
    });
    expect(requests.map((request) => request.seconds).sort((a, b) => a - b)).toEqual([2, 7, 12]);
    expect(result.content.filter((block) => block.type === "image")).toHaveLength(3);
    expect(
      result.content.filter((block) => block.type === "text").map((block) => block.text),
    ).toEqual(['"Cut 3" at 0:02 (2s)', '"Cut 3" at 0:07 (7s)', '"Cut 3" at 0:12 (12s)']);
  });

  test("get_frames rejects a backwards range and a range past the end", async () => {
    const { client, requests } = await connect(videoRoutes);
    expect(
      (await call(client, "get_frames", { videoId: "v1", fromSeconds: 10, toSeconds: 2 })).text,
    ).toMatch(/must not be before/);
    expect(
      (await call(client, "get_frames", { videoId: "v1", fromSeconds: 10, toSeconds: 30 })).text,
    ).toMatch(/past the end/);
    expect(requests).toHaveLength(0);
  });

  test("get_frames resolves the media URL once", async () => {
    const { client, calls } = await connect(videoRoutes);
    await call(client, "get_frames", { videoId: "v1", fromSeconds: 0, toSeconds: 10, count: 5 });
    expect(calls.filter((entry) => entry.path === "videoActions:getPlaybackUrl")).toHaveLength(1);
  });
});

describe("errors from cutroom", () => {
  test("a Convex error comes back as a tool error that says what to do", async () => {
    const { client } = await connect({
      "videos:get": () => {
        throw new ConvexFunctionError(
          "[Request ID: a] Server Error\nUncaught ConvexError: Not a team member",
          "Not a team member",
        );
      },
    });
    const result = await call(client, "get_video", { videoId: "v1" });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/don't have access/);
    expect(result.text).toMatch(/list_projects/);
  });

  test("an unexpected failure doesn't leak internals", async () => {
    const { client } = await connect({
      "teams:list": () => {
        throw new Error("database password is hunter2");
      },
    });
    const result = await call(client, "list_projects");
    expect(result.isError).toBe(true);
    expect(result.text).not.toContain("hunter2");
  });
});

describe("helpers", () => {
  test("validateTimestamp", () => {
    expect(validateTimestamp(5, 20, "x")).toBe(5);
    expect(validateTimestamp(5, undefined, "x")).toBe(5);
    expect(validateTimestamp(20, 20, "x")).toBeCloseTo(19.9);
    expect(validateTimestamp(0.05, 0.05, "x")).toBe(0);
    expect(() => validateTimestamp(20.001, 20, "x")).toThrow(/past the end/);
    expect(() => validateTimestamp(-1, 20, "x")).toThrow();
    expect(() => validateTimestamp(Number.NaN, 20, "x")).toThrow();
  });

  test("frameTimes", () => {
    expect(frameTimes(0, 10, 1)).toEqual([0]);
    expect(frameTimes(4, 4, 6)).toEqual([4]);
    expect(frameTimes(0, 10, 3)).toEqual([0, 5, 10]);
    expect(frameTimes(0, 10, 6)).toHaveLength(6);
  });
});
