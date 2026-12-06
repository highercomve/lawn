import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { Convex } from "./convex";
import { ConvexFunctionError, ToolError, toToolError } from "./errors";
import type { FrameExtractor } from "./frames";
import {
  shapeFolder,
  shapeInboxItem,
  shapeThread,
  shapeVideoSummary,
  type RawComment,
  type RawFolder,
  type RawInboxItem,
  type RawTeam,
  type RawVersion,
  type RawVideo,
} from "./shapes";
import { formatTimestamp, isoTime, roundSeconds } from "./time";

export type ToolDeps = {
  convex: Convex;
  frames: FrameExtractor;
  /** Public origin of this cutroom, used to build links. */
  publicUrl?: string;
};

export const MAX_FRAMES = 6;
export const MAX_FOLDERS_LISTED = 200;
const DEFAULT_PAGE = 25;
const MAX_PAGE = 100;

const idHelp = (what: string, from: string) =>
  `The id of the ${what}, exactly as ${from} returned it.`;

function text(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

/** Wraps a handler so anything it throws becomes a tool error the model can act on. */
function guarded<A>(handler: (args: A) => Promise<CallToolResult>) {
  return async (args: A): Promise<CallToolResult> => {
    try {
      return await handler(args);
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: toToolError(error).message }] };
    }
  };
}

const readOnly = { readOnlyHint: true, idempotentHint: true, openWorldHint: false } as const;

// ---------------------------------------------------------------------------
// Timestamps and frame sources

/**
 * Checks a time against the video's length. Returns the time to seek to: a
 * request for the very last instant is nudged back so there is a frame to read.
 */
export function validateTimestamp(seconds: number, duration: number | undefined, title: string) {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new ToolError("The timestamp must be zero or more seconds.");
  }
  if (duration === undefined) return seconds;
  if (seconds > duration) {
    throw new ToolError(
      `${seconds}s is past the end of "${title}", which is ${roundSeconds(duration)}s (${formatTimestamp(duration)}) long. Pick a time between 0 and ${roundSeconds(duration)}.`,
    );
  }
  return Math.min(seconds, Math.max(0, duration - 0.1));
}

/** Evenly spaced times from `from` to `to`, both included. */
export function frameTimes(from: number, to: number, count: number) {
  if (count === 1 || from === to) return [from];
  return Array.from({ length: count }, (_, i) => from + ((to - from) * i) / (count - 1));
}

async function readyVideo(convex: Convex, videoId: string) {
  const video = await convex.query<RawVideo>("videos:get", { videoId });
  if (video.status !== "ready") {
    throw new ToolError(
      `"${video.title}" is ${video.status}, so there are no frames to read yet. Try again when it's ready.`,
    );
  }
  return video;
}

/**
 * Where ffmpeg reads from. The review rendition (what reviewers watched) is
 * first, the original file the fallback. Both URLs come from cutroom's own
 * actions, which check that the key's user can see the video.
 */
function frameSources(convex: Convex, videoId: string) {
  const once = <T>(load: () => Promise<T>) => {
    let pending: Promise<T> | undefined;
    return () => (pending ??= load());
  };
  const playback = once(async () => {
    try {
      return (await convex.action<{ url: string }>("videoActions:getPlaybackUrl", { videoId })).url;
    } catch (error) {
      if (!(error instanceof ConvexFunctionError)) throw error;
      // No review rendition (yet): use the original.
      return (
        await convex.action<{ url: string }>("videoActions:getOriginalPlaybackUrl", { videoId })
      ).url;
    }
  });
  const original = once(
    async () =>
      (await convex.action<{ url: string }>("videoActions:getOriginalPlaybackUrl", { videoId }))
        .url,
  );
  return [playback, original];
}

async function grabFrame(
  deps: ToolDeps,
  sources: Array<() => Promise<string>>,
  seconds: number,
): Promise<Uint8Array> {
  let firstError: unknown;
  for (const source of sources) {
    try {
      return await deps.frames.extract(await source(), seconds);
    } catch (error) {
      firstError ??= error;
    }
  }
  throw firstError;
}

function imageBlock(bytes: Uint8Array) {
  return {
    type: "image" as const,
    data: Buffer.from(bytes).toString("base64"),
    mimeType: "image/jpeg",
  };
}

// ---------------------------------------------------------------------------
// Folders

type FolderNode = ReturnType<typeof shapeFolder> & { folders?: FolderNode[] };

async function listFolderTree(
  convex: Convex,
  teamId: string,
  maxDepth: number,
  budget: { left: number },
) {
  async function expand(folders: RawFolder[], depth: number): Promise<FolderNode[]> {
    const taken = folders.slice(0, Math.max(0, budget.left));
    budget.left -= taken.length;
    return await Promise.all(
      taken.map(async (folder) => {
        const node: FolderNode = shapeFolder(folder);
        if (depth < maxDepth && folder.subfolderCount > 0 && budget.left > 0) {
          const children = await convex.query<RawFolder[]>("projects:listChildren", {
            projectId: folder._id,
          });
          node.folders = await expand(children, depth + 1);
        }
        return node;
      }),
    );
  }
  const roots = await convex.query<RawFolder[]>("projects:list", { teamId });
  return await expand(roots, 1);
}

// ---------------------------------------------------------------------------

export function registerTools(server: McpServer, deps: ToolDeps) {
  const { convex } = deps;

  server.registerTool(
    "list_projects",
    {
      title: "List teams and projects",
      description:
        "List the teams you belong to and their projects (folders, which can nest). Start here to find a projectId for list_videos. Each folder shows how many videos and subfolders it holds; folders deeper than maxDepth are not expanded, so call list_videos on a folder to see its subfolders.",
      inputSchema: {
        maxDepth: z
          .number()
          .int()
          .min(1)
          .max(5)
          .default(3)
          .describe("How many folder levels to expand under each team (1-5, default 3)."),
      },
      annotations: { title: "List teams and projects", ...readOnly },
    },
    guarded(async ({ maxDepth }) => {
      const teams = await convex.query<RawTeam[]>("teams:list");
      const budget = { left: MAX_FOLDERS_LISTED };
      const result = [];
      for (const team of teams) {
        result.push({
          id: team._id,
          name: team.name,
          slug: team.slug,
          role: team.role,
          folders: await listFolderTree(convex, team._id, maxDepth, budget),
        });
      }
      return text({
        teams: result,
        ...(budget.left <= 0
          ? {
              note: `Stopped after ${MAX_FOLDERS_LISTED} folders. Use list_videos on a folder to go deeper.`,
            }
          : {}),
      });
    }),
  );

  server.registerTool(
    "list_videos",
    {
      title: "List videos in a project",
      description:
        "List the latest version of each video in a project (folder), newest first, plus its subfolders. Use the project ids from list_projects. Each video shows its status, workflow status (review, rework or done) and comment count. Pass nextCursor back as cursor for more.",
      inputSchema: {
        projectId: z.string().min(1).describe(idHelp("project", "list_projects or list_videos")),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_PAGE)
          .default(DEFAULT_PAGE)
          .describe("Videos per page."),
        cursor: z.string().optional().describe("nextCursor from the previous page."),
      },
      annotations: { title: "List videos in a project", ...readOnly },
    },
    guarded(async ({ projectId, limit, cursor }) => {
      const [page, folders] = await Promise.all([
        convex.query<{ page: RawVideo[]; isDone: boolean; continueCursor: string }>("videos:list", {
          projectId,
          paginationOpts: { numItems: limit, cursor: cursor ?? null },
        }),
        convex.query<RawFolder[]>("projects:listChildren", { projectId }),
      ]);
      return text({
        projectId,
        videos: page.page.map(shapeVideoSummary),
        ...(page.isDone ? {} : { nextCursor: page.continueCursor }),
        subfolders: folders.map(shapeFolder),
      });
    }),
  );

  server.registerTool(
    "get_video",
    {
      title: "Get a video",
      description:
        "Details of one video: title, duration, processing status, workflow status (review, rework, done), how many review notes are open, and every version in its stack. Use it to learn the duration before asking for frames.",
      inputSchema: {
        videoId: z.string().min(1).describe(idHelp("video", "list_videos")),
      },
      annotations: { title: "Get a video", ...readOnly },
    },
    guarded(async ({ videoId }) => {
      const [video, versions, threads] = await Promise.all([
        convex.query<RawVideo>("videos:get", { videoId }),
        convex.query<RawVersion[]>("videos:listVersions", { videoId }),
        convex.query<RawComment[]>("comments:getThreaded", { videoId }),
      ]);
      return text({
        id: video._id,
        projectId: video.projectId,
        title: video.title,
        ...(video.description ? { description: video.description } : {}),
        status: video.status,
        workflowStatus: video.workflowStatus,
        ...(video.duration !== undefined
          ? {
              durationSeconds: roundSeconds(video.duration),
              duration: formatTimestamp(video.duration),
            }
          : {}),
        ...(video.contentType ? { contentType: video.contentType } : {}),
        ...(video.fileSize ? { fileSizeBytes: video.fileSize } : {}),
        uploadedBy: video.uploaderName ?? "Unknown",
        createdAt: isoTime(video._creationTime),
        versionNumber: video.versionNumber ?? 1,
        isLatestVersion: video.isLatestVersion ?? true,
        notes: {
          open: threads.filter((thread) => !thread.resolved).length,
          resolved: threads.filter((thread) => thread.resolved).length,
        },
        versions: versions.map((version) => ({
          id: version._id,
          versionNumber: version.versionNumber,
          status: version.status,
          isLatest: version.isLatestVersion,
          createdAt: isoTime(version.createdAt),
        })),
      });
    }),
  );

  server.registerTool(
    "list_comments",
    {
      title: "List review notes on a video",
      description:
        "The review notes on a video as threads, ordered by timestamp. Each note has the time it is about (seconds and m:ss), its text, who wrote it, whether it was left by a guest through a share link, whether it is resolved, and its replies. Call get_frame at a note's timestamp to see what it points at.",
      inputSchema: {
        videoId: z.string().min(1).describe(idHelp("video", "list_videos")),
        status: z
          .enum(["open", "resolved", "all"])
          .default("open")
          .describe("Which notes to return. Defaults to open (not yet resolved)."),
      },
      annotations: { title: "List review notes on a video", ...readOnly },
    },
    guarded(async ({ videoId, status }) => {
      const threads = await convex.query<RawComment[]>("comments:getThreaded", { videoId });
      const wanted = threads.filter(
        (thread) => status === "all" || (status === "resolved") === thread.resolved,
      );
      return text({
        videoId,
        status,
        total: threads.length,
        returned: wanted.length,
        threads: wanted.map(shapeThread),
      });
    }),
  );

  server.registerTool(
    "get_inbox",
    {
      title: "Get new review notes across all projects",
      description:
        "Open notes left by other people on every video you can see, newest first. Use it to find out what needs attention without opening each video. Pass since (the createdAtMs of the newest note you already know, or an ISO date) to see only newer notes.",
      inputSchema: {
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(30)
          .describe("How many notes to return (1-100)."),
        since: z
          .union([z.number(), z.iso.datetime({ offset: true })])
          .optional()
          .describe("Only notes created after this: epoch milliseconds, or an ISO 8601 date-time."),
      },
      annotations: { title: "Get new review notes across all projects", ...readOnly },
    },
    guarded(async ({ limit, since }) => {
      const sinceMs = typeof since === "string" ? Date.parse(since) : since;
      const items = await convex.query<RawInboxItem[]>("comments:inbox", {
        limit,
        ...(sinceMs !== undefined ? { since: sinceMs } : {}),
      });
      return text({
        count: items.length,
        notes: items.map((item) => shapeInboxItem(item, deps.publicUrl)),
      });
    }),
  );

  server.registerTool(
    "get_frame",
    {
      title: "See a frame of a video",
      description:
        "Returns the frame of a video at a given time as a JPEG image (at most 1280 px wide), so you can see what a review note is about. Use the timestampSeconds of a note from list_comments. The time must be between 0 and the video's duration (see get_video).",
      inputSchema: {
        videoId: z.string().min(1).describe(idHelp("video", "list_videos")),
        timestampSeconds: z
          .number()
          .min(0)
          .describe("Seconds from the start of the video, e.g. 83.5."),
      },
      annotations: { title: "See a frame of a video", ...readOnly },
    },
    guarded(async ({ videoId, timestampSeconds }) => {
      const video = await readyVideo(convex, videoId);
      const seek = validateTimestamp(timestampSeconds, video.duration, video.title);
      const bytes = await grabFrame(deps, frameSources(convex, videoId), seek);
      return {
        content: [
          {
            type: "text",
            text: `"${video.title}" at ${formatTimestamp(timestampSeconds)} (${roundSeconds(timestampSeconds)}s)`,
          },
          imageBlock(bytes),
        ],
      };
    }),
  );

  server.registerTool(
    "get_frames",
    {
      title: "See several frames of a video",
      description: `Returns up to ${MAX_FRAMES} frames spread evenly from one time to another (both included), as JPEG images. Use it to see how a moment develops, or to check a note that covers a stretch of video. For one exact moment use get_frame.`,
      inputSchema: {
        videoId: z.string().min(1).describe(idHelp("video", "list_videos")),
        fromSeconds: z.number().min(0).describe("First frame, in seconds from the start."),
        toSeconds: z
          .number()
          .min(0)
          .describe("Last frame, in seconds from the start. Not before fromSeconds."),
        count: z
          .number()
          .int()
          .min(1)
          .max(MAX_FRAMES)
          .default(3)
          .describe(`How many frames (1-${MAX_FRAMES}).`),
      },
      annotations: { title: "See several frames of a video", ...readOnly },
    },
    guarded(async ({ videoId, fromSeconds, toSeconds, count }) => {
      if (toSeconds < fromSeconds) {
        throw new ToolError("toSeconds must not be before fromSeconds.");
      }
      const video = await readyVideo(convex, videoId);
      const times = frameTimes(fromSeconds, toSeconds, count).map((time) => ({
        label: time,
        seek: validateTimestamp(time, video.duration, video.title),
      }));
      const sources = frameSources(convex, videoId);
      const frames = await Promise.all(times.map((time) => grabFrame(deps, sources, time.seek)));
      return {
        content: frames.flatMap((bytes, i) => [
          {
            type: "text" as const,
            text: `"${video.title}" at ${formatTimestamp(times[i]!.label)} (${roundSeconds(times[i]!.label)}s)`,
          },
          imageBlock(bytes),
        ]),
      };
    }),
  );

  server.registerTool(
    "get_download_url",
    {
      title: "Get a download link for a video",
      description:
        "A short-lived link (10 minutes) to download the original video file, for example to run ffmpeg on it. The link is signed: don't paste it anywhere public. Fetch it with curl -L.",
      inputSchema: {
        videoId: z.string().min(1).describe(idHelp("video", "list_videos")),
      },
      annotations: { title: "Get a download link for a video", ...readOnly },
    },
    guarded(async ({ videoId }) => {
      const result = await convex.action<{ url: string; filename: string }>(
        "videoActions:getDownloadUrl",
        { videoId },
      );
      return text({ url: result.url, filename: result.filename, expiresInSeconds: 600 });
    }),
  );
}
