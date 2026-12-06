// Pure pricing logic for the Frame.io cost calculator. All prices live in
// ./plans. Storage is in GB with 1 TB = 1,024 GB, the same unit cutroom's own
// plan limits use.

import { FRAMEIO_ANNUAL_DISCOUNT, FRAMEIO_PLANS, PLANS, type MarketingPlan } from "./plans";

export const GB_PER_TB = 1024;
export const MIN_MEMBERS = 1;
export const MAX_MEMBERS = 30;

export type Billing = "monthly" | "annual";

export type StorageOption = { id: string; label: string; gb: number };

// "More than 10 TB" is modelled as just over 10 TB: we don't know the real
// figure, so the result is a floor, and the page says so.
export const STORAGE_OPTIONS: readonly StorageOption[] = [
  { id: "100gb", label: "100 GB", gb: 100 },
  { id: "500gb", label: "500 GB", gb: 500 },
  { id: "1tb", label: "1 TB", gb: GB_PER_TB },
  { id: "2tb", label: "2 TB", gb: 2 * GB_PER_TB },
  { id: "5tb", label: "5 TB", gb: 5 * GB_PER_TB },
  { id: "10tb", label: "10 TB", gb: 10 * GB_PER_TB },
  { id: "over10tb", label: "More than 10 TB", gb: 10 * GB_PER_TB + 1 },
];

export const DEFAULT_MEMBERS = 5;
export const DEFAULT_STORAGE_ID = "1tb";
export const DEFAULT_BILLING: Billing = "monthly";

export type FrameioPlanId = "free" | "pro" | "team";

export type FrameioPlanQuote = {
  kind: "plan";
  plan: FrameioPlanId;
  name: string;
  members: number;
  storageIncludedGb: number;
  /** Per month. On annual billing this is the yearly price divided by 12. */
  monthlyUsd: number;
  yearlyUsd: number;
};

export type FrameioEnterpriseQuote = {
  kind: "enterprise";
  /** Why no self-serve plan fits. */
  reason: "members" | "storage";
  /**
   * Storage-limited only: the cheapest Pro or Team setup that fits if you
   * added seats, since Frame.io storage grows with member count.
   */
  withMoreSeats: FrameioPlanQuote | null;
};

export type FrameioQuote = FrameioPlanQuote | FrameioEnterpriseQuote;

export type CutroomQuote =
  | {
      kind: "plan";
      plan: MarketingPlan["id"];
      name: string;
      storageIncludedGb: number;
      monthlyUsd: number;
      yearlyUsd: number;
    }
  | { kind: "contact" };

export type Verdict =
  | "cutroom-cheaper"
  | "frameio-cheaper"
  | "same"
  | "frameio-quote"
  | "cutroom-contact"
  | "both-contact";

export type CostComparison = {
  frameio: FrameioQuote;
  cutroom: CutroomQuote;
  verdict: Verdict;
  /** Cutroom minus Frame.io. Negative means cutroom is cheaper. Null if either side has no price. */
  differenceMonthlyUsd: number | null;
  differenceYearlyUsd: number | null;
};

export type CostInput = {
  members: number;
  storageGb: number;
  billing: Billing;
};

const round2 = (value: number) => Math.round(value * 100) / 100;

export function clampMembers(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MEMBERS;
  return Math.min(MAX_MEMBERS, Math.max(MIN_MEMBERS, Math.round(value)));
}

export function frameioIncludedStorageGb(plan: "pro" | "team", members: number): number {
  const { baseStorageTb, extraStoragePerMemberTb } = FRAMEIO_PLANS[plan];
  return (baseStorageTb + extraStoragePerMemberTb * (members - 1)) * GB_PER_TB;
}

function priceFor(
  plan: FrameioPlanId,
  members: number,
  storageIncludedGb: number,
  billing: Billing,
): FrameioPlanQuote {
  const listMonthly = FRAMEIO_PLANS[plan].pricePerMemberUsd * members;
  const discount = billing === "annual" ? 1 - FRAMEIO_ANNUAL_DISCOUNT : 1;
  const yearlyUsd = round2(listMonthly * 12 * discount);
  return {
    kind: "plan",
    plan,
    name: FRAMEIO_PLANS[plan].name,
    members,
    storageIncludedGb,
    monthlyUsd: round2(yearlyUsd / 12),
    yearlyUsd,
  };
}

// Cheapest self-serve plan that fits both the member count and the storage.
function fitPlan(members: number, storageGb: number, billing: Billing): FrameioPlanQuote | null {
  if (members <= FRAMEIO_PLANS.free.maxMembers && storageGb <= FRAMEIO_PLANS.free.storageGb) {
    return priceFor("free", members, FRAMEIO_PLANS.free.storageGb, billing);
  }
  if (members <= FRAMEIO_PLANS.pro.maxMembers) {
    const included = frameioIncludedStorageGb("pro", members);
    if (included >= storageGb) return priceFor("pro", members, included, billing);
  }
  if (members <= FRAMEIO_PLANS.team.maxMembers) {
    const included = frameioIncludedStorageGb("team", members);
    if (included >= storageGb) return priceFor("team", members, included, billing);
  }
  return null;
}

export function frameioQuote({ members, storageGb, billing }: CostInput): FrameioQuote {
  const m = clampMembers(members);
  const fit = fitPlan(m, storageGb, billing);
  if (fit) return fit;

  if (m > FRAMEIO_PLANS.team.maxMembers) {
    return { kind: "enterprise", reason: "members", withMoreSeats: null };
  }

  let withMoreSeats: FrameioPlanQuote | null = null;
  for (let seats = m + 1; seats <= FRAMEIO_PLANS.team.maxMembers; seats++) {
    const option = fitPlan(seats, storageGb, billing);
    if (option && (!withMoreSeats || option.yearlyUsd < withMoreSeats.yearlyUsd)) {
      withMoreSeats = option;
    }
  }
  return { kind: "enterprise", reason: "storage", withMoreSeats };
}

export function cutroomQuote(storageGb: number): CutroomQuote {
  const plan = PLANS.find((candidate) => candidate.storageGb >= storageGb);
  if (!plan) return { kind: "contact" };
  return {
    kind: "plan",
    plan: plan.id,
    name: plan.name,
    storageIncludedGb: plan.storageGb,
    monthlyUsd: plan.priceUsd,
    yearlyUsd: plan.priceUsd * 12,
  };
}

export function compareCosts(input: CostInput): CostComparison {
  const frameio = frameioQuote(input);
  const cutroom = cutroomQuote(input.storageGb);

  let verdict: Verdict;
  let differenceMonthlyUsd: number | null = null;
  let differenceYearlyUsd: number | null = null;

  if (frameio.kind === "plan" && cutroom.kind === "plan") {
    differenceMonthlyUsd = round2(cutroom.monthlyUsd - frameio.monthlyUsd);
    differenceYearlyUsd = round2(cutroom.yearlyUsd - frameio.yearlyUsd);
    verdict =
      differenceYearlyUsd < 0
        ? "cutroom-cheaper"
        : differenceYearlyUsd > 0
          ? "frameio-cheaper"
          : "same";
  } else if (frameio.kind === "plan") {
    verdict = "cutroom-contact";
  } else if (cutroom.kind === "plan") {
    verdict = "frameio-quote";
  } else {
    verdict = "both-contact";
  }

  return { frameio, cutroom, verdict, differenceMonthlyUsd, differenceYearlyUsd };
}

export function formatUsd(value: number): string {
  const hasCents = Math.round(value * 100) % 100 !== 0;
  return `$${value.toLocaleString("en-US", {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

export function formatStorage(gb: number): string {
  if (gb >= GB_PER_TB) {
    const tb = gb / GB_PER_TB;
    return `${Number.isInteger(tb) ? tb : tb.toFixed(1)} TB`;
  }
  return `${gb} GB`;
}
