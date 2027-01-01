import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormError } from "@/components/ui/form-error";
import { Textarea } from "@/components/ui/textarea";
import { getErrorMessage } from "@/lib/errorMessage";
import { useReturnFocus } from "./useReturnFocus";

export type Outcome = "approved" | "changes_requested";

/** One last look before an answer that can't be taken back. */
export function DecisionDialog({
  outcome,
  title,
  versionNumber,
  noteCount,
  kind = "script",
  onConfirm,
  onClose,
}: {
  outcome: Outcome;
  title: string;
  versionNumber: number;
  /** Notes they already left on this version. */
  noteCount: number;
  kind?: "script" | "video";
  onConfirm: (note: string | undefined) => Promise<unknown>;
  onClose: () => void;
}) {
  const returnFocus = useReturnFocus("review-answer", "review-title");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const approving = outcome === "approved";
  const needsNote = !approving && noteCount === 0;

  const confirm = async () => {
    setSending(true);
    setError(null);
    try {
      await onConfirm(note.trim() || undefined);
      onClose();
    } catch (cause) {
      setError(getErrorMessage(cause, "Couldn't send your answer. Try again."));
      setSending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !sending && onClose()}>
      <DialogContent onCloseAutoFocus={returnFocus}>
        <DialogHeader className="pr-8 text-left">
          <DialogTitle className="text-2xl normal-case">
            {approving ? `Approve version ${versionNumber}?` : "Request changes"}
          </DialogTitle>
          <DialogDescription className="leading-relaxed text-(--foreground)/65!">
            {approving
              ? kind === "script"
                ? `You're saying "${title}" is good to go as it is written here.`
                : `You're saying "${title}" is good to go as it is now.`
              : noteCount > 0
                ? `The team gets ${noteCount === 1 ? "your note" : `your ${noteCount} notes`} and sends you a new version.`
                : "Tell the team what to change. They'll send you a new version."}
          </DialogDescription>
        </DialogHeader>
        <Textarea
          autoFocus={needsNote}
          aria-label="Message to the team"
          placeholder={
            needsNote
              ? "What should change?"
              : approving
                ? "Anything to add? (optional)"
                : "Sum it up (optional)"
          }
          value={note}
          maxLength={2000}
          readOnly={sending}
          onChange={(event) => setNote(event.target.value)}
          className="min-h-28 text-base sm:text-sm"
        />
        <FormError message={error} />
        <div className="flex justify-end gap-3">
          <Button variant="ghost" disabled={sending} onClick={onClose}>
            Keep reading
          </Button>
          <Button
            variant="primary"

            disabled={sending || (needsNote && !note.trim())}
            onClick={() => void confirm()}
          >
            {sending ? "Sending…" : approving ? "Approve" : "Request changes"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
