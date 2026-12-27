import test from "node:test";
import assert from "node:assert/strict";
import { ConvexError } from "convex/values";
import type { MultipartUploadResumeSession } from "@/lib/uploadResumeDb";
import type { Id } from "@convex/_generated/dataModel";
import { describeUploadFailure, type UploadFailure } from "@/lib/uploadFailure";
import {
  createAsyncTaskQueue,
  createFrameCoalescedPublisher,
  ResumableUploadError,
  uploadVideoFile,
  type InitiateVideoUploadResult,
  type VideoUploadActions,
} from "@/lib/videoUpload";

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
}

test("the upload queue starts at most two files at a time", async () => {
  const queue = createAsyncTaskQueue(2);
  const gates = Array.from({ length: 5 }, deferred);
  const started: number[] = [];
  let active = 0;
  let maxActive = 0;

  const uploads = gates.map((gate, index) =>
    queue.add(async () => {
      started.push(index);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await gate.promise;
      active -= 1;
      return index;
    }),
  );

  await flushMicrotasks();
  assert.deepEqual(started, [0, 1]);

  gates[0].resolve();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.deepEqual(started, [0, 1, 2]);

  for (const gate of gates) gate.resolve();
  assert.deepEqual(await Promise.all(uploads), [0, 1, 2, 3, 4]);
  assert.equal(maxActive, 2);
});

test("a failed queued upload releases its slot for the next file", async () => {
  const queue = createAsyncTaskQueue(1);
  const first = queue.add(async () => {
    throw new Error("failed");
  });
  const second = queue.add(async () => "uploaded");

  await assert.rejects(first, /failed/);
  assert.equal(await second, "uploaded");
});

test("progress publication coalesces updates and flushes the final value", () => {
  const published: number[] = [];
  const scheduledFrames: Array<() => void> = [];
  const publisher = createFrameCoalescedPublisher(
    (progress: number) => published.push(progress),
    (callback) => {
      let active = true;
      scheduledFrames.push(() => {
        if (active) callback();
      });
      return () => {
        active = false;
      };
    },
  );

  publisher.publish(10);
  publisher.publish(25);
  assert.deepEqual(published, []);
  assert.equal(scheduledFrames.length, 1);

  scheduledFrames[0]();
  assert.deepEqual(published, [25]);

  publisher.publish(60);
  const supersededFrame = scheduledFrames[1];
  publisher.flush(100);
  supersededFrame();
  assert.deepEqual(published, [25, 100]);

  publisher.publish(50);
  const cancelledFrame = scheduledFrames[2];
  publisher.cancel();
  cancelledFrame();
  assert.deepEqual(published, [25, 100]);
});

// What the Convex client throws when the socket drops during an action.
const connectionLost = () => new Error("Connection lost while action was in flight");

const uploadedParts: InitiateVideoUploadResult = {
  strategy: "multipart",
  key: "videos/video_1/cut.mp4",
  uploadId: "upload",
  partSizeBytes: 4,
  partCount: 1,
  uploadedParts: [{ partNumber: 1, etag: "etag" }],
};

/** Finishes an upload whose bytes are all in storage already. */
function finishUpload(
  actions: Partial<VideoUploadActions>,
  resumeSession?: MultipartUploadResumeSession,
) {
  const projectId = "project_1" as Id<"projects">;
  return uploadVideoFile({
    file: new File(["file"], "cut.mp4", { type: "video/mp4" }),
    creationIntent: { kind: "standalone", projectId },
    videoId: "video_1" as Id<"videos">,
    actions: {
      initiateVideoUpload: async () => uploadedParts,
      signUploadParts: async () => ({ parts: [] }),
      completeMultipartUpload: async () => ({ success: true }),
      markUploadComplete: async () => ({ success: true }),
      ...actions,
    },
    signal: new AbortController().signal,
    onProgress: () => undefined,
    fileFingerprint: "fingerprint",
    resumeSession,
  });
}

const failsAs =
  (kind: UploadFailure["kind"], cancelled = false) =>
  (error: unknown) => {
    assert.equal(describeUploadFailure(error, cancelled).kind, kind);
    return true;
  };

test("a lost reply to a completion action is asked for again", async () => {
  const calls = { completeMultipartUpload: 0, markUploadComplete: 0 };
  const loseFirstReply = (name: keyof typeof calls) => async () => {
    calls[name] += 1;
    if (calls[name] === 1) throw connectionLost();
    return { success: true };
  };

  await finishUpload({
    completeMultipartUpload: loseFirstReply("completeMultipartUpload"),
    markUploadComplete: loseFirstReply("markUploadComplete"),
  });

  assert.deepEqual(calls, { completeMultipartUpload: 2, markUploadComplete: 2 });
});

test("every call about an upload names it by its key", async () => {
  const keys: Array<string | undefined> = [];
  const record = async ({ s3Key }: { s3Key?: string }) => {
    keys.push(s3Key);
    return { success: true, parts: [] };
  };

  await assert.rejects(
    finishUpload({
      initiateVideoUpload: async () => ({ ...uploadedParts, uploadedParts: [] }),
      signUploadParts: record,
    }),
    failsAs("resumable"),
  );
  await finishUpload({ completeMultipartUpload: record, markUploadComplete: record });

  assert.deepEqual(keys, Array(3).fill(uploadedParts.key));
});

test("a connection that stays down while starting processing never counts as a failed upload", async () => {
  let calls = 0;
  const upload = finishUpload({
    markUploadComplete: async () => {
      calls += 1;
      throw connectionLost();
    },
  });

  // Dismissing a processing retry leaves the video alone; other errors delete it.
  await assert.rejects(upload, failsAs("retry-processing"));
  assert.equal(calls, 3);
});

test("a connection that stays down while joining the parts leaves a resumable upload", async () => {
  await assert.rejects(
    finishUpload({
      completeMultipartUpload: async () => {
        throw connectionLost();
      },
    }),
    failsAs("resumable"),
  );
});

test("only the server's code ends an upload whose bytes are stored", async () => {
  const passing = [
    new Error("[CONVEX A(videoActions)] Server Error"),
    new ConvexError("An active subscription is required."),
  ];
  const coded = (code: string) => new ConvexError({ code, message: "Because." });
  const failWith = (error: unknown) => async () => {
    throw error;
  };

  for (const error of passing) {
    await assert.rejects(
      finishUpload({ completeMultipartUpload: failWith(error) }),
      failsAs("resumable"),
    );
    await assert.rejects(
      finishUpload({ markUploadComplete: failWith(error) }),
      failsAs("retry-processing"),
    );
  }
  for (const action of ["completeMultipartUpload", "markUploadComplete"] as const) {
    let calls = 0;
    const reject = async () => {
      calls += 1;
      throw coded("UPLOAD_REJECTED");
    };
    await assert.rejects(finishUpload({ [action]: reject }), failsAs("rejected"));
    assert.equal(calls, 1);
    await assert.rejects(
      finishUpload({ [action]: failWith(coded("UPLOAD_SUPERSEDED")) }),
      failsAs("superseded"),
    );
  }
});

test("failing to start again keeps the parts of the earlier attempt", async () => {
  const initiateVideoUpload = async () => {
    throw new Error("Failed to fetch");
  };
  const resumeSession = { videoId: "video_1" } as MultipartUploadResumeSession;

  await assert.rejects(finishUpload({ initiateVideoUpload }), failsAs("nothing-stored"));
  await assert.rejects(finishUpload({ initiateVideoUpload }, resumeSession), failsAs("resumable"));
});

test("cancelling removes the upload, unless a newer one took its place", () => {
  const superseded = new ConvexError({ code: "UPLOAD_SUPERSEDED", message: "Replaced." });

  assert.ok(failsAs("cancelled", true)(new Error("Upload cancelled")));
  assert.ok(failsAs("cancelled", true)(new ResumableUploadError(new Error("x"))));
  assert.deepEqual(describeUploadFailure(superseded, true), {
    kind: "superseded",
    message: "Replaced.",
  });
});
