import {
  getUploadErrorCode,
  getUploadErrorMessage,
  ProcessingRetryError,
  ResumableUploadError,
} from "@/lib/videoUpload";

/**
 * What a failed upload leaves behind, and so what the client still has to do:
 * - rejected: the server has given it up; only this device's resume record is left.
 * - superseded: a newer upload took its place; nothing here may be touched.
 * - cancelled: the person stopped it, so it is removed.
 * - retry-processing: the file is stored and only has to be processed.
 * - resumable: what was sent is stored; adding the file again continues.
 * - nothing-stored: the empty video has to be marked as failed.
 */
export type UploadFailure = {
  kind:
    "rejected" | "superseded" | "cancelled" | "retry-processing" | "resumable" | "nothing-stored";
  message: string;
};

export function describeUploadFailure(error: unknown, cancelled: boolean): UploadFailure {
  const message = getUploadErrorMessage(error, "Upload failed.");
  // The server's answer comes first: cancelling a replaced upload would remove
  // the one that replaced it.
  const code = getUploadErrorCode(error);
  if (code === "UPLOAD_REJECTED") return { kind: "rejected", message };
  if (code === "UPLOAD_SUPERSEDED") return { kind: "superseded", message };
  if (cancelled) return { kind: "cancelled", message };
  if (error instanceof ProcessingRetryError) return { kind: "retry-processing", message };
  if (error instanceof ResumableUploadError) {
    return { kind: "resumable", message: `${message} Add the same file again to continue.` };
  }
  return { kind: "nothing-stored", message };
}
