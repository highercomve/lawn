// Small pieces shared by the editor and the client's page.
import { Fragment, useLayoutEffect, useRef, type TextareaHTMLAttributes } from "react";
import type { ScriptNote } from "./NoteThreads";
import { diffText } from "@/lib/scriptScenes";
import { cn } from "@/lib/utils";

export const quiet = "text-(--foreground)/65";

const statuses = {
  draft: { label: "Draft", className: "bg-transparent text-(--foreground)" },
  in_review: { label: "In review", className: "bg-(--surface-muted) text-(--foreground)" },
  approved: { label: "Approved", className: "bg-(--accent) text-(--foreground-inverse)" },
  changes_requested: {
    label: "Changes requested",
    className: "bg-(--warning-subtle) text-(--foreground) border-(--warning)!",
  },
  no_reviewers: { label: "No reviewers", className: "bg-transparent text-(--foreground)" },
} as const;
export type ScriptStatus = keyof typeof statuses;

export function StatusBadge({ status, className }: { status: ScriptStatus; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center border-2 border-(--border)! px-2 py-0.5 text-xs font-bold whitespace-nowrap",
        statuses[status].className,
        className,
      )}
    >
      {statuses[status].label}
    </span>
  );
}

/** A text box as tall as what is written in it. */
export function GrowingText({
  className,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const fit = () => {
      element.style.height = "0";
      element.style.height = `${element.scrollHeight}px`;
    };
    fit();
    // Its width decides where lines wrap, so a narrower page needs a new height.
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      fit();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [props.value]);
  return (
    <textarea
      ref={ref}
      rows={1}
      className={cn(
        "block w-full resize-none overflow-hidden bg-transparent leading-relaxed placeholder:text-(--foreground)/45 focus:outline-none",
        className,
      )}
      {...props}
    />
  );
}

/** Text as it reads now, or with what changed marked in place. */
export function SceneText({
  text,
  before,
  empty,
}: {
  text: string;
  before?: string;
  empty: string;
}) {
  if (before === undefined || before === text) {
    return (
      <p className={cn("leading-relaxed break-words whitespace-pre-wrap", !text && quiet)}>
        {text || empty}
      </p>
    );
  }
  return (
    <p className="leading-relaxed break-words whitespace-pre-wrap">
      {diffText(before, text).map((part, index, parts) =>
        part.kind === "same" ? (
          part.text
        ) : part.kind === "added" ? (
          <Fragment key={index}>
            {parts[index - 1]?.kind === "removed" && " "}
            <ins className="bg-(--accent-light)/35 decoration-(--accent) decoration-2 underline-offset-4">
              {part.text}
            </ins>
          </Fragment>
        ) : (
          <del key={index} className="bg-(--destructive)/10 text-(--foreground)/65">
            {part.text}
          </del>
        ),
      )}
    </p>
  );
}

export function SceneNumber({ index }: { index: number }) {
  return (
    <span className="text-2xl leading-none font-black tracking-tighter tabular-nums">
      {String(index + 1).padStart(2, "0")}
    </span>
  );
}

export const scrollToScene = (sceneId: string) =>
  document
    .getElementById(`scene-${sceneId}`)
    ?.scrollIntoView({ behavior: "smooth", block: "center" });

/** Notes that still need something, oldest first. Replies don't count by themselves. */
export const openNotes = (notes: readonly ScriptNote[] | undefined) =>
  (notes ?? []).filter((note) => !note.parentId && !note.resolved);
