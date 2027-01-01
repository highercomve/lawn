import { ConvexError } from "convex/values";
import { Doc, Id } from "./_generated/dataModel";
import { MutationCtx, QueryCtx } from "./_generated/server";
import { PLAN_RANK } from "./planRank";
import { REFUND_WINDOW_DAYS } from "./refundPolicy";
import { hasStoredFile } from "./videoUploadRules";

export type TeamPlan = "basic" | "pro" | "studio";

const GIBIBYTE = 1024 ** 3;

export const TEAM_PLAN_MONTHLY_PRICE_USD: Record<TeamPlan, number> = {
  basic: 9,
  pro: 25,
  studio: 99,
};

export const TEAM_PLAN_STORAGE_LIMIT_BYTES: Record<TeamPlan, number> = {
  basic: 500 * GIBIBYTE,
  pro: 2048 * GIBIBYTE,
  studio: 10240 * GIBIBYTE,
};

// Polar product IDs for each plan (a monthly product per plan in Polar).
const PLAN_PRODUCT_ENV: Record<TeamPlan, string> = {
  basic: "POLAR_PRODUCT_BASIC_MONTHLY",
  pro: "POLAR_PRODUCT_PRO_MONTHLY",
  studio: "POLAR_PRODUCT_STUDIO_MONTHLY",
};

function hasText(value: string | undefined | null): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function normalizeStoredTeamPlan(plan: string): TeamPlan {
  switch (plan) {
    case "studio":
      return "studio";
    case "pro":
    case "team": // legacy name for Pro
      return "pro";
    default:
      return "basic";
  }
}

export function resolvePlanFromPolarProductId(
  productId: string | undefined | null,
): TeamPlan | null {
  if (!hasText(productId)) return null;
  for (const plan of Object.keys(PLAN_PRODUCT_ENV) as TeamPlan[]) {
    const configured = process.env[PLAN_PRODUCT_ENV[plan]];
    if (hasText(configured) && configured.trim() === productId) return plan;
  }
  return null;
}

export function getPolarProductIdForPlan(plan: TeamPlan): string {
  const variableName = PLAN_PRODUCT_ENV[plan];
  const value = process.env[variableName];
  if (!hasText(value)) {
    throw new Error(`${variableName} is not configured`);
  }
  return value.trim();
}

export const DAY_MS = 24 * 60 * 60 * 1000;

// --- Free plans: comp plans and the no-card trial ---------------------------
//
// A comp plan (teams.compPlan) gives a team a plan without paying. With an end
// date (compUntil) it is a free period that stops unless they choose a plan:
// either the no-card trial an owner's first team gets, or an operator's timed comp.
// The trial is a Basic comp plan whose end is also recorded in trialEndsAt,
// which stays after it ends. The freeTrials table records who used a trial.

/** An owner's first team gets this many days of Basic, without a card (one trial per person). */
export const FREE_TRIAL_DAYS = 7;
export const FREE_TRIAL_PLAN: TeamPlan = "basic";

type CompFields = {
  compPlan?: string;
  compUntil?: number;
  trialEndsAt?: number;
  polarSubscriptionId?: string;
  stripeSubscriptionId?: string;
  subscribedAt?: number;
  firstPaidAt?: number;
  billingStatus?: string;
};

// A Polar subscription that never became active (the first payment failed).
const NEVER_ACTIVE_STATUSES = new Set(["incomplete", "incomplete_expired"]);

/** The comp plan counts now: set, and its end date (if any) is still ahead. */
export function compIsActive(team: CompFields, now: number): boolean {
  return Boolean(team.compPlan) && (team.compUntil === undefined || team.compUntil > now);
}

/** When the team's free period (a comp plan with an end date) ends, or null. */
export function freePeriodEndsAt(team: CompFields, now: number): number | null {
  return compIsActive(team, now) && team.compUntil !== undefined ? team.compUntil : null;
}

/**
 * The comp plan is the no-card trial, whatever the time: Basic, ending at
 * trialEndsAt, on a team that never subscribed (as setTeamCompPlan decides
 * when it extends a trial). A Basic comp on a team that paid before is an
 * operator's, even if it ends on the old trial date.
 */
export function isFreeTrialComp(team: CompFields): boolean {
  return (
    team.compPlan === FREE_TRIAL_PLAN &&
    team.trialEndsAt !== undefined &&
    team.compUntil === team.trialEndsAt &&
    !everSubscribed(team)
  );
}

/** The team is on its no-card trial right now (not an operator's comp). */
export function isOnFreeTrial(team: CompFields, now: number): boolean {
  return isFreeTrialComp(team) && compIsActive(team, now);
}

export { PLAN_RANK };

/** The team ever had a paid (or card) subscription; a checkout whose first payment failed doesn't count. */
export function everSubscribed(team: CompFields): boolean {
  if (team.subscribedAt !== undefined || team.stripeSubscriptionId) return true;
  return Boolean(team.polarSubscriptionId) && !NEVER_ACTIVE_STATUSES.has(team.billingStatus ?? "");
}

/** The team counts against its owner's one trial: it had the trial or a subscription. */
export function usedTrialOrPlan(team: CompFields): boolean {
  return team.trialEndsAt !== undefined || everSubscribed(team);
}

/** A freeTrials row says the person used the trial (or paid on a team since deleted). */
async function hasFreeTrialRecord(ctx: BillingCtx, userClerkId: string): Promise<boolean> {
  const row = await ctx.db
    .query("freeTrials")
    .withIndex("by_user", (q) => q.eq("userClerkId", userClerkId))
    .first();
  return row !== null;
}

/**
 * Keeps a team's trial or subscription in the owner's history: writes the
 * freeTrials row if the team had either and the owner has none yet. Called
 * before a team is deleted, and by the migration for teams from before
 * freeTrials existed. Idempotent.
 */
export async function recordTrialOrPlan(ctx: MutationCtx, team: Doc<"teams">): Promise<boolean> {
  if (!usedTrialOrPlan(team)) return false;
  if (await hasFreeTrialRecord(ctx, team.ownerClerkId)) return false;
  await ctx.db.insert("freeTrials", {
    userClerkId: team.ownerClerkId,
    teamId: team._id,
    startedAt: team._creationTime,
  });
  return true;
}

/** The person already used their one no-card trial or subscribed on a team they own. */
async function ownerHadTrialOrPlan(ctx: BillingCtx, userClerkId: string): Promise<boolean> {
  if (await hasFreeTrialRecord(ctx, userClerkId)) return true;
  const memberships = await ctx.db
    .query("teamMembers")
    .withIndex("by_user", (q) => q.eq("userClerkId", userClerkId))
    .collect();
  for (const membership of memberships) {
    if (membership.role !== "owner") continue;
    const team = await ctx.db.get(membership.teamId);
    if (team && usedTrialOrPlan(team)) return true;
  }
  return false;
}

/**
 * Starts the no-card trial on a team its owner just created, unless they had
 * one (or a subscription) before: one trial per person, even after deleting
 * the team. Returns whether it started.
 */
export async function startFreeTrial(
  ctx: MutationCtx,
  teamId: Id<"teams">,
  ownerClerkId: string,
  now: number,
): Promise<boolean> {
  if (await ownerHadTrialOrPlan(ctx, ownerClerkId)) return false;
  const trialEndsAt = now + FREE_TRIAL_DAYS * DAY_MS;
  await ctx.db.patch(teamId, {
    compPlan: FREE_TRIAL_PLAN,
    compNote: "Free trial",
    compUntil: trialEndsAt,
    trialEndsAt,
  });
  await ctx.db.insert("freeTrials", { userClerkId: ownerClerkId, teamId, startedAt: now });
  return true;
}

/**
 * Trial days for a Polar checkout: the full days left of a free period (the
 * no-card trial, or an operator's timed comp), at most FREE_TRIAL_DAYS. None
 * otherwise: the no-card trial is the only trial, so checkout after it (or on
 * another team) charges right away.
 */
export function checkoutTrialDays(team: CompFields, now: number): number {
  const freeUntil = freePeriodEndsAt(team, now);
  if (freeUntil === null) return 0;
  return Math.min(Math.floor((freeUntil - now) / DAY_MS), FREE_TRIAL_DAYS);
}

/** Subscribing now ends a (possibly extended) trial that has more full days left than checkout carries; an operator's comp never ends early. */
export function checkoutEndsFreePeriodEarly(team: CompFields, now: number): boolean {
  // Only the trial ends when they subscribe; an operator's comp runs on.
  if (!isOnFreeTrial(team, now)) return false;
  const freeUntil = freePeriodEndsAt(team, now);
  return freeUntil !== null && Math.floor((freeUntil - now) / DAY_MS) > FREE_TRIAL_DAYS;
}

/** The team paid (Polar reported it active) within the last 14 days: offer the refund. */
export function withinRefundWindow(team: CompFields, now: number): boolean {
  return team.firstPaidAt !== undefined && now - team.firstPaidAt <= REFUND_WINDOW_DAYS * DAY_MS;
}

export function hasActiveTeamSubscriptionStatus(status: string | undefined | null): boolean {
  return status === "active" || status === "trialing" || status === "past_due";
}

type BillingCtx = QueryCtx | MutationCtx;

export async function getTeamSubscriptionState(
  ctx: BillingCtx,
  teamId: Id<"teams">,
  now: number = Date.now(),
) {
  const team = await ctx.db.get(teamId);
  if (!team) {
    throw new Error("Team not found");
  }

  const paidPlan =
    resolvePlanFromPolarProductId(team.polarProductId) ?? normalizeStoredTeamPlan(team.plan);
  const hasPaidSubscription = hasActiveTeamSubscriptionStatus(team.billingStatus);

  // A comp plan counts until its end date. If the team also pays, it gets the
  // higher of the two: an operator's comp never hides a plan they pay for
  // (Polar events leave operator comps alone, so both can be active).
  if (
    team.compPlan &&
    compIsActive(team, now) &&
    (!hasPaidSubscription || PLAN_RANK[team.compPlan] > PLAN_RANK[paidPlan])
  ) {
    return {
      team,
      plan: team.compPlan,
      // The plan Polar bills for, under the comp (null when not paying).
      subscribedPlan: hasPaidSubscription ? paidPlan : null,
      hasActiveSubscription: true,
      hasPaidSubscription,
      isComplimentary: true,
    };
  }

  return {
    team,
    plan: paidPlan,
    subscribedPlan: hasPaidSubscription ? paidPlan : null,
    hasActiveSubscription: hasPaidSubscription,
    hasPaidSubscription,
    isComplimentary: false,
  };
}

/** An upload in progress reserves its size. A failed video counts while its file is stored. */
export function videoStorageBytes(video: Doc<"videos"> | null) {
  if (!video || (video.status === "failed" && !hasStoredFile(video))) return 0;
  const size = video.fileSize;
  return typeof size === "number" && Number.isFinite(size) ? size : 0;
}

export function findTeamStorage(ctx: BillingCtx, teamId: Id<"teams">) {
  return ctx.db
    .query("teamStorage")
    .withIndex("by_team_id", (q) => q.eq("teamId", teamId))
    .unique();
}

export async function getTeamStorageUsedBytes(ctx: BillingCtx, teamId: Id<"teams">) {
  const storage = await findTeamStorage(ctx, teamId);
  return storage?.usedBytes ?? (await countTeamStorageBytes(ctx, teamId));
}

export async function countTeamStorageBytes(ctx: BillingCtx, teamId: Id<"teams">) {
  const projects = await ctx.db
    .query("projects")
    .withIndex("by_team", (q) => q.eq("teamId", teamId))
    .collect();

  const videosByProject = await Promise.all(
    projects.map((project) =>
      ctx.db
        .query("videos")
        .withIndex("by_project", (q) => q.eq("projectId", project._id))
        .collect(),
    ),
  );

  const assetsByProject = await Promise.all(
    projects.map((project) =>
      ctx.db
        .query("projectAssets")
        .withIndex("by_project", (q) => q.eq("projectId", project._id))
        .collect(),
    ),
  );
  const scriptsByProject = await Promise.all(
    projects.map((project) =>
      ctx.db
        .query("scripts")
        .withIndex("by_project", (q) => q.eq("projectId", project._id))
        .collect(),
    ),
  );
  let total = assetsByProject.flat().reduce((sum, asset) => sum + asset.size, 0);
  total += scriptsByProject.flat().reduce((sum, script) => sum + script.pictureBytes, 0);
  for (const videos of videosByProject) {
    for (const video of videos) {
      total += videoStorageBytes(video);
    }
  }

  return total;
}

export async function assertTeamHasActiveSubscription(ctx: BillingCtx, teamId: Id<"teams">) {
  const state = await getTeamSubscriptionState(ctx, teamId);
  if (!state.hasActiveSubscription) {
    throw new ConvexError("An active Basic or Pro subscription is required.");
  }
  return state;
}

export async function assertTeamCanStoreBytes(
  ctx: BillingCtx,
  teamId: Id<"teams">,
  incomingBytes: number,
) {
  const state = await assertTeamHasActiveSubscription(ctx, teamId);
  const storageUsedBytes = await getTeamStorageUsedBytes(ctx, teamId);
  const storageLimitBytes = TEAM_PLAN_STORAGE_LIMIT_BYTES[state.plan];
  const requestedBytes = Number.isFinite(incomingBytes) ? Math.max(0, incomingBytes) : 0;

  if (storageUsedBytes + requestedBytes > storageLimitBytes) {
    throw new ConvexError(
      state.plan === "studio"
        ? "Storage limit reached for the Studio plan. Delete old videos or versions to free up space."
        : `Storage limit reached for the ${state.plan === "pro" ? "Pro" : "Basic"} plan. Upgrade to continue uploading.`,
    );
  }

  return {
    ...state,
    storageUsedBytes,
    storageLimitBytes,
  };
}
