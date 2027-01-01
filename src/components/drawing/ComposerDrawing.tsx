import { PenLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { FrameDrawing } from "./useFrameDrawing";

/** In a note's composer: starts a drawing on the frame, or drops it. */
export function ComposerDrawing({
  drawing,
  className,
}: {
  drawing: FrameDrawing["composer"];
  className?: string;
}) {
  if (!drawing.active) {
    return (
      <button
        type="button"
        disabled={drawing.locked}
        onClick={drawing.start}
        className={cn(
          "inline-flex min-h-8 items-center gap-2 px-1 text-xs font-bold text-(--foreground) underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-(--accent)",
          className,
        )}
      >
        <PenLine className="h-4 w-4" aria-hidden="true" />
        Draw on the picture
      </button>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 border-b-2 border-(--border-subtle)! bg-(--background) px-3 py-2">
      <p className="text-xs font-bold text-(--foreground)">
        Draw on the picture, then write your comment.
      </p>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="ml-auto px-2"
        disabled={drawing.locked}
        onClick={drawing.stop}
      >
        Don&apos;t draw
      </Button>
    </div>
  );
}
