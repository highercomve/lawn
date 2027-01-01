import { useState, type ReactNode, type RefObject } from "react";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { VideoPlayerHandle } from "@/components/video-player/VideoPlayer";
import type { Stroke } from "@/lib/drawing";
import type { PlaybackClock } from "@/lib/playbackClock";
import { DrawingLayer } from "./DrawingLayer";
import { DrawingTools } from "./DrawingTools";
import { useSketch } from "./useSketch";

// Seeking lands near the frame asked for; further away is another picture.
const SAME_FRAME_SECONDS = 0.2;

type Note = { timestampSeconds: number; drawingId?: string };
type State =
  | { kind: "off" }
  | { kind: "drawing"; time: number }
  | { kind: "showing"; time: number; drawingId: string };

/** Where a player starts, and whether it plays from there. */
type Start = { time: number; playing: boolean };

const OFF: State = { kind: "off" };

/** What goes over the player's picture. `active` while someone draws on it. */
export type FrameOverlay =
  { active: boolean; render: (aspect: number) => ReactNode; tools?: ReactNode } | undefined;

/**
 * Drawing on a video frame for a note, and showing the drawing of a note that was
 * chosen until playback moves on.
 */
export function useFrameDrawing(
  playerRef: RefObject<VideoPlayerHandle | null>,
  clock: PlaybackClock,
  /** The video on screen. Each keeps what was being drawn on it. */
  videoKey = "",
  /** How someone without an account got here; null while they have no access. */
  access: { grantToken?: string; publicId?: string } | null = {},
) {
  const [states, setStates] = useState<Record<string, State>>({});
  const state = states[videoKey] ?? OFF;
  const setState = (next: State) => setStates((all) => ({ ...all, [videoKey]: next }));
  const sketch = useSketch(videoKey);
  const [starts, setStarts] = useState<Record<string, Start | undefined>>({});
  const startAt = (time: number, playing = false) => {
    setStarts((all) => ({ ...all, [videoKey]: { time, playing } }));
    clock.set(time);
  };
  const [seen, setSeen] = useState(videoKey);
  if (seen !== videoKey) {
    setSeen(videoKey);
    // A drawing being made is kept; one that was only looked at isn't.
    if (state.kind === "showing") setState(OFF);
    setStarts((all) => ({ ...all, [videoKey]: undefined }));
  }
  const shown = useQuery(
    api.drawings.get,
    state.kind === "showing" && access
      ? { drawingId: state.drawingId as never, ...access }
      : "skip",
  );
  const stop = () => {
    setState(OFF);
    sketch.clear();
  };

  const goTo = (time: number, options?: { play?: boolean }) => {
    if (playerRef.current) playerRef.current.seekTo(time, options);
    else startAt(time, options?.play);
  };

  const overlay: FrameOverlay =
    state.kind === "drawing"
      ? {
          active: true,
          render: (aspect) => <DrawingLayer aspect={aspect} {...sketch.layer} />,
          // By the picture, where the eyes and the pen are.
          tools: <DrawingTools {...sketch.tools} />,
        }
      : state.kind === "showing" && shown
        ? {
            active: false,
            render: (aspect) => <DrawingLayer aspect={aspect} strokes={shown.strokes} />,
          }
        : undefined;

  return {
    overlay,
    /** Where the player starts: the last place asked for while it was not there. */
    start: starts[videoKey],
    startAt,
    /** The frame being drawn on. */
    frameTime: state.kind === "drawing" ? state.time : undefined,
    /** For the composer: the drawing that goes with the note. */
    composer: {
      active: state.kind === "drawing",
      /** Something is drawn that isn't on a note yet. */
      unsent: state.kind === "drawing" && sketch.strokes.length > 0,
      start: () => {
        playerRef.current?.pause();
        setState({ kind: "drawing", time: clock.get() });
      },
      stop,
      locked: sketch.locked,
      setLocked: sketch.setLocked,
      /** What to send with the note, on the frame that was drawn on. */
      result: (): { drawing?: Stroke[]; timestampSeconds?: number } =>
        state.kind === "drawing"
          ? {
              timestampSeconds: state.time,
              ...(sketch.strokes.length ? { drawing: sketch.strokes } : {}),
            }
          : {},
    },
    /** Goes to a note. One with a drawing stays on its frame instead of playing. */
    showNote: (note: Note, options?: { play?: boolean }) => {
      // Being sent; if that fails, the drawing is still needed.
      if (sketch.locked) return;
      if (state.kind === "drawing") {
        const drawn = sketch.strokes.length > 0;
        if (drawn && !confirm("Drop the drawing you started?")) return;
        sketch.clear();
      }
      if (note.drawingId) {
        playerRef.current?.pause();
        goTo(note.timestampSeconds);
        setState({ kind: "showing", time: note.timestampSeconds, drawingId: note.drawingId });
      } else {
        goTo(note.timestampSeconds, options);
        setState(OFF);
      }
    },
    /** From the player, as the time changes. */
    onTime: (time: number) => {
      if (state.kind === "showing" && Math.abs(time - state.time) > SAME_FRAME_SECONDS) {
        setState(OFF);
      }
    },
  };
}

export type FrameDrawing = ReturnType<typeof useFrameDrawing>;
