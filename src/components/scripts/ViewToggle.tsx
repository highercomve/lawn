import { cn } from "@/lib/utils";
import type { ScriptView } from "./SceneReader";

const views = [
  { value: "script", label: "Script" },
  { value: "storyboard", label: "Storyboard" },
] as const;

/** The same scenes as text, or as pictures. */
export function ViewToggle({
  value,
  onChange,
}: {
  value: ScriptView;
  onChange: (view: ScriptView) => void;
}) {
  return (
    <div role="group" aria-label="Show as" className="flex border-2 border-(--border)!">
      {views.map((view) => (
        <button
          key={view.value}
          type="button"
          aria-pressed={value === view.value}
          onClick={() => onChange(view.value)}
          className={cn(
            "h-9 px-4 text-sm font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent)",
            value === view.value
              ? "bg-(--foreground) text-(--foreground-inverse)"
              : "hover:bg-(--surface-alt)",
          )}
        >
          {view.label}
        </button>
      ))}
    </div>
  );
}
