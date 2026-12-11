// Plans from lowest to highest. Shared by the server (billingHelpers) and the
// Billing page; no imports, so the page can bundle it.
export const PLAN_RANK = { basic: 0, pro: 1, studio: 2 } as const;
