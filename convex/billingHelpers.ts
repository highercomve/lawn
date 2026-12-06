import { ConvexError } from "convex/values";
import { Id } from "./_generated/dataModel";
import { MutationCtx, QueryCtx } from "./_generated/server";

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

export function hasActiveTeamSubscriptionStatus(status: string | undefined | null): boolean {
  return status === "active" || status === "trialing" || status === "past_due";
}

type BillingCtx = QueryCtx | MutationCtx;

export async function getTeamSubscriptionState(ctx: BillingCtx, teamId: Id<"teams">) {
  const team = await ctx.db.get(teamId);
  if (!team) {
    throw new Error("Team not found");
  }

  // A complimentary plan wins over whatever Polar says.
  if (team.compPlan) {
    return {
      team,
      plan: team.compPlan,
      hasActiveSubscription: true,
      hasPaidSubscription: hasActiveTeamSubscriptionStatus(team.billingStatus),
      isComplimentary: true,
    };
  }

  const plan =
    resolvePlanFromPolarProductId(team.polarProductId) ?? normalizeStoredTeamPlan(team.plan);
  const hasActiveSubscription = hasActiveTeamSubscriptionStatus(team.billingStatus);

  return {
    team,
    plan,
    hasActiveSubscription,
    hasPaidSubscription: hasActiveSubscription,
    isComplimentary: false,
  };
}

export async function getTeamStorageUsedBytes(ctx: BillingCtx, teamId: Id<"teams">) {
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
  let total = assetsByProject.flat().reduce((sum, asset) => sum + asset.size, 0);
  for (const videos of videosByProject) {
    for (const video of videos) {
      if (video.status === "failed") continue;
      if (typeof video.fileSize === "number" && Number.isFinite(video.fileSize)) {
        total += video.fileSize;
      }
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
  const [state, storageUsedBytes] = await Promise.all([
    assertTeamHasActiveSubscription(ctx, teamId),
    getTeamStorageUsedBytes(ctx, teamId),
  ]);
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
