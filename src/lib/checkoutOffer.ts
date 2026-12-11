// The checkout terms the Billing page shows and holds checkout to.
//
// They come from billing.getTeamBilling. That query reads the clock, and
// Convex doesn't re-run it when a day passes, so an open tab can show
// yesterday's terms. When checkout refuses because the terms changed, it
// returns the current ones (convex/checkoutTerms.ts); the page shows those and
// the refusal's message instead, for as long as the Billing snapshot is the
// one that was refused. Any new snapshot (an operator extended the trial,
// another team, a re-run with new terms) replaces both.
import type { CheckoutTerms, CheckoutTermsChanged } from "@convex/checkoutTerms";

export { isCheckoutTermsChanged } from "@convex/checkoutTerms";

export type BillingOfferSnapshot = {
  checkoutTrialDays: number;
  checkoutEndsFreePeriodEarly: boolean;
  freeUntil: number | null;
  hasActiveSubscription: boolean;
};

/**
 * A refusal, remembered with the team and the snapshot it corrects. Its
 * message is cleared when the owner clicks again; its terms stay.
 */
export type RefusedOffer = {
  teamId: string;
  snapshotKey: string;
  terms: CheckoutTerms;
  message: string | null;
};

export function refusedOffer(
  teamId: string,
  billing: BillingOfferSnapshot | undefined,
  refusal: CheckoutTermsChanged,
): RefusedOffer {
  const { trialDays, endsFreePeriodEarly, message } = refusal;
  return {
    teamId,
    snapshotKey: offerSnapshotKey(billing),
    terms: { trialDays, endsFreePeriodEarly },
    message,
  };
}

/** Identifies one Billing snapshot of the offer: any change makes a new key. */
export function offerSnapshotKey(billing: BillingOfferSnapshot | undefined): string {
  if (!billing) return "loading";
  return [
    billing.hasActiveSubscription,
    billing.checkoutTrialDays,
    billing.checkoutEndsFreePeriodEarly,
    billing.freeUntil ?? "none",
  ].join("|");
}

/**
 * The terms to show and send, and the refusal message to show with them: a
 * refusal's while it still applies, else the snapshot's (and no message).
 */
export function currentOffer(
  teamId: string,
  billing: BillingOfferSnapshot | undefined,
  refused: RefusedOffer | null,
): { terms: CheckoutTerms; refusalMessage: string | null } {
  if (refused && refused.teamId === teamId && refused.snapshotKey === offerSnapshotKey(billing)) {
    return { terms: refused.terms, refusalMessage: refused.message };
  }
  return {
    terms: {
      trialDays: billing?.checkoutTrialDays ?? 0,
      endsFreePeriodEarly: billing?.checkoutEndsFreePeriodEarly ?? false,
    },
    refusalMessage: null,
  };
}
