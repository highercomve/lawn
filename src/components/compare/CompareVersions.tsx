import { useCallback, useEffect, useEffectEvent, useState, type RefObject } from "react";
import { useAction } from "convex/react";
import { ChevronLeft, ChevronRight, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn, formatTimestamp } from "@/lib/utils";
import { useHlsVideo } from "./useHlsVideo";
import { useSyncedPlayback } from "./useSyncedPlayback";

type Version = { _id: Id<"videos">; versionNumber: number; status: string };
const RATES = [0.25, 0.5, 1, 1.5, 2];

/** Two versions of a video with one set of controls, side by side or one over the other. */
export function CompareVersions({
  versions,
  currentId,
  onClose,
}: {
  versions: Version[];
  currentId: Id<"videos">;
  onClose: () => void;
}) {
  const ready = versions
    .filter(({ status }) => status === "ready")
    .sort((a, b) => a.versionNumber - b.versionNumber);
  // The current one on the right, and the one before it on the left.
  const at = Math.max(
    1,
    ready.findIndex(({ _id }) => _id === currentId),
  );
  const [leftId, setLeftId] = useState(ready[at - 1]?._id);
  const [rightId, setRightId] = useState(ready[at]?._id);
  const [over, setOver] = useState(false);
  const [divider, setDivider] = useState(50);
  const [sound, setSound] = useState<"left" | "right" | "off">("right");
  const playback = useSyncedPlayback();
  const { playing, time, duration, toggle, step, seek } = playback;

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest("select, input, button") && event.key === " ") return;
    if (target.closest("select, input[type=range]")) return;
    const actions: Record<string, () => void> = {
      " ": toggle,
      ArrowLeft: () => step(event.shiftKey ? -10 : -1),
      ArrowRight: () => step(event.shiftKey ? 10 : 1),
    };
    const action = actions[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  });
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const left = ready.find(({ _id }) => _id === leftId);
  const right = ready.find(({ _id }) => _id === rightId);
  // Deleted meanwhile, by someone else or in another tab.
  const gone = !left || !right;
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (gone) close();
  }, [gone]);
  if (!left || !right) return null;
  const pane = (side: "left" | "right") => {
    const version = side === "left" ? left : right;
    return (
      <Pane
        key={side}
        videoRef={side === "left" ? playback.firstRef : playback.secondRef}
        videoId={version._id}
        label={`v${version.versionNumber}`}
        muted={sound !== side}
        time={time}
        onDuration={(value) => playback.onDuration(side === "left" ? 0 : 1, value)}
        labelSide={over ? side : "left"}
        className={over ? "absolute inset-0" : "min-h-0 min-w-0 flex-1"}
        clip={over && side === "right" ? `inset(0 0 0 ${divider}%)` : undefined}
      />
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="flex h-[100dvh] w-screen max-w-none flex-col gap-0 border-0 bg-black p-0 text-white sm:max-w-none"
        // On the player itself: keys belong to it, not to the button behind or the first control.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-white/20 py-3 pr-14 pl-4">
          <DialogTitle className="text-base text-white! normal-case">Compare versions</DialogTitle>
          <DialogDescription className="sr-only">
            Space plays and pauses both. Left and right arrows step one frame, with Shift ten.
          </DialogDescription>
          <VersionSelect label="Left" versions={ready} value={left._id} onChange={setLeftId} />
          <VersionSelect label="Right" versions={ready} value={right._id} onChange={setRightId} />
          <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-bold">
            <input
              type="checkbox"
              checked={over}
              onChange={(event) => setOver(event.target.checked)}
              className="h-4 w-4"
            />
            One over the other
          </label>
        </div>

        <div
          className={cn(
            "relative min-h-0 flex-1 bg-black",
            !over && "flex flex-col gap-1 sm:flex-row",
          )}
        >
          {pane("left")}
          {pane("right")}
          {over && (
            <>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 w-0.5 bg-white"
                style={{ left: `${divider}%` }}
              />
              <input
                type="range"
                min={0}
                max={100}
                value={divider}
                aria-label="Divider between the two versions"
                onChange={(event) => setDivider(Number(event.target.value))}
                className="absolute inset-x-4 bottom-3 accent-white"
              />
            </>
          )}
          {playback.waiting && (
            <p
              role="status"
              className="absolute top-3 left-1/2 -translate-x-1/2 bg-black/80 px-3 py-1 text-sm"
            >
              Loading…
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-white/20 px-4 py-3">
          <Control label="Back one frame" onClick={() => step(-1)}>
            <ChevronLeft className="h-5 w-5" />
          </Control>
          <Control label={playing ? "Pause" : "Play both"} onClick={toggle}>
            {playing ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />}
          </Control>
          <Control label="Forward one frame" onClick={() => step(1)}>
            <ChevronRight className="h-5 w-5" />
          </Control>
          <span className="text-sm tabular-nums">
            {formatTimestamp(time)} / {formatTimestamp(duration)}
          </span>
          <input
            type="range"
            min={0}
            max={duration || 1}
            step={0.01}
            value={time}
            aria-label="Time"
            onChange={(event) => seek(Number(event.target.value))}
            className="order-last w-full accent-white sm:order-none sm:w-auto sm:flex-1"
          />
          <label className="flex items-center gap-2 text-sm">
            <span className="sr-only">Speed</span>
            <select
              value={playback.rate}
              onChange={(event) => playback.setRate(Number(event.target.value))}
              className="h-9 border border-white/40 bg-black px-2"
            >
              {RATES.map((rate) => (
                <option key={rate} value={rate}>
                  {rate}x
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm">
            {sound === "off" ? (
              <VolumeX className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Volume2 className="h-4 w-4" aria-hidden="true" />
            )}
            <span className="sr-only">Sound</span>
            <select
              value={sound}
              onChange={(event) => setSound(event.target.value as typeof sound)}
              className="h-9 border border-white/40 bg-black px-2"
            >
              <option value="left">v{left.versionNumber} sound</option>
              <option value="right">v{right.versionNumber} sound</option>
              <option value="off">No sound</option>
            </select>
          </label>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Control({
  label,
  children,
  onClick,
}: {
  label: string;
  children: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="flex h-10 w-10 items-center justify-center border border-white/40 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
    >
      {children}
    </button>
  );
}

function VersionSelect({
  label,
  versions,
  value,
  onChange,
}: {
  label: string;
  versions: Version[];
  value: Id<"videos">;
  onChange: (id: Id<"videos">) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      {label}
      <select
        value={value}
        onChange={(event) => onChange(event.target.value as Id<"videos">)}
        className="h-9 border border-white/40 bg-black px-2"
      >
        {versions.map((version) => (
          <option key={version._id} value={version._id}>
            v{version.versionNumber}
          </option>
        ))}
      </select>
    </label>
  );
}

function Pane({
  videoRef,
  videoId,
  label,
  labelSide,
  muted,
  time,
  onDuration,
  className,
  clip,
}: {
  videoRef: RefObject<HTMLVideoElement | null>;
  videoId: Id<"videos">;
  label: string;
  labelSide: "left" | "right";
  muted: boolean;
  time: number;
  onDuration: (seconds: number) => void;
  className: string;
  clip?: string;
}) {
  const getSession = useAction(api.videoActions.getPlaybackSession);
  const [attempt, setAttempt] = useState(0);
  const [session, setSession] = useState<{ key: string; url?: string; failed?: boolean }>();
  const key = `${videoId}:${attempt}`;
  const current = session?.key === key ? session : undefined;
  useEffect(() => {
    let stale = false;
    getSession({ videoId }).then(
      ({ url }) => !stale && setSession({ key, url }),
      () => !stale && setSession({ key, failed: true }),
    );
    return () => {
      stale = true;
    };
  }, [getSession, key, videoId]);
  const fail = useCallback(() => setSession({ key, failed: true }), [key]);
  useHlsVideo(videoRef, current?.url, fail);

  return (
    <div className={cn("relative overflow-hidden bg-black", className)} style={{ clipPath: clip }}>
      <video
        ref={videoRef}
        muted={muted}
        playsInline
        preload="auto"
        className="absolute inset-0 h-full w-full object-contain"
        onLoadedMetadata={(event) => {
          onDuration(event.currentTarget.duration);
          // A version chosen later starts where the other one is.
          event.currentTarget.currentTime = Math.min(time, event.currentTarget.duration);
        }}
      />
      <span
        className={cn(
          "absolute top-3 bg-black/75 px-2 py-1 text-sm font-bold",
          labelSide === "left" ? "left-3" : "right-3",
        )}
      >
        {label}
      </span>
      {current?.failed && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70">
          <p className="text-sm">This version couldn&apos;t be loaded.</p>
          <Button size="sm" variant="secondary" onClick={() => setAttempt(attempt + 1)}>
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}
