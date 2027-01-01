// Drawings on a picture. Points go from 0 to 1 across the picture, so a drawing
// fits it at any size.

export type DrawTool = "pen" | "arrow" | "box";
export type DrawColor = "red" | "yellow" | "green" | "white";
export type Stroke = { tool: DrawTool; color: DrawColor; points: number[] };

export const DRAW_COLORS: Record<DrawColor, string> = {
  red: "#ff3b30",
  yellow: "#ffd60a",
  green: "#34c759",
  white: "#ffffff",
};

// The server's limits (convex/drawings.ts).
const MAX_STROKES = 40;
const MAX_NUMBERS = 2000;
// Closer points add detail nobody can see.
const MIN_STEP = 0.004;

const round = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;

export function startStroke(tool: DrawTool, color: DrawColor, x: number, y: number): Stroke {
  const point = [round(x), round(y)];
  return { tool, color, points: [...point, ...point] };
}

/** The stroke after the pointer moved: longer for the pen, a new end for the rest. */
export function extendStroke(stroke: Stroke, x: number, y: number): Stroke {
  const end = [round(x), round(y)];
  if (stroke.tool !== "pen") return { ...stroke, points: [...stroke.points.slice(0, 2), ...end] };
  const [lastX, lastY] = stroke.points.slice(-2);
  if (Math.hypot(end[0] - lastX, end[1] - lastY) < MIN_STEP) return stroke;
  return { ...stroke, points: [...stroke.points, ...end] };
}

/** A tap leaves nothing to see, except with the pen, where it is a dot. */
export function isVisible({ tool, points }: Stroke) {
  if (tool === "pen") return true;
  return Math.hypot(points[2] - points[0], points[3] - points[1]) > 0.01;
}

const countNumbers = (strokes: readonly Stroke[]) =>
  strokes.reduce((sum, { points }) => sum + points.length, 0);

/** Adds a finished stroke, thinning long pen lines so the whole drawing still fits. */
export function addStroke(strokes: readonly Stroke[], stroke: Stroke): Stroke[] {
  if (!isVisible(stroke) || strokes.length >= MAX_STROKES) return [...strokes];
  let { points } = stroke;
  const room = MAX_NUMBERS - countNumbers(strokes);
  while (points.length > room && points.length > 4) {
    const last = points.slice(-2);
    points = points.filter((_, index) => Math.floor(index / 2) % 2 === 0);
    if (points.at(-2) !== last[0] || points.at(-1) !== last[1]) points = [...points, ...last];
    if (points.length <= 6) break;
  }
  if (points.length > room) return [...strokes];
  return [...strokes, { ...stroke, points }];
}

/** SVG path for a stroke, in a box `width` wide and `height` tall. */
export function strokePath({ tool, points }: Stroke, width: number, height: number) {
  const at = (index: number) => [points[index * 2] * width, points[index * 2 + 1] * height];
  const n = (value: number) => Math.round(value * 10) / 10;
  const move = ([x, y]: number[]) => `M${n(x)} ${n(y)}`;
  const line = ([x, y]: number[]) => `L${n(x)} ${n(y)}`;
  if (tool === "pen") {
    const rest = Array.from({ length: points.length / 2 - 1 }, (_, i) => line(at(i + 1)));
    return move(at(0)) + rest.join("");
  }
  const [start, end] = [at(0), at(1)];
  if (tool === "box") {
    return `${move(start)}${line([end[0], start[1]])}${line(end)}${line([start[0], end[1]])}Z`;
  }
  const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
  const angle = Math.atan2(end[1] - start[1], end[0] - start[0]);
  const head = Math.min(width * 0.035, length / 2);
  const wing = (turn: number) => [
    end[0] - head * Math.cos(angle + turn),
    end[1] - head * Math.sin(angle + turn),
  ];
  return `${move(start)}${line(end)}${move(wing(0.5))}${line(end)}${line(wing(-0.5))}`;
}

/** Where a picture ends up inside a box that shows all of it (object-fit: contain). */
export function fitPicture(
  box: { width: number; height: number },
  picture: { width: number; height: number },
) {
  if (!box.width || !box.height || !picture.width || !picture.height) return null;
  const scale = Math.min(box.width / picture.width, box.height / picture.height);
  const width = picture.width * scale;
  const height = picture.height * scale;
  return { left: (box.width - width) / 2, top: (box.height - height) / 2, width, height };
}
