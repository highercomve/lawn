import { useState, type FormEvent } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormError } from "@/components/ui/form-error";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { getErrorMessage } from "@/lib/errorMessage";
import { useReturnFocus } from "./useReturnFocus";

// The server checks it too (MAX_REVIEWERS_PER_SEND in convex/scriptModel.ts).
const MAX_PEOPLE = 5;
type Person = { key: number; name: string; email: string };
let nextKey = 0;
const person = (name = "", email = ""): Person => ({ key: nextKey++, name, email });

/** Who should read this version, and what to tell them. */
export function SendDialog({
  versionNumber,
  kind = "script",
  previous,
  onSend,
  onClose,
}: {
  versionNumber: number;
  kind?: "script" | "video";
  /** Who read the last version, offered again. */
  previous: { name: string | null; email: string }[];
  onSend: (
    reviewers: { name?: string; email: string }[],
    message: string | undefined,
  ) => Promise<void>;
  onClose: () => void;
}) {
  const [people, setPeople] = useState<Person[]>(() =>
    previous.length
      ? previous.slice(0, MAX_PEOPLE).map((p) => person(p.name ?? "", p.email))
      : [person()],
  );
  const returnFocus = useReturnFocus();
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const change = (key: number, fields: Partial<Person>) =>
    setPeople((list) => list.map((p) => (p.key === key ? { ...p, ...fields } : p)));
  const ready = people.filter((p) => p.email.trim());

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready.length || sending) return;
    setSending(true);
    setError(null);
    try {
      await onSend(
        ready.map((p) => ({ email: p.email.trim(), name: p.name.trim() || undefined })),
        message.trim() || undefined,
      );
      onClose();
    } catch (cause) {
      setError(getErrorMessage(cause, "Couldn't send it. Try again."));
      setSending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !sending && onClose()}>
      <DialogContent
        onCloseAutoFocus={returnFocus}
        className="max-h-[calc(100dvh-2rem)] max-w-xl overflow-y-auto"
      >
        <DialogHeader className="pr-8 text-left">
          <DialogTitle>Send version {versionNumber}</DialogTitle>
          <DialogDescription className="text-(--foreground)/65!">
            They get an email with a button that opens the {kind}. They can leave notes, approve it
            or ask for changes, without an account.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => void submit(event)} className="space-y-5">
          <fieldset className="space-y-3">
            <legend className="mb-2 text-sm font-bold">
              {kind === "script" ? "Who should read it?" : "Who should watch it?"}
            </legend>
            {people.map((p, index) => (
              <div key={p.key} className="flex items-start gap-2">
                <div className="grid flex-1 gap-2 sm:grid-cols-[2fr_3fr]">
                  <Input
                    aria-label={`Name of person ${index + 1}`}
                    placeholder="Name (optional)"
                    autoComplete="off"
                    maxLength={80}
                    value={p.name}
                    readOnly={sending}
                    onChange={(event) => change(p.key, { name: event.target.value })}
                  />
                  <Input
                    aria-label={`Email of person ${index + 1}`}
                    placeholder="client@company.com"
                    type="email"
                    autoComplete="off"
                    autoFocus={index === people.length - 1 && !p.email}
                    required={index === 0}
                    value={p.email}
                    readOnly={sending}
                    onChange={(event) => change(p.key, { email: event.target.value })}
                  />
                </div>
                {people.length > 1 && (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    disabled={sending}
                    aria-label={`Leave out ${p.email || `person ${index + 1}`}`}
                    onClick={() => setPeople((list) => list.filter(({ key }) => key !== p.key))}
                  >
                    <X />
                  </Button>
                )}
              </div>
            ))}
            {people.length < MAX_PEOPLE && (
              <button
                type="button"
                disabled={sending}
                onClick={() => setPeople((list) => [...list, person()])}
                className="inline-flex min-h-9 items-center gap-2 text-sm font-bold underline-offset-4 hover:underline"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Add another person
              </button>
            )}
          </fieldset>
          <label className="block">
            <span className="mb-2 block text-sm font-bold">Message (optional)</span>
            <Textarea
              value={message}
              readOnly={sending}
              maxLength={2000}
              placeholder={
                versionNumber === 1
                  ? "Here's the first version. Tell me what you think."
                  : "I made the changes you asked for."
              }
              onChange={(event) => setMessage(event.target.value)}
            />
          </label>
          <FormError message={error} />
          <div className="flex justify-end gap-3">
            <Button type="button" variant="ghost" disabled={sending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!ready.length || sending}>
              {sending ? "Sending…" : "Send for review"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
