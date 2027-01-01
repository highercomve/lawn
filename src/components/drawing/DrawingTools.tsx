import { MoveUpRight, Pencil, Square, Trash2, Undo2 } from "lucide-react";
import { DRAW_COLORS, type DrawColor, type DrawTool } from "@/lib/drawing";
import { cn } from "@/lib/utils";

const tools = [
  { value: "pen", label: "Pen", Icon: Pencil },
  { value: "arrow", label: "Arrow", Icon: MoveUpRight },
  { value: "box", label: "Box", Icon: Square },
] as const;
const colors: { value: DrawColor; label: string }[] = [
  { value: "red", label: "Red" },
  { value: "yellow", label: "Yellow" },
  { value: "green", label: "Green" },
  { value: "white", label: "White" },
];

const button =
  "flex h-10 w-[2.1rem] items-center sm:h-9 sm:w-9 justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent) disabled:opacity-35";

/** Tool, colour, undo and clear, next to the note being written. */
export function DrawingTools({
  tool,
  color,
  empty,
  locked,
  onTool,
  onColor,
  onUndo,
  onClear,
}: {
  tool: DrawTool;
  color: DrawColor;
  empty: boolean;
  locked: boolean;
  onTool: (tool: DrawTool) => void;
  onColor: (color: DrawColor) => void;
  onUndo: () => void;
  onClear: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-1 text-(--foreground) sm:justify-start sm:gap-x-3">
      <div role="group" aria-label="Tool" className="flex">
        {tools.map(({ value, label, Icon }) => (
          <button
            key={value}
            type="button"
            aria-label={label}
            title={label}
            aria-pressed={tool === value}
            disabled={locked}
            onClick={() => onTool(value)}
            className={cn(
              button,
              tool === value
                ? "bg-(--foreground) text-(--foreground-inverse)"
                : "hover:bg-(--surface-alt)",
            )}
          >
            <Icon className="h-4 w-4" />
          </button>
        ))}
      </div>
      <div role="group" aria-label="Colour" className="flex">
        {colors.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            aria-label={label}
            title={label}
            aria-pressed={color === value}
            disabled={locked}
            onClick={() => onColor(value)}
            className={button}
          >
            <span
              className={cn(
                "h-5 w-5 rounded-full border border-black/40",
                color === value &&
                  "ring-2 ring-(--foreground) ring-offset-2 ring-offset-(--background)",
              )}
              style={{ background: DRAW_COLORS[value] }}
            />
          </button>
        ))}
      </div>
      <div className="flex">
        <button
          type="button"
          aria-label="Undo last line"
          title="Undo last line"
          disabled={empty || locked}
          onClick={onUndo}
          className={cn(button, "hover:bg-(--surface-alt)")}
        >
          <Undo2 className="h-4 w-4" />
        </button>
        <button
          type="button"
          aria-label="Clear drawing"
          title="Clear drawing"
          disabled={empty || locked}
          onClick={onClear}
          className={cn(button, "hover:bg-(--surface-alt)")}
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
