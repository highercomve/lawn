import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { MoreHorizontal } from "lucide-react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { quiet, StatusBadge } from "@/components/scripts/parts";
import { progress } from "@/components/scripts/ReviewSummary";
import { SendDialog } from "@/components/scripts/SendDialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FormError } from "@/components/ui/form-error";
import { getErrorMessage } from "@/lib/errorMessage";

/** Asks clients to approve this cut, and shows what they answered. */
export function CutApproval({
  videoId,
  versionNumber,
  canEdit,
}: {
  videoId: Id<"videos">;
  versionNumber: number;
  canEdit: boolean;
}) {
  const approval = useQuery(api.videoReviews.list, { videoId });
  const send = useMutation(api.videoReviews.send);
  const resend = useMutation(api.videoReviews.resend);
  const cancel = useMutation(api.videoReviews.cancel);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!approval) return null;
  const { reviews, previous, canSend, status } = approval;
  const offerSend = canEdit && canSend;
  if (reviews.length === 0 && !offerSend) return null;
  const run = (action: Promise<unknown>) => {
    setError(null);
    action.catch((cause) => setError(getErrorMessage(cause, "That didn't work. Try again.")));
  };

  return (
    <section
      aria-label="Client approval"
      className="max-h-[40%] shrink-0 overflow-y-auto border-b-2 border-(--border)! px-5 py-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h3 className="text-sm font-bold">Client approval</h3>
        {reviews.length > 0 && <StatusBadge status={status} />}
        {offerSend && reviews.length === 0 && (
          <Button
            size="sm"
            variant="primary"
            className="ml-auto shadow-none"
            onClick={() => setSending(true)}
          >
            Ask for approval
          </Button>
        )}
      </div>
      {reviews.length > 0 && (
        <ul className="mt-2 space-y-2">
          {reviews.map((review) => (
            <li key={review.requestId} className="flex items-start gap-2 text-sm">
              <div className="min-w-0 flex-1">
                <p>
                  <strong className="break-all">{review.name ?? review.email}</strong>{" "}
                  <span
                    className={
                      review.delivery === "failed" && !review.outcome
                        ? "font-bold text-(--destructive)"
                        : quiet
                    }
                  >
                    {progress(review, review.sentAt)}
                  </span>
                </p>
                {review.note && (
                  <p className="mt-1 border-l-4 border-(--accent)! pl-3 break-words whitespace-pre-wrap">
                    {review.note}
                  </p>
                )}
              </div>
              {canEdit && !review.removed && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={`More for ${review.name ?? review.email}`}
                      className="flex h-8 w-8 shrink-0 items-center justify-center hover:bg-(--surface-alt) focus-visible:outline-2 focus-visible:outline-(--accent)"
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => run(resend({ reviewId: review.requestId }))}>
                      Send the email again
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="text-[#dc2626] focus:text-[#dc2626]"
                      onSelect={() => run(cancel({ reviewId: review.requestId }))}
                    >
                      Remove their access
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </li>
          ))}
        </ul>
      )}
      {offerSend && reviews.length > 0 && (
        <button
          type="button"
          onClick={() => setSending(true)}
          className="mt-1 min-h-8 text-sm font-bold underline-offset-4 hover:underline"
        >
          Ask someone else
        </button>
      )}
      <FormError message={error} className="mt-2" />
      {sending && (
        <SendDialog
          kind="video"
          versionNumber={versionNumber}
          previous={reviews.length ? [] : previous}
          onClose={() => setSending(false)}
          onSend={async (reviewers, message) => {
            await send({ videoId, reviewers, message });
          }}
        />
      )}
    </section>
  );
}
