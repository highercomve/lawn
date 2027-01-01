import { useState } from "react";
import { MoreHorizontal } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FormError } from "@/components/ui/form-error";
import { getErrorMessage } from "@/lib/errorMessage";
import { cn, formatRelativeTime } from "@/lib/utils";
import { quiet, StatusBadge, type ScriptStatus } from "./parts";

export type Reviewer = {
  requestId: string;
  reviewerId: string;
  name: string | null;
  email: string;
  removed: boolean;
  lastOpenedAt: number | null;
  delivery: "queued" | "sent" | "failed";
  outcome: "approved" | "changes_requested" | null;
  note: string | null;
  decidedAt: number | null;
};

export function progress(reviewer: Reviewer, sentAt: number) {
  const when = formatRelativeTime(reviewer.decidedAt ?? 0).toLowerCase();
  if (reviewer.outcome === "approved") return `Approved ${when}`;
  if (reviewer.outcome) return `Asked for changes ${when}`;
  if (reviewer.delivery === "failed")
    return "The email didn't go out. Send it again, or check the address.";
  if ((reviewer.lastOpenedAt ?? 0) >= sentAt) {
    return `Opened ${formatRelativeTime(reviewer.lastOpenedAt ?? 0).toLowerCase()}, no answer yet`;
  }
  return reviewer.delivery === "queued" ? "Sending the email…" : "Email sent, not opened yet";
}

/** How the last version sent is doing: who read it and what they said. */
export function ReviewSummary({
  version,
  earlier,
  edited,
  openNoteCount,
  onNextNote,
  onResend,
  onRemove,
}: {
  version: {
    number: number;
    status: ScriptStatus;
    sentAt: number;
    sentByName: string;
    reviewers: Reviewer[];
  };
  /** Left out of this version. Their link can still open the last one they got. */
  earlier: (Reviewer & { version: number })[];
  edited: boolean;
  openNoteCount: number;
  onNextNote: () => void;
  /** Left out for people who can't change the script. */
  onResend?: (requestId: string) => Promise<unknown>;
  onRemove?: (reviewerId: string) => Promise<unknown>;
}) {
  const [error, setError] = useState<string | null>(null);
  const run = (action: Promise<unknown>) => {
    setError(null);
    action.catch((cause) => setError(getErrorMessage(cause, "That didn't work. Try again.")));
  };
  return (
    <section
      aria-label={`Review of version ${version.number}`}
      className="border-2 border-(--border)! bg-(--surface)"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b-2 border-(--border-subtle)! px-4 py-3">
        <h2 className="font-black tracking-tight">Version {version.number}</h2>
        <StatusBadge status={version.status} />
        <span className={cn("text-sm", quiet)}>
          Sent {formatRelativeTime(version.sentAt).toLowerCase()} by {version.sentByName}
          {edited && ". You've edited the script since."}
        </span>
        {openNoteCount > 0 && (
          <button
            type="button"
            onClick={onNextNote}
            className="ml-auto min-h-9 text-sm font-bold text-(--accent) underline underline-offset-4"
          >
            {openNoteCount === 1 ? "See 1 open note" : `Go through ${openNoteCount} open notes`}
          </button>
        )}
      </div>
      <ul className="divide-y-2 divide-(--border-subtle)">
        {version.reviewers.map((reviewer) => (
          <li key={reviewer.requestId} className="flex items-start gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm">
                <strong className="break-all">{reviewer.name ?? reviewer.email}</strong>{" "}
                <span
                  className={cn(
                    reviewer.delivery === "failed" && !reviewer.outcome
                      ? "font-bold text-(--destructive)"
                      : quiet,
                  )}
                >
                  {progress(reviewer, version.sentAt)}
                </span>
              </p>
              {reviewer.note && (
                <p className="mt-2 border-l-4 border-(--accent)! pl-3 text-sm leading-relaxed break-words whitespace-pre-wrap">
                  {reviewer.note}
                </p>
              )}
            </div>
            {!reviewer.removed && (onResend || onRemove) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={`More for ${reviewer.name ?? reviewer.email}`}
                    className="flex h-9 w-9 shrink-0 items-center justify-center hover:bg-(--surface-alt) focus-visible:outline-2 focus-visible:outline-(--accent)"
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {onResend && (
                    <DropdownMenuItem onSelect={() => run(onResend(reviewer.requestId))}>
                      Send the email again
                    </DropdownMenuItem>
                  )}
                  {onRemove && (
                    <DropdownMenuItem
                      className="text-[#dc2626] focus:text-[#dc2626]"
                      onSelect={() => run(onRemove(reviewer.reviewerId))}
                    >
                      Remove their access
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </li>
        ))}
        {earlier.map((reviewer) => (
          <li key={reviewer.reviewerId} className="flex items-center gap-3 px-4 py-2 text-sm">
            <p className="min-w-0 flex-1">
              <strong className="break-all">{reviewer.name ?? reviewer.email}</strong>{" "}
              <span className={quiet}>was last sent version {reviewer.version}</span>
            </p>
            {onRemove && (
              <button
                type="button"
                onClick={() => run(onRemove(reviewer.reviewerId))}
                className="min-h-9 shrink-0 text-sm font-bold text-(--destructive) underline-offset-4 hover:underline"
              >
                Remove access
              </button>
            )}
          </li>
        ))}
      </ul>
      <FormError message={error} className="px-4 pb-3" />
    </section>
  );
}
