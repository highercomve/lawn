export type ProcessingStatus =
  | { status: "preparing" }
  | { status: "errored"; message: string }
  | { status: "ready"; playbackReference: string; duration?: number; posterUrl: string };

export interface VideoProcessor {
  submit(input: { videoId: string; sourceUrl: string }): Promise<{ id: string }>;
  check(jobId: string): Promise<ProcessingStatus>;
}

export type PlaybackSession = { url: string; posterUrl: string };

export interface VideoDelivery {
  resolve(input: { assetId?: string | null; playbackId: string }): Promise<{
    reference: string;
    session: PlaybackSession;
  }>;
}
