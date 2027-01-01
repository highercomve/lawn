import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Outcome } from "./DecisionDialog";
import { quiet } from "./parts";

/**
 * Stays at the bottom of what a client reviews: the two answers, or what they
 * answered, or why it can't be answered now.
 */
export function DecisionBar({
  versionNumber,
  decision,
  closed,
  newer,
  hint,
  onAnswer,
}: {
  versionNumber: number;
  decision: { outcome: Outcome } | null;
  /** Why this can't be answered any more; null while it can. */
  closed: string | null;
  /** A newer version they can read here. */
  newer?: { number: number; onRead: () => void };
  /** Urgent ones are also shown on phones, and read out. */
  hint: { text: string; urgent: boolean };
  onAnswer: (outcome: Outcome) => void;
}) {
  return (
    <div className="sticky bottom-0 z-30 border-t-2 border-(--border)! bg-(--background) py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 sm:px-8">
        {hint.urgent && (
          <p role="alert" className="w-full text-sm font-bold">
            {hint.text}
          </p>
        )}
        {newer ? (
          // Down here, where it is seen wherever they are on the page.
          <>
            <p role="status" className="text-sm font-bold">
              {decision && (
                <span className="block font-normal">
                  {answerText(decision.outcome, versionNumber)}
                </span>
              )}
              Version {newer.number} is ready for you.
            </p>
            <Button variant="primary" onClick={newer.onRead}>
              Read version {newer.number}
            </Button>
          </>
        ) : decision ? (
          <Answered outcome={decision.outcome} versionNumber={versionNumber} />
        ) : closed !== null ? (
          closed && <p className="text-sm leading-relaxed">{closed}</p>
        ) : (
          <>
            {!hint.urgent && <p className={cn("hidden text-sm sm:block", quiet)}>{hint.text}</p>}
            <div className="grid w-full grid-cols-2 gap-3 sm:ml-auto sm:flex sm:w-auto">
              <Button
                variant="outline"
                className="h-12 px-2 tracking-normal sm:px-6 sm:tracking-wider"
                onClick={() => onAnswer("changes_requested")}
              >
                Request changes
              </Button>
              <Button
                variant="primary"
                className="h-12 px-2 tracking-normal sm:px-6 sm:tracking-wider"
                onClick={() => onAnswer("approved")}
              >
                Approve
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const answerText = (outcome: Outcome, versionNumber: number) =>
  outcome === "approved"
    ? `You approved version ${versionNumber}.`
    : `You asked for changes to version ${versionNumber}.`;

function Answered({ outcome, versionNumber }: { outcome: Outcome; versionNumber: number }) {
  const approved = outcome === "approved";
  return (
    <div
      id="review-answer"
      role="status"
      tabIndex={-1}
      className="flex items-start gap-3 focus:outline-none"
    >
      <span
        aria-hidden="true"
        className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center bg-(--accent) text-(--foreground-inverse)"
      >
        <Check className="h-4 w-4" />
      </span>
      <p className="text-sm leading-relaxed">
        <strong>{answerText(outcome, versionNumber)}</strong>{" "}
        {approved
          ? "The team has been told. You can close this page."
          : "You'll get an email when the next version is ready."}
      </p>
    </div>
  );
}
