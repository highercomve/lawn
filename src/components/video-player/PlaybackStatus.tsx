import { Button } from "@/components/ui/button";
import type { PlaybackSession } from "@/lib/usePlaybackSession";

const ERROR_MESSAGES = {
  session: "Unable to load playback session.",
  stream: "Unable to load the stream.",
};

/** The bar above a viewer's player while its stream is repaired, or can't be. */
export function PlaybackNotice({ playback }: { playback: PlaybackSession }) {
  const { isLoading, error, retry } = playback;
  if (!isLoading && !error) return null;

  return (
    <div
      className="flex flex-shrink-0 items-center justify-between gap-3 bg-[#2a2114] px-4 py-2 text-sm text-[#fff1d5]"
      role="status"
      aria-live="polite"
    >
      <span>{isLoading || !error ? "Repairing playback…" : ERROR_MESSAGES[error]}</span>
      {!isLoading ? (
        <Button variant="outline" size="sm" onClick={retry}>
          Retry
        </Button>
      ) : null}
    </div>
  );
}

/** What a viewer sees instead of the player while there is no stream yet. */
export function PlaybackPlaceholder({ playback }: { playback: PlaybackSession }) {
  const { isLoading, error, retry } = playback;

  if (error) {
    return (
      <>
        <p role="alert" className="text-sm font-medium text-white/85">
          {ERROR_MESSAGES[error]}
        </p>
        <Button variant="primary" onClick={retry}>
          Retry
        </Button>
      </>
    );
  }

  return (
    <>
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/20 border-t-white/80" />
      <p className="text-sm font-medium text-white/85">
        {isLoading ? "Loading stream..." : "Preparing stream..."}
      </p>
    </>
  );
}
