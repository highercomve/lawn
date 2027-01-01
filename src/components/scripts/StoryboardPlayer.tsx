import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { sceneAt, shownScene, storyboardTimeline, type Scene } from "@/lib/scriptScenes";
import { cn, formatTimestamp } from "@/lib/utils";

/** Plays the storyboard: each picture for as long as its scene lasts, with what we hear below. */
export function StoryboardPlayer({
  title,
  scenes,
  frames,
  onClose,
}: {
  title: string;
  scenes: readonly Scene[];
  frames: Record<string, string>;
  onClose: () => void;
}) {
  const timeline = useMemo(() => storyboardTimeline(scenes), [scenes]);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(true);
  const index = sceneAt(timeline, time);
  const { scene, end: sceneEnd, start } = timeline.scenes[index];
  const ended = time >= timeline.duration;

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let request = requestAnimationFrame(function tick(now) {
      const passed = (now - last) / 1000;
      last = now;
      setTime((value) => Math.min(timeline.duration, value + passed));
      request = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(request);
  }, [playing, timeline.duration]);
  if (ended && playing) setPlaying(false);

  const toggle = () => {
    if (ended) setTime(0);
    setPlaying(!playing);
  };
  const goTo = (to: number) => setTime(timeline.scenes[to].start);
  const next = () => goTo(shownScene(timeline, index, 1));
  // Back first returns to the start of the scene, like any player.
  const back = () => goTo(time - start > 1 ? index : shownScene(timeline, index, -1));
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.target instanceof HTMLInputElement) return;
    if (event.key === " " && event.target instanceof HTMLButtonElement) return;
    if (event.key === " ") toggle();
    else if (event.key === "ArrowLeft") back();
    else if (event.key === "ArrowRight") next();
    else return;
    event.preventDefault();
  });
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const url = scene.frameId ? frames[scene.frameId] : undefined;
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
        <DialogTitle className="truncate py-4 pr-14 pl-4 text-base text-white! normal-case">
          {title}
        </DialogTitle>
        <DialogDescription className="sr-only">
          Space plays and pauses. Left and right arrows change scene.
        </DialogDescription>
        <div className="relative flex min-h-0 flex-1 items-center justify-center">
          {url ? (
            <img
              src={url}
              alt={scene.picture || `Scene ${index + 1}`}
              className="h-full w-full object-contain"
            />
          ) : (
            <p className="max-w-2xl px-6 text-center text-2xl leading-snug font-bold text-balance whitespace-pre-wrap">
              {scene.picture || `Scene ${index + 1}`}
            </p>
          )}
          {scene.sound && (
            <p
              aria-live="polite"
              className="absolute inset-x-4 bottom-4 mx-auto w-fit max-w-3xl bg-black/80 px-4 py-2 text-center text-base leading-snug text-balance whitespace-pre-wrap sm:text-xl"
            >
              {scene.sound}
            </p>
          )}
        </div>
        {/* The next pictures, so they are there on time. */}
        {timeline.scenes
          .slice(index + 1, index + 3)
          .map(({ scene: later }) =>
            later.frameId && frames[later.frameId] ? (
              <link key={later.id} rel="preload" as="image" href={frames[later.frameId]} />
            ) : null,
          )}
        <div className="flex items-center gap-3 px-4 py-4">
          <PlayerButton label="Previous scene" onClick={back}>
            <SkipBack className="h-5 w-5" />
          </PlayerButton>
          <PlayerButton label={playing ? "Pause" : ended ? "Play again" : "Play"} onClick={toggle}>
            {playing ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />}
          </PlayerButton>
          <PlayerButton label="Next scene" onClick={next}>
            <SkipForward className="h-5 w-5" />
          </PlayerButton>
          <div className="flex min-w-0 flex-1 gap-1" aria-hidden="true">
            {timeline.scenes.map((item, i) => (
              <button
                key={item.scene.id}
                type="button"
                tabIndex={-1}
                onClick={() => goTo(i)}
                style={{ flexGrow: item.end - item.start }}
                className="h-6 min-w-0 basis-0 py-2"
              >
                <span className="block h-2 bg-white/25">
                  <span
                    className={cn("block h-full bg-white")}
                    style={{
                      width: `${i < index ? 100 : i > index ? 0 : ((time - start) / (sceneEnd - start)) * 100}%`,
                    }}
                  />
                </span>
              </button>
            ))}
          </div>
          <p className="shrink-0 text-sm tabular-nums">
            <span className="hidden sm:inline">
              Scene {index + 1} of {scenes.length},{" "}
            </span>
            {formatTimestamp(time)} / {formatTimestamp(timeline.duration)}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PlayerButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="flex h-10 w-10 shrink-0 items-center justify-center border border-white/40 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
    >
      {children}
    </button>
  );
}
