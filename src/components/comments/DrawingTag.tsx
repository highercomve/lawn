import { PenLine } from "lucide-react";

/** On a note with a drawing: shows it on the picture. */
export function DrawingTag({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title="Show the drawing on the picture"
      aria-label="Show the drawing on the picture"
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center text-[#2d5a2d] hover:text-[#1a1a1a]"
    >
      <PenLine className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  );
}
