import { useAction, useConvex, useMutation } from "convex/react";
import { useCallback, useRef, useState } from "react";
import { api } from "@convex/_generated/api";
import { Id } from "@convex/_generated/dataModel";
import type { UploadStatus } from "@/components/upload/UploadProgress";
import { buildFileFingerprint, isFileTooLarge, formatMaxUploadSize } from "@/lib/uploadLimits";
import {
  deleteUploadResumeSession,
  findUploadResumeSessionByFingerprint,
  loadUploadResumeSession,
  type MultipartUploadResumeSession,
  type UploadCreationIntent,
  uploadCreationIntentsMatch,
} from "@/lib/uploadResumeDb";
import { describeUploadFailure, type UploadFailure } from "@/lib/uploadFailure";
import { createAsyncTaskQueue, startVideoProcessing, uploadVideoFile } from "@/lib/videoUpload";

// Multipart uploads already use four parallel part PUTs, so two files bound the browser at eight.
const UPLOAD_FILE_CONCURRENCY = 2;

export interface ManagedUploadItem {
  id: string;
  teamSlug?: string;
  projectId: Id<"projects">;
  creationIntent: UploadCreationIntent;
  file: File;
  videoId?: Id<"videos">;
  /** Names this upload to the server: the video may get another one meanwhile. */
  s3Key?: string;
  progress: number;
  status: UploadStatus;
  error?: string;
  bytesPerSecond?: number;
  estimatedSecondsRemaining?: number | null;
  abortController?: AbortController;
  resuming?: boolean;
  canRetryProcessing?: boolean;
}

function createUploadId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2);
}

function createQueuedUpload(
  projectId: Id<"projects">,
  file: File,
  creationIntent: UploadCreationIntent,
  teamSlug?: string,
) {
  const tooLarge = isFileTooLarge(file.size);
  return {
    id: createUploadId(),
    teamSlug,
    projectId,
    creationIntent,
    file,
    progress: 0,
    status: tooLarge ? ("error" as const) : ("pending" as const),
    error: tooLarge
      ? `Video file is too large. Maximum size is ${formatMaxUploadSize()}.`
      : undefined,
    abortController: new AbortController(),
  } satisfies ManagedUploadItem;
}

function throwIfCancelled(signal: AbortSignal) {
  if (signal.aborted) throw new Error("Upload cancelled");
}

/** What this device kept about the video's upload, if it was started for the same purpose. */
async function loadMatchingResumeSession(videoId: Id<"videos">, intent: UploadCreationIntent) {
  const session = await loadUploadResumeSession(videoId);
  if (!session || uploadCreationIntentsMatch(session, intent)) return session;
  await deleteUploadResumeSession(videoId);
  return undefined;
}

export function useVideoUploadManager() {
  const convex = useConvex();
  const createVideo = useMutation(api.videos.create);
  const createVersion = useMutation(api.videos.createVersion);
  const initiateVideoUpload = useAction(api.videoActions.initiateVideoUpload);
  const signUploadParts = useAction(api.videoActions.signUploadParts);
  const completeMultipartUpload = useAction(api.videoActions.completeMultipartUpload);
  const markUploadComplete = useAction(api.videoActions.markUploadComplete);
  const markUploadFailed = useAction(api.videoActions.markUploadFailed);
  const abortVideoUpload = useAction(api.videoActions.abortVideoUpload);
  const [uploads, setUploads] = useState<ManagedUploadItem[]>([]);
  const uploadsRef = useRef<ManagedUploadItem[]>([]);
  const claimedResumeVideoIdsRef = useRef(new Set<Id<"videos">>());
  const uploadQueueRef = useRef<ReturnType<typeof createAsyncTaskQueue> | null>(null);
  uploadQueueRef.current ??= createAsyncTaskQueue(UPLOAD_FILE_CONCURRENCY);
  const uploadQueue = uploadQueueRef.current;

  const updateUploads = useCallback(
    (updater: (currentUploads: ManagedUploadItem[]) => ManagedUploadItem[]) => {
      setUploads((currentUploads) => {
        const nextUploads = updater(currentUploads);
        uploadsRef.current = nextUploads;
        return nextUploads;
      });
    },
    [],
  );

  const patchUpload = useCallback(
    (uploadId: string, changes: Partial<ManagedUploadItem>) => {
      updateUploads((prev) =>
        prev.map((upload) => (upload.id === uploadId ? { ...upload, ...changes } : upload)),
      );
    },
    [updateUploads],
  );

  const removeUpload = useCallback(
    (uploadId: string) => {
      updateUploads((prev) => prev.filter((upload) => upload.id !== uploadId));
    },
    [updateUploads],
  );

  /** Shows the upload as complete for a moment, then takes it off the list. */
  const finishUpload = useCallback(
    ({ id, creationIntent }: ManagedUploadItem) => {
      patchUpload(id, { status: "complete", progress: 100, resuming: false });
      setTimeout(() => removeUpload(id), creationIntent.kind === "version" ? 10_000 : 3000);
    },
    [patchUpload, removeUpload],
  );

  /** Whether the video of an earlier attempt still waits for its file. */
  const isAwaitingFile = useCallback(
    async (videoId: Id<"videos">) => {
      const context = await convex.query(api.workspace.resolveContext, { videoId });
      if (!context?.video) return false;
      const { status } = await convex.query(api.videos.get, { videoId });
      return status === "uploading" || status === "failed";
    },
    [convex],
  );

  /** Finds an unfinished upload of the same file and claims it, so only one copy continues it. */
  const claimEarlierUpload = useCallback(
    async (fingerprint: string, intent: UploadCreationIntent, signal: AbortSignal) => {
      const session = await findUploadResumeSessionByFingerprint(fingerprint, intent);
      throwIfCancelled(signal);
      if (!session || claimedResumeVideoIdsRef.current.has(session.videoId)) return undefined;

      const awaitingFile = await isAwaitingFile(session.videoId);
      throwIfCancelled(signal);
      if (!awaitingFile) {
        await deleteUploadResumeSession(session.videoId);
        return undefined;
      }
      // Another copy of this file may have claimed it while we asked.
      if (claimedResumeVideoIdsRef.current.has(session.videoId)) return undefined;
      claimedResumeVideoIdsRef.current.add(session.videoId);
      return session;
    },
    [isAwaitingFile],
  );

  const createVideoFor = useCallback(
    async (file: File, intent: UploadCreationIntent) => {
      const fileInfo = { fileSize: file.size, contentType: file.type || "video/mp4" };
      if (intent.kind === "version") {
        const created = await createVersion({ sourceVideoId: intent.sourceVideoId, ...fileInfo });
        return created.videoId;
      }
      return await createVideo({
        projectId: intent.projectId,
        title: file.name.replace(/\.[^/.]+$/, ""),
        ...fileInfo,
      });
    },
    [createVideo, createVersion],
  );

  /** Removes what a failed upload leaves behind, here and on the server. */
  const cleanUpFailedUpload = useCallback(
    async (kind: UploadFailure["kind"], videoId: Id<"videos">, s3Key: string | undefined) => {
      if (kind === "cancelled" || kind === "rejected" || kind === "nothing-stored") {
        await deleteUploadResumeSession(videoId);
      }
      if (kind === "cancelled") {
        await abortVideoUpload({ videoId, s3Key }).catch(console.error);
      } else if (kind === "nothing-stored") {
        await markUploadFailed({ videoId, s3Key }).catch(console.error);
      }
    },
    [abortVideoUpload, markUploadFailed],
  );

  const processUpload = useCallback(
    async (queuedUpload: ManagedUploadItem) => {
      const { id: uploadId, file, creationIntent, abortController } = queuedUpload;
      if (!abortController || abortController.signal.aborted || queuedUpload.status === "error") {
        return undefined;
      }
      const { signal } = abortController;
      let earlierUpload: MultipartUploadResumeSession | undefined;
      let videoId: Id<"videos"> | undefined;
      let s3Key: string | undefined;

      try {
        const fileFingerprint = await buildFileFingerprint(file);
        throwIfCancelled(signal);
        earlierUpload = await claimEarlierUpload(fileFingerprint, creationIntent, signal);
        patchUpload(uploadId, { resuming: Boolean(earlierUpload) });

        videoId = earlierUpload?.videoId ?? (await createVideoFor(file, creationIntent));
        throwIfCancelled(signal);
        const resumeSession =
          (await loadMatchingResumeSession(videoId, creationIntent)) ?? earlierUpload;
        // Until the server answers, a resumed upload is the one it was before.
        s3Key = resumeSession?.s3Key;
        patchUpload(uploadId, {
          videoId,
          s3Key,
          status: "uploading",
          resuming: Boolean(resumeSession),
        });

        await uploadVideoFile({
          file,
          creationIntent,
          videoId,
          actions: {
            initiateVideoUpload,
            signUploadParts,
            completeMultipartUpload,
            markUploadComplete,
          },
          signal,
          resumeSession,
          fileFingerprint,
          onInitiated: (key) => {
            s3Key = key;
            patchUpload(uploadId, { s3Key });
          },
          onResumingChange: (resuming) => patchUpload(uploadId, { resuming }),
          onProgress: ({ progress, bytesPerSecond, estimatedSecondsRemaining }) =>
            patchUpload(uploadId, { progress, bytesPerSecond, estimatedSecondsRemaining }),
          onProcessing: () =>
            patchUpload(uploadId, {
              status: "processing",
              progress: 100,
              bytesPerSecond: 0,
              estimatedSecondsRemaining: 0,
            }),
        });

        finishUpload(queuedUpload);
        return videoId;
      } catch (error) {
        const { kind, message } = describeUploadFailure(error, signal.aborted);
        if (kind === "cancelled") {
          removeUpload(uploadId);
        } else {
          patchUpload(uploadId, {
            status: "error",
            error: message,
            canRetryProcessing: kind === "retry-processing",
          });
        }
        if (videoId) await cleanUpFailedUpload(kind, videoId, s3Key);
        return undefined;
      } finally {
        if (earlierUpload) claimedResumeVideoIdsRef.current.delete(earlierUpload.videoId);
      }
    },
    [
      initiateVideoUpload,
      signUploadParts,
      completeMultipartUpload,
      markUploadComplete,
      claimEarlierUpload,
      createVideoFor,
      cleanUpFailedUpload,
      patchUpload,
      removeUpload,
      finishUpload,
    ],
  );

  const uploadFilesToProject = useCallback(
    async (projectId: Id<"projects">, files: File[], teamSlug?: string) => {
      const queuedUploads = files.map((file) =>
        createQueuedUpload(projectId, file, { kind: "standalone", projectId }, teamSlug),
      );

      updateUploads((prev) => [...prev, ...queuedUploads]);
      await Promise.all(
        queuedUploads.map((upload) =>
          upload.status === "error"
            ? Promise.resolve(undefined)
            : uploadQueue.add(() => processUpload(upload)),
        ),
      );
    },
    [processUpload, updateUploads, uploadQueue],
  );

  const uploadNewVersion = useCallback(
    async (
      sourceVideoId: Id<"videos">,
      versionStackId: Id<"videos">,
      projectId: Id<"projects">,
      file: File,
      teamSlug?: string,
    ) => {
      const queuedUpload = createQueuedUpload(
        projectId,
        file,
        {
          kind: "version" as const,
          sourceVideoId,
          versionStackId,
        },
        teamSlug,
      );

      updateUploads((prev) => [...prev, queuedUpload]);
      if (queuedUpload.status === "error") return undefined;
      return await uploadQueue.add(() => processUpload(queuedUpload));
    },
    [processUpload, updateUploads, uploadQueue],
  );

  const cancelUpload = useCallback(
    (uploadId: string) => {
      const upload = uploadsRef.current.find((item) => item.id === uploadId);
      // Dismissing an error isn't cancelling: what is stored can still be used.
      if (upload && upload.status !== "error") {
        upload.abortController?.abort();
        if (upload.videoId) {
          abortVideoUpload({ videoId: upload.videoId, s3Key: upload.s3Key }).catch(console.error);
          deleteUploadResumeSession(upload.videoId).catch(console.error);
        }
      }
      removeUpload(uploadId);
    },
    [abortVideoUpload, removeUpload],
  );

  const retryProcessing = useCallback(
    async (uploadId: string) => {
      const upload = uploadsRef.current.find((item) => item.id === uploadId);
      if (!upload?.videoId || !upload.canRetryProcessing) return;

      patchUpload(uploadId, {
        status: "processing",
        error: undefined,
        canRetryProcessing: false,
      });

      try {
        // No key: this is about the file the video has now.
        await startVideoProcessing(markUploadComplete, upload.videoId);
        await deleteUploadResumeSession(upload.videoId);
        finishUpload(upload);
      } catch (error) {
        const { kind, message } = describeUploadFailure(error, false);
        if (kind === "rejected") await deleteUploadResumeSession(upload.videoId);
        patchUpload(uploadId, {
          status: "error",
          error: message,
          canRetryProcessing: kind === "retry-processing",
        });
      }
    },
    [markUploadComplete, patchUpload, finishUpload],
  );

  return {
    uploads,
    uploadFilesToProject,
    uploadNewVersion,
    cancelUpload,
    retryProcessing,
  };
}
