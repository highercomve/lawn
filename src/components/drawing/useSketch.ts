import { useState } from "react";
import type { DrawColor, DrawTool, Stroke } from "@/lib/drawing";

/** A drawing in progress, with the tool in hand. */
export function useSketch() {
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [tool, setTool] = useState<DrawTool>("pen");
  const [color, setColor] = useState<DrawColor>("red");
  const [locked, setLocked] = useState(false);
  return {
    strokes,
    clear: () => setStrokes([]),
    locked,
    /** While its note is being sent: a line added then would be lost. */
    setLocked,
    /** For DrawingLayer. */
    layer: { strokes, tool, color, locked, onChange: setStrokes },
    /** For DrawingTools. */
    tools: {
      tool,
      color,
      empty: strokes.length === 0,
      locked,
      onTool: setTool,
      onColor: setColor,
      onUndo: () => setStrokes((list) => list.slice(0, -1)),
      onClear: () => setStrokes([]),
    },
  };
}
