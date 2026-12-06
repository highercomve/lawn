import { useEffect, useRef, useState } from "react";
import { copyTextToClipboard } from "@/lib/clipboard";

type CopyState = "idle" | "copied" | "failed";

export function CopyButton({
  text,
  label = "Copy",
  variant = "solid",
}: {
  text: string;
  label?: string;
  variant?: "solid" | "outline";
}) {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  async function handleClick() {
    const ok = await copyTextToClipboard(text);
    setState(ok ? "copied" : "failed");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  }

  const shown = state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : label;

  return (
    <button
      type="button"
      onClick={handleClick}
      className={`border-2 border-[var(--border)] px-4 py-2.5 text-xs font-black tracking-wider uppercase transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
        state === "copied"
          ? "bg-[var(--accent)] text-[var(--foreground-inverse)]"
          : variant === "solid"
            ? "bg-[var(--surface-strong)] text-[var(--foreground-inverse)] hover:bg-[var(--accent)]"
            : "bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--surface-muted)]"
      }`}
    >
      {shown}
    </button>
  );
}
