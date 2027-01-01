import { useState, type ReactNode } from "react";
import { Logo } from "@/components/Logo";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/form-error";
import { getErrorMessage } from "@/lib/errorMessage";

export function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col px-6 py-8">
      <Logo />
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center pb-24">
        {children}
      </main>
    </div>
  );
}

export function DeadLink() {
  return (
    <Centered>
      <h1 className="text-3xl font-black tracking-tighter">This link doesn&apos;t work any more</h1>
      <p className="mt-4 leading-relaxed">
        It may have been deleted, or you were taken off this review. Ask the person who sent it to
        send it to you again.
      </p>
    </Centered>
  );
}

/** An emailed link that ran out: offers a new one, sent to the same address. */
export function ExpiredLink({
  email,
  onRenew,
}: {
  email: string;
  /** False when there is nothing left to send. */
  onRenew: () => Promise<boolean>;
}) {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "ended">("idle");
  const [error, setError] = useState<string | null>(null);
  const ask = async () => {
    setState("sending");
    setError(null);
    try {
      setState((await onRenew()) ? "sent" : "ended");
    } catch (cause) {
      setError(getErrorMessage(cause, "Couldn't send the email. Try again."));
      setState("idle");
    }
  };
  if (state === "ended") return <DeadLink />;
  return (
    <Centered>
      <h1 className="text-3xl font-black tracking-tighter">
        {state === "sent" ? "Check your inbox" : "This link has run out"}
      </h1>
      <p className="mt-4 leading-relaxed">
        {state === "sent" ? (
          <>
            A new link is on its way to <strong className="break-all">{email}</strong>. It can take
            a minute, and it may land in spam. Nothing there? Reload this page to ask again.
          </>
        ) : (
          <>
            Links work for 60 days. We can send a new one to{" "}
            <strong className="break-all">{email}</strong>.
          </>
        )}
      </p>
      <FormError message={error} className="mt-4" />
      {state !== "sent" && (
        <Button
          variant="primary"
          size="lg"
          className="mt-6 self-start"
          disabled={state === "sending"}
          onClick={() => void ask()}
        >
          {state === "sending" ? "Sending…" : "Email me a new link"}
        </Button>
      )}
    </Centered>
  );
}
