// Marketing copy for the plans. Prices and limits must match
// convex/billingHelpers.ts (TEAM_PLAN_MONTHLY_PRICE_USD / _STORAGE_LIMIT_BYTES).

export type MarketingPlan = {
  id: "basic" | "pro" | "studio";
  name: string;
  priceUsd: number;
  storage: string;
  tagline: string;
  badge?: string;
};

export const PLANS: readonly MarketingPlan[] = [
  {
    id: "basic",
    name: "Basic",
    priceUsd: 9,
    storage: "500 GB",
    tagline: "Solo editors and small crews.",
  },
  {
    id: "pro",
    name: "Pro",
    priceUsd: 25,
    storage: "2 TB",
    tagline: "Four times the room of Basic, for teams with several active projects.",
    badge: "Recommended",
  },
  {
    id: "studio",
    name: "Studio",
    priceUsd: 99,
    storage: "10 TB",
    tagline: "Agencies and studios with years of footage.",
  },
];

export const STARTING_PRICE_USD = PLANS[0].priceUsd;
export const TRIAL_DAYS = 7;

// Frame.io Pro as published on frame.io/pricing: $15 per member per month,
// up to 5 members, 2 TB per member.
export const FRAMEIO_PRO = {
  pricePerMemberUsd: 15,
  maxMembers: 5,
  storagePerMemberTb: 2,
} as const;
