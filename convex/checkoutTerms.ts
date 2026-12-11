// The checkout terms Billing shows, and the refusal createSubscriptionCheckout
// sends when they changed since. Shared by the server (billing.ts) and the
// Billing page (src/lib/checkoutOffer.ts), so both sides read one shape.
// No imports: the page bundles this file.

export type CheckoutTerms = {
  /** Trial days Polar's checkout would give now (0: billed right away). */
  trialDays: number;
  /** Choosing a plan now ends a trial that has more days left than checkout carries. */
  endsFreePeriodEarly: boolean;
};

export type CheckoutTermsChanged = CheckoutTerms & {
  kind: "checkout_terms_changed";
  message: string;
};

export function isCheckoutTermsChanged(data: unknown): data is CheckoutTermsChanged {
  if (typeof data !== "object" || data === null) return false;
  const value = data as Record<string, unknown>;
  return (
    value.kind === "checkout_terms_changed" &&
    typeof value.trialDays === "number" &&
    typeof value.endsFreePeriodEarly === "boolean" &&
    typeof value.message === "string"
  );
}

/** What the owner is told when the terms changed between the page and the click. */
export function termsChangedMessage(terms: CheckoutTerms): string {
  const start =
    terms.trialDays > 0
      ? `billing now starts in ${terms.trialDays} ${terms.trialDays === 1 ? "day" : "days"}`
      : "billing now starts right away";
  const early = terms.endsFreePeriodEarly ? ", and the rest of your free period ends then" : "";
  return `Your checkout terms changed: ${start}${early}. Click again to continue.`;
}
