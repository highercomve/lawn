import { useState } from "react";
import type { DrawColor, DrawTool, Stroke } from "@/lib/drawing";

type Sheet = { strokes: Stroke[]; locked: boolean };
const BLANK: Sheet = { strokes: [], locked: false };

/** A drawing in progress, with the tool in hand. Each `key` (a video) has its own. */
export function useSketch(key = "") {
  const [sheets, setSheets] = useState<Record<string, Sheet>>({});
  const [tool, setTool] = useState<DrawTool>("pen");
  const [color, setColor] = useState<DrawColor>("red");
  const { strokes, locked } = sheets[key] ?? BLANK;
  const change = (next: (sheet: Sheet) => Partial<Sheet>) =>
    setSheets((all) => {
      const sheet = all[key] ?? BLANK;
      return { ...all, [key]: { ...sheet, ...next(sheet) } };
    });
  const clear = () => change(() => ({ strokes: [] }));
  return {
    strokes,
    clear,
    locked,
    /** While its note is being sent: a line added then would be lost. */
    setLocked: (value: boolean) => change(() => ({ locked: value })),
    /** For DrawingLayer. */
    layer: {
      strokes,
      tool,
      color,
      locked,
      onChange: (next: Stroke[]) => change(() => ({ strokes: next })),
    },
    /** For DrawingTools. */
    tools: {
      tool,
      color,
      empty: strokes.length === 0,
      locked,
      onTool: setTool,
      onColor: setColor,
      onUndo: () => change((sheet) => ({ strokes: sheet.strokes.slice(0, -1) })),
      onClear: clear,
    },
  };
}
