import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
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
  /** The video on screen. Another one drops what was being drawn. */
  videoKey: string | undefined,
  /** How someone without an account got here; null while they have no access. */
  access: { grantToken?: string; publicId?: string } | null = {},
) {
  const [state, setState] = useState<State>({ kind: "off" });
  const sketch = useSketch();
  const [visit, setVisit] = useState({ videoKey, number: 0 });
  if (visit.videoKey !== videoKey) {
    setVisit({ videoKey, number: visit.number + 1 });
    setState({ kind: "off" });
    sketch.clear();
    sketch.setLocked(false);
  }
  // A note sent before going to another video must not touch what is drawn there.
  const latestVisit = useRef(visit.number);
  useEffect(() => {
    latestVisit.current = visit.number;
  }, [visit.number]);
  const left = () => latestVisit.current !== visit.number;
  const shown = useQuery(
    api.drawings.get,
    state.kind === "showing" && access
      ? { drawingId: state.drawingId as never, ...access }
      : "skip",
  );
  const stop = () => {
    if (left()) return;
    setState({ kind: "off" });
    sketch.clear();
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
      setLocked: (locked: boolean) => {
        if (!left()) sketch.setLocked(locked);
      },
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
        playerRef.current?.seekTo(note.timestampSeconds);
        setState({ kind: "showing", time: note.timestampSeconds, drawingId: note.drawingId });
      } else {
        playerRef.current?.seekTo(note.timestampSeconds, options);
        setState({ kind: "off" });
      }
    },
    /** From the player, as the time changes. */
    onTime: (time: number) => {
      if (state.kind === "showing" && Math.abs(time - state.time) > SAME_FRAME_SECONDS) {
        setState({ kind: "off" });
      }
    },
  };
}

export type FrameDrawing = ReturnType<typeof useFrameDrawing>;
