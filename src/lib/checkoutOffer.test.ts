import assert from "node:assert/strict";
import test from "node:test";
import { termsChangedMessage, type CheckoutTermsChanged } from "@convex/checkoutTerms";
import {
  currentOffer,
  isCheckoutTermsChanged,
  offerSnapshotKey,
  refusedOffer,
} from "./checkoutOffer";

const billing = {
  checkoutTrialDays: 1,
  checkoutEndsFreePeriodEarly: false,
  freeUntil: 1000,
  hasActiveSubscription: true,
};

function refusal(trialDays: number, endsFreePeriodEarly: boolean): CheckoutTermsChanged {
  const terms = { trialDays, endsFreePeriodEarly };
  return { kind: "checkout_terms_changed", ...terms, message: termsChangedMessage(terms) };
}

test("without a refusal, the Billing snapshot's terms are used, with no message", () => {
  assert.deepEqual(currentOffer("team_a", billing, null), {
    terms: { trialDays: 1, endsFreePeriodEarly: false },
    refusalMessage: null,
  });
  assert.deepEqual(currentOffer("team_a", undefined, null).terms, {
    trialDays: 0,
    endsFreePeriodEarly: false,
  });
});

test("a refusal's terms and message apply while the snapshot is the one it corrected", () => {
  const offer = currentOffer("team_a", billing, refusedOffer("team_a", billing, refusal(0, false)));
  assert.deepEqual(offer.terms, { trialDays: 0, endsFreePeriodEarly: false });
  assert.match(offer.refusalMessage ?? "", /checkout terms changed: billing now starts right away/);
});

test("clicking again clears the message but keeps the corrected terms", () => {
  const refused = { ...refusedOffer("team_a", billing, refusal(0, false)), message: null };
  assert.deepEqual(currentOffer("team_a", billing, refused), {
    terms: { trialDays: 0, endsFreePeriodEarly: false },
    refusalMessage: null,
  });
});

test("an extended trial crossing the cap: the refusal's flag replaces the snapshot's", () => {
  const longComp = { ...billing, checkoutTrialDays: 7, checkoutEndsFreePeriodEarly: true };
  const refused = refusedOffer("team_a", longComp, refusal(6, false));
  assert.deepEqual(currentOffer("team_a", longComp, refused).terms, {
    trialDays: 6,
    endsFreePeriodEarly: false,
  });
});

test("a new snapshot replaces the refusal and its message, even with the same day count", () => {
  const refused = refusedOffer("team_a", billing, refusal(0, false));
  // An operator extended the trial: same day count, new end date.
  const extended = { ...billing, freeUntil: 5000 };
  assert.deepEqual(currentOffer("team_a", extended, refused), {
    terms: { trialDays: 1, endsFreePeriodEarly: false },
    refusalMessage: null,
  });
  // Checkout availability changed (e.g. subscribed in another tab): new snapshot.
  const changed = { ...billing, hasActiveSubscription: false };
  assert.notEqual(offerSnapshotKey(changed), offerSnapshotKey(billing));
  assert.equal(currentOffer("team_a", changed, refused).refusalMessage, null);
  // Another team with the same snapshot doesn't inherit it.
  assert.equal(currentOffer("team_b", billing, refused).refusalMessage, null);
});

test("only a well-formed refusal is recognized", () => {
  assert.equal(isCheckoutTermsChanged(refusal(0, false)), true);
  assert.equal(isCheckoutTermsChanged({ kind: "checkout_terms_changed", trialDays: 0 }), false);
  assert.equal(isCheckoutTermsChanged("Your checkout terms changed."), false);
  assert.equal(isCheckoutTermsChanged(null), false);
});

test("the message says when billing starts and whether the free period ends early", () => {
  assert.match(termsChangedMessage({ trialDays: 1, endsFreePeriodEarly: false }), /in 1 day\./);
  assert.match(
    termsChangedMessage({ trialDays: 7, endsFreePeriodEarly: true }),
    /in 7 days, and the rest of your free period ends then/,
  );
});
