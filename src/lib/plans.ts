// Marketing copy for the plans. Prices and limits must match
// convex/billingHelpers.ts (TEAM_PLAN_MONTHLY_PRICE_USD / _STORAGE_LIMIT_BYTES).

export type MarketingPlan = {
  id: "basic" | "pro" | "studio";
  name: string;
  priceUsd: number;
  storage: string;
  // Storage limit in GB, with 1 TB = 1,024 GB (matches the byte limits in convex/billingHelpers.ts).
  storageGb: number;
  tagline: string;
  badge?: string;
};

export const PLANS: readonly MarketingPlan[] = [
  {
    id: "basic",
    name: "Basic",
    priceUsd: 9,
    storage: "500 GB",
    storageGb: 500,
    tagline: "Solo editors and small crews.",
  },
  {
    id: "pro",
    name: "Pro",
    priceUsd: 25,
    storage: "2 TB",
    storageGb: 2048,
    tagline: "Four times the room of Basic, for teams with several active projects.",
    badge: "Recommended",
  },
  {
    id: "studio",
    name: "Studio",
    priceUsd: 99,
    storage: "10 TB",
    storageGb: 10240,
    tagline: "Agencies and studios with years of footage.",
  },
];

export const STARTING_PRICE_USD = PLANS[0].priceUsd;
// Must match FREE_TRIAL_DAYS in convex/billingHelpers.ts (the no-card trial).
export const TRIAL_DAYS = 7;

// Frame.io Pro as published on frame.io/pricing: $15 per member per month,
// up to 5 members, 2 TB per member.
export const FRAMEIO_PRO = {
  pricePerMemberUsd: 15,
  maxMembers: 5,
  storagePerMemberTb: 2,
} as const;

// Frame.io plans as published on https://frame.io/pricing, checked 2026-12-06.
// Monthly prices. Pro and Team storage is a base amount plus an extra amount for
// every member after the first. External reviewers are free and need no account.
export const FRAMEIO_PRICING_CHECKED = "December 2026";
export const FRAMEIO_PRICING_URL = "https://frame.io/pricing";
export const FRAMEIO_ANNUAL_DISCOUNT = 0.13;

export const FRAMEIO_PLANS = {
  free: { name: "Free", pricePerMemberUsd: 0, maxMembers: 2, storageGb: 2 },
  pro: {
    name: "Pro",
    pricePerMemberUsd: 15,
    maxMembers: 5,
    baseStorageTb: 2,
    extraStoragePerMemberTb: 2,
  },
  team: {
    name: "Team",
    pricePerMemberUsd: 25,
    maxMembers: 15,
    baseStorageTb: 3,
    extraStoragePerMemberTb: 2,
  },
} as const;
