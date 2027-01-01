import { useRef, useState, type PointerEvent } from "react";
import {
  addStroke,
  DRAW_COLORS,
  extendStroke,
  startStroke,
  strokePath,
  type DrawColor,
  type DrawTool,
  type Stroke,
} from "@/lib/drawing";
import { cn } from "@/lib/utils";

// Strokes are laid out in a box this wide; the browser scales it to the picture.
const WIDTH = 1000;

/** Shows a drawing over a picture. With `onChange`, also lets people draw on it. */
export function DrawingLayer({
  strokes,
  aspect,
  tool = "pen",
  color = "red",
  locked = false,
  onChange,
  className,
}: {
  strokes: readonly Stroke[];
  /** Width divided by height of the picture. */
  aspect: number;
  tool?: DrawTool;
  color?: DrawColor;
  /** Keeps what is drawn as it is for now. */
  locked?: boolean;
  onChange?: (strokes: Stroke[]) => void;
  className?: string;
}) {
  const [current, setCurrent] = useState<Stroke | null>(null);
  const currentRef = useRef<Stroke | null>(null);
  const height = WIDTH / aspect;
  const update = (stroke: Stroke | null) => {
    currentRef.current = stroke;
    setCurrent(stroke);
  };
  const position = (event: PointerEvent) => {
    const box = event.currentTarget.getBoundingClientRect();
    return [(event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height];
  };

  const draw = onChange && {
    onPointerDown: (event: PointerEvent<SVGSVGElement>) => {
      if (locked || !event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      const [x, y] = position(event);
      update(startStroke(tool, color, x, y));
    },
    onPointerMove: (event: PointerEvent<SVGSVGElement>) => {
      if (!currentRef.current || !event.isPrimary) return;
      const [x, y] = position(event);
      update(extendStroke(currentRef.current, x, y));
    },
    onPointerUp: (event: PointerEvent<SVGSVGElement>) => {
      if (!event.isPrimary) return; // A palm or second finger leaving.
      if (currentRef.current && !locked) onChange(addStroke(strokes, currentRef.current));
      update(null);
    },
    onPointerCancel: (event: PointerEvent<SVGSVGElement>) => {
      if (event.isPrimary) update(null);
    },
  };

  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${height}`}
      preserveAspectRatio="none"
      role={onChange ? "application" : "img"}
      aria-label={onChange ? "Draw on the picture" : "Drawing on the picture"}
      className={cn(
        "absolute inset-0 h-full w-full",
        onChange ? "touch-none" : "pointer-events-none",
        onChange && (locked ? "cursor-wait" : "cursor-crosshair"),
        className,
      )}
      {...draw}
    >
      {[...strokes, ...(current ? [current] : [])].map((stroke, index) => {
        const path = strokePath(stroke, WIDTH, height);
        // A dark edge keeps every colour visible on any picture.
        return (
          <g key={index} fill="none" strokeLinecap="round" strokeLinejoin="round">
            <path d={path} stroke="#000000" strokeOpacity={0.45} strokeWidth={9} />
            <path d={path} stroke={DRAW_COLORS[stroke.color]} strokeWidth={5} />
          </g>
        );
      })}
    </svg>
  );
}
