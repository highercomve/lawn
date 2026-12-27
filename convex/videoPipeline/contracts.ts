export type ProcessingStatus =
  | { status: "preparing" }
  | { status: "errored"; message: string }
  | { status: "ready"; playbackReference: string; duration?: number; posterUrl: string };

export interface VideoProcessor {
  submit(input: { videoId: string; attempt: string; sourceUrl: string }): Promise<{ id: string }>;
  check(jobId: string): Promise<ProcessingStatus>;
}
