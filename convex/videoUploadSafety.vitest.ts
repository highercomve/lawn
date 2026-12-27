/// <reference types="vite/client" />

import { S3ServiceException } from "@aws-sdk/client-s3";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { countTeamStorageBytes } from "./billingHelpers";
import schema from "./schema";

const KEY = "videos/example/cut.mp4";
const MULTIPART_SIZE = 300 * 1024 ** 2;

// A bucket that remembers which commands changed it.
const bucket = vi.hoisted(() => ({
  objects: new Map<string, { size: number; contentType: string }>(),
  sessions: new Map<string, string>(),
  writes: [] as string[],
  headError: null as Error | null,
  // Runs once, before the next HEAD: what another request does meanwhile.
  beforeHead: null as (() => Promise<unknown>) | null,
  signError: null as Error | null,
}));

function missing(name: string, httpStatusCode: number) {
  return new S3ServiceException({ name, $fault: "client", $metadata: { httpStatusCode } });
}

type Command = {
  constructor: { name: string };
  input: {
    Key?: string;
    UploadId?: string;
    Prefix?: string;
    ContentType?: string;
    Delete?: { Objects: { Key: string }[] };
  };
};

vi.mock("./s3", () => ({
  BUCKET_NAME: "videos",
  getS3Client: () => ({
    send: async ({ constructor, input }: Command) => {
      const key = input.Key ?? "";
      switch (constructor.name) {
        case "HeadObjectCommand": {
          const beforeHead = bucket.beforeHead;
          bucket.beforeHead = null;
          await beforeHead?.();
          if (bucket.headError) throw bucket.headError;
          const object = bucket.objects.get(key);
          if (!object) throw missing("NotFound", 404);
          return { ContentLength: object.size, ContentType: object.contentType };
        }
        case "CreateMultipartUploadCommand":
          bucket.sessions.set("new-session", key);
          return { UploadId: "new-session" };
        case "CompleteMultipartUploadCommand":
          if (!bucket.sessions.delete(input.UploadId ?? "")) throw missing("NoSuchUpload", 404);
          bucket.objects.set(key, { size: MULTIPART_SIZE, contentType: "video/mp4" });
          return {};
        case "AbortMultipartUploadCommand":
          bucket.writes.push(`abort ${input.UploadId}`);
          if (!bucket.sessions.delete(input.UploadId ?? "")) throw missing("NoSuchUpload", 404);
          return {};
        case "ListPartsCommand":
          return { Parts: [] };
        case "ListObjectVersionsCommand":
          return {
            Versions: [...bucket.objects.keys()]
              .filter((name) => name.startsWith(input.Prefix ?? ""))
              .map((Key) => ({ Key, VersionId: "1" })),
          };
        case "DeleteObjectCommand":
        case "DeleteObjectsCommand":
          for (const name of input.Delete?.Objects.map((object) => object.Key) ?? [key]) {
            bucket.writes.push(`delete ${name}`);
            bucket.objects.delete(name);
          }
          return {};
        default:
          throw new Error(`Unexpected ${constructor.name}`);
      }
    },
  }),
}));

vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: async (_client: unknown, command: Command) => {
    if (bucket.signError) throw bucket.signError;
    return `https://s3.test/${command.input.Key}?X-Amz-Signature=secret`;
  },
}));

const modules = import.meta.glob("./**/*.ts");

beforeEach(() => {
  bucket.objects.clear();
  bucket.sessions.clear();
  bucket.writes.length = 0;
  bucket.headError = null;
  bucket.beforeHead = null;
  bucket.signError = null;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function seed(fields: Partial<Doc<"videos">>) {
  const t = convexTest(schema, modules);
  const videoId = await t.run(async (ctx) => {
    const teamId = await ctx.db.insert("teams", {
      name: "Garden",
      slug: "garden",
      ownerClerkId: "owner",
      plan: "basic",
      compPlan: "basic",
    });
    await ctx.db.insert("teamMembers", {
      teamId,
      userClerkId: "editor",
      userEmail: "editor@example.com",
      userName: "Editor",
      role: "member",
    });
    const projectId = await ctx.db.insert("projects", { teamId, name: "Campaign" });
    return await ctx.db.insert("videos", {
      projectId,
      uploadedByClerkId: "editor",
      uploaderName: "Editor",
      title: "Cut",
      visibility: "private",
      publicId: "cut",
      status: "uploading",
      workflowStatus: "review",
      s3Key: KEY,
      fileSize: MULTIPART_SIZE,
      contentType: "video/mp4",
      ...fields,
    });
  });
  return {
    t,
    videoId,
    editor: t.withIdentity({ subject: "editor" }),
    video: () => t.run((ctx) => ctx.db.get(videoId)),
  };
}

const store = (contentType = "video/mp4") =>
  bucket.objects.set(KEY, { size: MULTIPART_SIZE, contentType });

const finished: [string, Partial<Doc<"videos">>][] = [
  ["processing", { status: "processing" }],
  ["ready", { status: "ready", muxPlaybackId: "playback" }],
  ["failed after it had played", { status: "failed", muxPlaybackId: "playback" }],
];

test.each(finished)("a %s video survives abort and restart", async (_name, fields) => {
  store();
  const { editor, videoId, video } = await seed(fields);
  const before = await video();

  await expect(editor.action(api.videoActions.abortVideoUpload, { videoId })).resolves.toEqual({
    success: true,
  });
  await editor.action(api.videoActions.markUploadFailed, { videoId });
  for (const fileSize of [10, MULTIPART_SIZE + 1]) {
    await expect(
      editor.action(api.videoActions.initiateVideoUpload, {
        videoId,
        filename: "other.mp4",
        fileSize,
        contentType: "video/mp4",
      }),
    ).rejects.toThrow("already uploaded");
  }

  expect(bucket.writes).toEqual([]);
  expect(await video()).toEqual(before);
});

test("setting new upload info is refused if the video finished in the meantime", async () => {
  const { t, videoId, video } = await seed({ status: "processing" });
  await expect(
    t.mutation(internal.videoUploads.setUploadInfo, {
      videoId,
      s3Key: "videos/example/other.mp4",
      fileSize: 1,
      contentType: "video/mp4",
    }),
  ).rejects.toThrow("already uploaded");
  expect((await video())?.s3Key).toBe(KEY);
});

test("aborting an unfinished upload removes its session and file", async () => {
  store();
  bucket.sessions.set("session", KEY);
  const { editor, videoId, video } = await seed({ s3MultipartUploadId: "session" });
  await editor.action(api.videoActions.abortVideoUpload, { videoId });
  expect(bucket.writes).toEqual(["abort session", `delete ${KEY}`]);
  expect(await video()).toMatchObject({ status: "failed", uploadError: "Upload cancelled." });
});

test.each(["processing", "ready"] as const)(
  "repeating markUploadComplete on a %s video succeeds without touching it",
  async (status) => {
    const { editor, videoId, video } = await seed({ status });
    const before = await video();
    await expect(editor.action(api.videoActions.markUploadComplete, { videoId })).resolves.toEqual({
      success: true,
    });
    expect(await video()).toEqual(before);
  },
);

test("a failed check can't fail a video another request started processing", async () => {
  const { t, videoId, video } = await seed({ status: "processing" });
  await t.mutation(internal.videoProcessing.markSubmissionFailed, {
    videoId,
    s3Key: KEY,
    status: "uploading",
    uploadError: "Couldn't start.",
  });
  expect((await video())?.status).toBe("processing");
});

test("processing isn't claimed for a file the video no longer points to", async () => {
  const { t, videoId, video } = await seed({});
  await expect(
    t.mutation(internal.videoProcessing.markAsProcessing, {
      videoId,
      s3Key: "videos/example/old.mp4",
    }),
  ).resolves.toBeNull();
  expect((await video())?.status).toBe("uploading");
});

const multipart = {
  s3MultipartUploadId: "session",
  s3MultipartPartCount: 1,
  s3MultipartPartSizeBytes: MULTIPART_SIZE,
};
const parts = [{ partNumber: 1, etag: "etag" }];

test("a passing error after a multipart upload keeps the file, and completing again works", async () => {
  bucket.sessions.set("session", KEY);
  const { editor, videoId, video } = await seed(multipart);
  const complete = () =>
    editor.action(api.videoActions.completeMultipartUpload, { videoId, parts });

  bucket.headError = new Error("503 SlowDown");
  await expect(complete()).rejects.toThrow("503");
  expect(bucket.writes).toEqual([]);
  expect(bucket.objects.has(KEY)).toBe(true);
  expect(await video()).toMatchObject({ status: "uploading", s3Key: KEY });

  bucket.headError = null;
  // A client that starts over is told the bytes are already there.
  await expect(
    editor.action(api.videoActions.initiateVideoUpload, {
      videoId,
      filename: "cut.mp4",
      fileSize: MULTIPART_SIZE,
      contentType: "video/mp4",
    }),
  ).resolves.toEqual({ strategy: "already_uploaded", key: KEY });
  await expect(complete()).resolves.toEqual({ success: true });
  await expect(complete()).resolves.toEqual({ success: true });
  expect((await video())?.s3MultipartUploadId).toBeUndefined();
});

test("a storage error while restarting doesn't replace a file that may be complete", async () => {
  store();
  const { editor, videoId, video } = await seed({});
  bucket.headError = new Error("503 SlowDown");
  await expect(
    editor.action(api.videoActions.initiateVideoUpload, {
      videoId,
      filename: "cut.mp4",
      fileSize: MULTIPART_SIZE,
      contentType: "video/mp4",
    }),
  ).rejects.toThrow("503");
  expect(bucket.writes).toEqual([]);
  expect((await video())?.s3Key).toBe(KEY);
});

test("a completed upload that isn't a video is still removed", async () => {
  store("text/plain");
  const { editor, videoId, video } = await seed(multipart);
  await expect(
    editor.action(api.videoActions.completeMultipartUpload, { videoId, parts }),
  ).rejects.toMatchObject({
    data: { code: "UPLOAD_REJECTED", message: expect.stringContaining("Unsupported video format") },
  });
  expect(bucket.objects.has(KEY)).toBe(false);
  expect((await video())?.status).toBe("failed");
});

async function seedExternalJob() {
  vi.stubEnv("CHUNKIFY_PROJECT_ACCESS_TOKEN", "token");
  return await seed({
    status: "processing",
    externalProcessing: { provider: "chunkify", attempt: "one", jobId: "job" },
  });
}

const scheduledPolls = (t: Awaited<ReturnType<typeof seed>>["t"]) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect())
      .filter((job) => job.name.includes("pollExternalJob"))
      .map((job) => job.args[0]),
  );

test("a status check that fails is logged without signed URLs and tried again", async () => {
  const { t, videoId, video } = await seedExternalJob();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("fetch", async () => {
    throw new Error("Can't read https://s3.test/cut.mp4?X-Amz-Signature=secret");
  });

  // `remaining: 0` is what calls scheduled before the limit existed carry.
  const args = { videoId, attempt: "one", remaining: 0 };
  await t.action(internal.videoActions.pollExternalJob, args);

  const logged = JSON.stringify(warn.mock.calls);
  expect(logged).toContain("Can't read https://s3.test/cut.mp4");
  expect(logged).not.toContain("secret");
  expect(await scheduledPolls(t)).toEqual([{ ...args, remaining: -1 }]);
  expect((await video())?.status).toBe("processing");
});

test("polling gives up after a day and says how to go on", async () => {
  const { t, videoId, video } = await seedExternalJob();
  vi.stubGlobal("fetch", async () => Response.json({ data: { status: "processing" } }));
  await t.action(internal.videoActions.pollExternalJob, {
    videoId,
    attempt: "one",
    remaining: -288,
  });
  expect(await video()).toMatchObject({
    status: "failed",
    uploadError: "Video processing took too long. Retry without re-uploading.",
    s3Key: KEY,
  });
  expect(await scheduledPolls(t)).toEqual([]);
});

type Seeded = Awaited<ReturnType<typeof seed>>;
const REPLACEMENT = "videos/example/replacement.mp4";

// Another client starts the upload over, the way replaceUpload does it.
const replaceUpload = async ({ t, videoId }: Awaited<ReturnType<typeof seed>>) => {
  bucket.sessions.set("replacement", REPLACEMENT);
  await t.mutation(internal.videoUploads.setUploadInfo, {
    videoId,
    s3Key: REPLACEMENT,
    fileSize: MULTIPART_SIZE + 100,
    contentType: "video/mp4",
    s3MultipartUploadId: "replacement",
    s3MultipartPartSizeBytes: MULTIPART_SIZE + 100,
    s3MultipartPartCount: 1,
  });
};

test.each([
  ["completeMultipartUpload", "video/mp4"],
  ["completeMultipartUpload", "text/plain"],
  ["markUploadComplete", "video/mp4"],
  ["markUploadComplete", "text/plain"],
] as const)(
  "%s of a replaced %s upload changes nothing about the new one",
  async (step, contentType) => {
    store(contentType);
    const seeded = await seed(step === "completeMultipartUpload" ? multipart : {});
    const { editor, videoId, video } = seeded;
    let replaced: Doc<"videos"> | null = null;
    bucket.beforeHead = async () => {
      await replaceUpload(seeded);
      replaced = await video();
    };

    await expect(
      step === "completeMultipartUpload"
        ? editor.action(api.videoActions.completeMultipartUpload, { videoId, parts })
        : editor.action(api.videoActions.markUploadComplete, { videoId }),
    ).rejects.toMatchObject({ data: { code: "UPLOAD_SUPERSEDED" } });

    expect(replaced).toMatchObject({ s3Key: REPLACEMENT, s3MultipartUploadId: "replacement" });
    expect(await video()).toEqual(replaced);
    expect(bucket.writes).toEqual([]);
    expect(bucket.sessions.get("replacement")).toBe(REPLACEMENT);
  },
);

// A client that names no upload leaves the argument out.
const named = (s3Key?: string) => (s3Key ? { s3Key } : {});
const uploadCalls = {
  signUploadParts: ({ editor, videoId }: Seeded, s3Key?: string) =>
    editor.action(api.videoActions.signUploadParts, { videoId, partNumbers: [1], ...named(s3Key) }),
  completeMultipartUpload: ({ editor, videoId }: Seeded, s3Key?: string) =>
    editor.action(api.videoActions.completeMultipartUpload, { videoId, parts, ...named(s3Key) }),
  markUploadComplete: ({ editor, videoId }: Seeded, s3Key?: string) =>
    editor.action(api.videoActions.markUploadComplete, { videoId, ...named(s3Key) }),
  abortVideoUpload: ({ editor, videoId }: Seeded, s3Key?: string) =>
    editor.action(api.videoActions.abortVideoUpload, { videoId, ...named(s3Key) }),
  markUploadFailed: ({ editor, videoId }: Seeded, s3Key?: string) =>
    editor.action(api.videoActions.markUploadFailed, { videoId, ...named(s3Key) }),
};
type UploadCall = keyof typeof uploadCalls;
const everyUploadCall = Object.keys(uploadCalls) as UploadCall[];
const givesUp = (call: UploadCall) => call === "abortVideoUpload" || call === "markUploadFailed";

test.each(everyUploadCall)("%s for a replaced upload leaves the new one alone", async (call) => {
  const seeded = await seed(multipart);
  await replaceUpload(seeded);
  // The new file is there too, so nothing but the key can stop the call.
  bucket.objects.set(REPLACEMENT, { size: MULTIPART_SIZE + 100, contentType: "video/mp4" });
  const replaced = await seeded.video();

  const reply = uploadCalls[call](seeded, KEY);
  if (givesUp(call)) await expect(reply).resolves.toEqual({ success: true });
  else await expect(reply).rejects.toMatchObject({ data: { code: "UPLOAD_SUPERSEDED" } });

  expect(await seeded.video()).toEqual(replaced);
  expect(bucket.writes).toEqual([]);
  expect(bucket.sessions.get("replacement")).toBe(REPLACEMENT);
});

test.each(everyUploadCall)("%s for an upload that was given up changes nothing", async (call) => {
  const seeded = await seed({ status: "failed", s3Key: undefined, uploadError: "Too large." });
  const before = await seeded.video();
  const reply = uploadCalls[call](seeded, KEY);
  if (givesUp(call)) await expect(reply).resolves.toEqual({ success: true });
  else {
    await expect(reply).rejects.toMatchObject({
      data: { code: "UPLOAD_REJECTED", message: "Too large." },
    });
  }
  expect(await seeded.video()).toEqual(before);
});

test.each(everyUploadCall.flatMap((call) => [[call, KEY] as const, [call, undefined] as const]))(
  "%s with the key %s acts on the upload the video has now",
  async (call, s3Key) => {
    useChunkify();
    vi.stubGlobal("fetch", async () => Response.json({ data: { id: "job" } }));
    bucket.sessions.set("session", KEY);
    if (call === "markUploadComplete") store();
    const seeded = await seed(call === "markUploadComplete" ? {} : multipart);
    const reply = await uploadCalls[call](seeded, s3Key);
    const video = await seeded.video();

    if (call === "signUploadParts") {
      expect(reply).toMatchObject({ parts: [{ partNumber: 1 }] });
      expect(video?.uploadUpdatedAt).toBeDefined();
    } else if (call === "completeMultipartUpload") {
      expect(bucket.objects.has(KEY)).toBe(true);
      expect(video?.s3MultipartUploadId).toBeUndefined();
    } else if (call === "markUploadComplete") {
      expect(video?.status).toBe("processing");
    } else {
      expect(video).toMatchObject({ status: "failed" });
      expect(bucket.writes).toEqual(["abort session"]);
    }
  },
);

test("an abort decided before the upload was replaced doesn't end the new one", async () => {
  const seeded = await seed(multipart);
  await replaceUpload(seeded);
  const replaced = await seeded.video();
  // What the action asks for after its own, now outdated, read of the video.
  await expect(
    seeded.t.mutation(internal.videoUploads.finalizeAbandonedUpload, {
      videoId: seeded.videoId,
      s3Key: KEY,
      uploadError: "Upload cancelled.",
    }),
  ).resolves.toEqual({ removedVersion: false, storage: { kind: "none" } });
  await seeded.t.mutation(internal.videoUploads.touchUploadActivity, {
    videoId: seeded.videoId,
    s3Key: KEY,
  });
  expect(await seeded.video()).toEqual(replaced);
});

test("completing an upload whose replacement already removed its file says so", async () => {
  const seeded = await seed(multipart);
  bucket.beforeHead = () => replaceUpload(seeded);
  await expect(
    seeded.editor.action(api.videoActions.completeMultipartUpload, {
      videoId: seeded.videoId,
      parts,
    }),
  ).rejects.toMatchObject({ data: { code: "UPLOAD_SUPERSEDED" } });
});

test("a repeated completion still says the upload was rejected", async () => {
  store("text/plain");
  const { editor, videoId } = await seed(multipart);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await expect(
      editor.action(api.videoActions.completeMultipartUpload, { videoId, parts }),
    ).rejects.toMatchObject({ data: { code: "UPLOAD_REJECTED" } });
  }
});

test("two uploads started in the same millisecond get their own keys", async () => {
  vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const { editor, videoId } = await seed({ s3Key: undefined });
  const start = () =>
    editor.action(api.videoActions.initiateVideoUpload, {
      videoId,
      filename: "cut.mp4",
      fileSize: 10,
      contentType: "video/mp4",
    });
  expect((await start()).key).not.toBe((await start()).key);
});

test("a full team can still retry a stored file, but not store a larger upload than it declared", async () => {
  store();
  const fill = ({ t, videoId }: Awaited<ReturnType<typeof seed>>) =>
    t.run(async (ctx) => {
      const video = await ctx.db.get(videoId);
      await ctx.db.insert("videos", {
        projectId: video!.projectId,
        uploadedByClerkId: "editor",
        uploaderName: "Editor",
        title: "Everything else",
        visibility: "private",
        publicId: "other",
        status: "ready",
        workflowStatus: "review",
        fileSize: 1024 ** 5,
      });
    });
  const complete = ({ editor, videoId }: Awaited<ReturnType<typeof seed>>) =>
    editor.action(api.videoActions.markUploadComplete, { videoId });

  // Its bytes count while it is failed, so the retry adds nothing.
  useChunkify();
  vi.stubGlobal("fetch", async () => Response.json({ data: { id: "job" } }));
  const retried = await seed({ status: "failed" });
  await fill(retried);
  const stored = () =>
    retried.t.run(async (ctx) =>
      countTeamStorageBytes(ctx, (await ctx.db.query("teams").first())!._id),
    );
  const before = await stored();
  expect(before).toBe(1024 ** 5 + MULTIPART_SIZE);
  await expect(complete(retried)).resolves.toEqual({ success: true });
  expect(await retried.video()).toMatchObject({ status: "processing", s3Key: KEY });
  expect(await stored()).toBe(before);

  // The last check failed before the real size was known.
  const larger = await seed({ status: "failed", fileSize: 1 });
  await fill(larger);
  vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(complete(larger)).rejects.toThrow(
    /Storage limit reached.*Retry processing without re-uploading/,
  );
  expect(bucket.objects.has(KEY)).toBe(true);
  expect(await larger.video()).toMatchObject({ status: "failed", s3Key: KEY });

  const fresh = await seed({ fileSize: 1 });
  await fill(fresh);
  await expect(complete(fresh)).rejects.toMatchObject({ data: { code: "UPLOAD_REJECTED" } });
  expect(bucket.objects.has(KEY)).toBe(false);
});

function useChunkify() {
  for (const name of [
    "CONVEX_SITE_URL",
    "REVIEW_MEDIA_SIGNING_KEY",
    "CHUNKIFY_PROJECT_ACCESS_TOKEN",
    "CHUNKIFY_STORAGE_ID",
  ]) {
    vi.stubEnv(name, "test");
  }
  vi.stubEnv("VIDEO_PROCESSOR", "chunkify");
}

test("a video that failed in processing keeps its original through an abort", async () => {
  store();
  useChunkify();
  const { t, editor, videoId, video } = await seedExternalJob();
  await t.mutation(internal.videoProcessing.publishExternalJob, { videoId, attempt: "one" });
  const failed = await video();

  await expect(editor.action(api.videoActions.abortVideoUpload, { videoId })).resolves.toEqual({
    success: true,
  });
  expect(bucket.writes).toEqual([]);
  expect(await video()).toEqual(failed);

  vi.stubGlobal("fetch", async () => Response.json({ data: { id: "job-two" } }));
  await editor.action(api.videoActions.markUploadComplete, { videoId });
  expect(await video()).toMatchObject({
    status: "processing",
    externalProcessing: { jobId: "job-two" },
  });
});

test("a failure before the provider is called can be retried, and its cause is logged", async () => {
  store();
  useChunkify();
  const { editor, videoId, video } = await seed({});
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const request = vi.fn(async () => Response.json({ data: { id: "job" } }));
  vi.stubGlobal("fetch", request);

  bucket.signError = new Error("Can't sign https://s3.test/cut.mp4?X-Amz-Signature=secret");
  await expect(editor.action(api.videoActions.markUploadComplete, { videoId })).rejects.toThrow(
    "Retry processing without re-uploading",
  );
  expect(request).not.toHaveBeenCalled();
  expect(await video()).toMatchObject({ status: "failed", s3Key: KEY });
  expect(JSON.stringify(logged.mock.calls)).toContain("Can't sign https://s3.test/cut.mp4");
  expect(JSON.stringify(logged.mock.calls)).not.toContain("secret");

  bucket.signError = null;
  await editor.action(api.videoActions.markUploadComplete, { videoId });
  expect(await video()).toMatchObject({
    status: "processing",
    externalProcessing: { jobId: "job" },
  });
});

test("a lapsed subscription is named, and the file stays for a retry", async () => {
  store();
  const { t, editor, videoId, video } = await seed({});
  vi.spyOn(console, "error").mockImplementation(() => {});
  await t.run(async (ctx) => {
    const team = await ctx.db.query("teams").first();
    await ctx.db.patch(team!._id, { compPlan: undefined });
  });
  await expect(editor.action(api.videoActions.markUploadComplete, { videoId })).rejects.toThrow(
    /subscription is required.*Retry processing without re-uploading/,
  );
  expect(bucket.objects.has(KEY)).toBe(true);
  expect(await video()).toMatchObject({ status: "failed", s3Key: KEY });
});

test("a submission the provider never confirmed ends, and can be retried", async () => {
  vi.useFakeTimers();
  try {
    store();
    useChunkify();
    const { t, editor, videoId, video } = await seed({});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", async () => {
      throw new Error("The connection was reset");
    });
    await editor.action(api.videoActions.markUploadComplete, { videoId });
    expect((await video())?.status).toBe("processing");

    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
    expect(await video()).toMatchObject({
      status: "failed",
      s3Key: KEY,
      uploadError: "Video processing didn't start. Retry processing without re-uploading.",
    });
    expect(bucket.objects.has(KEY)).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test("a confirmed job isn't ended by the wait for its confirmation", async () => {
  const { t, videoId, video } = await seedExternalJob();
  await t.mutation(internal.videoProcessing.failUnconfirmedExternalJob, {
    videoId,
    attempt: "one",
  });
  expect((await video())?.status).toBe("processing");
});
