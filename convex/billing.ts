import { createCheckouts } from "@polar-sh/sdk/2026-10/services/checkouts";
import { createCustomerSessions } from "@polar-sh/sdk/2026-10/services/customer_sessions";
import {
  getSubscriptions,
  listSubscriptions,
  updateSubscriptions,
} from "@polar-sh/sdk/2026-10/services/subscriptions";
import { ConvexError, v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalQuery, query, type ActionCtx } from "./_generated/server";
import { action, internalMutation } from "./functions";
import { getIdentity, requireTeamAccess } from "./auth";
import {
  getPolarProductIdForPlan,
  getTeamStorageUsedBytes,
  getTeamSubscriptionState,
  checkoutEndsFreePeriodEarly,
  checkoutTrialDays,
  withinRefundWindow,
  everSubscribed,
  FREE_TRIAL_PLAN,
  freePeriodEndsAt,
  isFreeTrialComp,
  PLAN_RANK,
  hasActiveTeamSubscriptionStatus,
  isOnFreeTrial,
  normalizeStoredTeamPlan,
  resolvePlanFromPolarProductId,
  TEAM_PLAN_MONTHLY_PRICE_USD,
  TEAM_PLAN_STORAGE_LIMIT_BYTES,
  type TeamPlan,
} from "./billingHelpers";
import { getPolarCore, subscriptionSyncData, type PolarSubscription } from "./polarClient";
import { termsChangedMessage, type CheckoutTermsChanged } from "./checkoutTerms";

const teamPlanValidator = v.union(v.literal("basic"), v.literal("pro"), v.literal("studio"));
const teamRoleValidator = v.union(
  v.literal("owner"),
  v.literal("admin"),
  v.literal("member"),
  v.literal("viewer"),
);

const syncArgs = {
  teamId: v.optional(v.string()),
  polarCustomerId: v.optional(v.string()),
  polarSubscriptionId: v.string(),
  polarSubscriptionModifiedAt: v.optional(v.number()),
  polarProductId: v.optional(v.string()),
  status: v.string(),
  currentPeriodEnd: v.optional(v.number()),
  cancelAtPeriodEnd: v.optional(v.boolean()),
};

async function requireOwnedTeam(ctx: ActionCtx, teamId: Id<"teams">) {
  const team = await ctx.runQuery(api.teams.get, { teamId });
  if (!team) {
    throw new Error("Team not found");
  }
  if (team.role !== "owner") {
    throw new ConvexError("Only team owners can manage billing.");
  }
  return team;
}

export const createSubscriptionCheckout = action({
  args: {
    teamId: v.id("teams"),
    plan: teamPlanValidator,
    successUrl: v.string(),
    cancelUrl: v.string(),
    // The terms Billing showed. If either changed since (a day passed, an
    // operator extended the trial), checkout stops so the owner sees the new
    // terms before paying.
    expectedTrialDays: v.optional(v.number()),
    expectedEndsFreePeriodEarly: v.optional(v.boolean()),
  },
  returns: v.object({
    sessionId: v.string(),
    url: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args): Promise<{ sessionId: string; url: string | null }> => {
    const identity = await getIdentity(ctx);
    const team = await requireOwnedTeam(ctx, args.teamId);

    if (hasActiveTeamSubscriptionStatus(team.billingStatus) && team.polarSubscriptionId) {
      throw new ConvexError(
        "This team already has an active subscription. Use the billing portal to manage it.",
      );
    }

    const now = Date.now();
    const terms = {
      trialDays: checkoutTrialDays(team, now),
      endsFreePeriodEarly: checkoutEndsFreePeriodEarly(team, now),
    };
    const changed =
      (args.expectedTrialDays !== undefined && args.expectedTrialDays !== terms.trialDays) ||
      (args.expectedEndsFreePeriodEarly !== undefined &&
        args.expectedEndsFreePeriodEarly !== terms.endsFreePeriodEarly);
    if (changed) {
      // Data, not just text: the page shows the new terms and sends them on
      // the next click (its own snapshot doesn't refresh when a day passes).
      const refusal = {
        kind: "checkout_terms_changed",
        ...terms,
        message: termsChangedMessage(terms),
      } satisfies CheckoutTermsChanged;
      throw new ConvexError(refusal);
    }
    const email =
      typeof identity.email === "string" && identity.email.length > 0 ? identity.email : undefined;

    await ctx.runMutation(internal.activation.markCheckoutStarted, { teamId: team._id });

    // The team's _id is the Polar customer's external ID, so subscriptions,
    // webhooks and the customer portal all resolve back to this team.
    const checkout = await createCheckouts(getPolarCore())({
      products: [getPolarProductIdForPlan(args.plan)],
      external_customer_id: team._id,
      customer_email: email,
      metadata: { teamId: team._id, plan: args.plan, teamSlug: team.slug },
      success_url: args.successUrl,
      return_url: args.cancelUrl,
      allow_discount_codes: true,
      // No trial days: say so, or Polar would apply the product's own trial.
      // The days are counted when the session is made; a checkout completed
      // later can run up to a day past the free period, which we accept.
      ...(terms.trialDays > 0
        ? { trial_interval: "day", trial_interval_count: terms.trialDays }
        : { allow_trial: false }),
    });

    return { sessionId: checkout.id, url: checkout.url };
  },
});

export const reconcileTeamSubscription = action({
  args: {
    teamId: v.id("teams"),
  },
  returns: v.object({
    status: v.union(v.literal("synced"), v.literal("no_customer"), v.literal("not_found")),
  }),
  handler: async (ctx, args) => {
    const team = await requireOwnedTeam(ctx, args.teamId);

    if (!team.polarCustomerId && !team.polarSubscriptionId) {
      return { status: "no_customer" as const };
    }

    const result = await listSubscriptions(getPolarCore())({
      external_customer_id: team._id,
      limit: 100,
    });
    const newestFirst = [...result.items].sort(
      (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
    );
    const subscription =
      newestFirst.find((candidate) => candidate.id === team.polarSubscriptionId) ??
      newestFirst.find((candidate) => hasActiveTeamSubscriptionStatus(candidate.status)) ??
      newestFirst[0];

    if (!subscription) {
      return { status: "not_found" as const };
    }

    await ctx.runMutation(internal.billing.syncTeamSubscriptionFromPolar, {
      ...subscriptionSyncData(subscription),
      teamId: team._id,
    });
    return { status: "synced" as const };
  },
});

export const createCustomerPortalSession = action({
  args: {
    teamId: v.id("teams"),
    returnUrl: v.string(),
  },
  returns: v.object({
    url: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string }> => {
    const team = await requireOwnedTeam(ctx, args.teamId);

    if (!team.polarCustomerId) {
      throw new ConvexError("No billing account found for this team yet.");
    }

    const session = await createCustomerSessions(getPolarCore())({
      external_customer_id: team._id,
      return_url: args.returnUrl,
    });
    return { url: session.customer_portal_url };
  },
});

export const updateTeamSubscriptionPlan = action({
  args: {
    teamId: v.id("teams"),
    plan: teamPlanValidator,
  },
  returns: v.object({
    plan: teamPlanValidator,
    subscriptionStatus: v.string(),
  }),
  handler: async (ctx, args): Promise<{ plan: TeamPlan; subscriptionStatus: string }> => {
    const team = await requireOwnedTeam(ctx, args.teamId);

    if (!team.polarSubscriptionId) {
      throw new ConvexError("No active subscription found for this team.");
    }

    const polar = getPolarCore();
    const subscription: PolarSubscription = await getSubscriptions(polar)(team.polarSubscriptionId);

    if (!hasActiveTeamSubscriptionStatus(subscription.status)) {
      throw new ConvexError("Only active subscriptions can be upgraded.");
    }

    const currentPlan =
      resolvePlanFromPolarProductId(subscription.product_id) ?? normalizeStoredTeamPlan(team.plan);

    if (args.plan === currentPlan) {
      throw new ConvexError(`This team is already on ${args.plan}.`);
    }
    if (PLAN_RANK[args.plan] <= PLAN_RANK[currentPlan]) {
      throw new ConvexError("Use the billing portal to downgrade this subscription.");
    }

    const updated = await updateSubscriptions(polar)(subscription.id, {
      product_id: getPolarProductIdForPlan(args.plan),
      proration_behavior: "invoice",
      metadata: { ...subscription.metadata, teamId: team._id, plan: args.plan },
    });

    await ctx.runMutation(internal.billing.syncTeamSubscriptionFromPolar, {
      ...subscriptionSyncData(updated),
      teamId: team._id,
    });

    return { plan: args.plan, subscriptionStatus: updated.status };
  },
});

export const getTeamBilling = query({
  args: {
    teamId: v.id("teams"),
  },
  returns: v.object({
    plan: teamPlanValidator,
    monthlyPriceUsd: v.number(),
    storageLimitBytes: v.number(),
    storageUsedBytes: v.number(),
    hasActiveSubscription: v.boolean(),
    subscriptionStatus: v.union(v.string(), v.null()),
    hasBillingAccount: v.boolean(),
    currentPeriodEnd: v.union(v.number(), v.null()),
    cancelAtPeriodEnd: v.boolean(),
    isComplimentary: v.boolean(),
    // The plan Polar bills for (null when not paying): upgrades start from it.
    subscribedPlan: v.union(teamPlanValidator, v.null()),
    // When a comp that outranks the paid plan ends (ms), or null.
    complimentaryUntil: v.union(v.number(), v.null()),
    // A free period without a card (the no-card trial or a timed comp): when
    // it ends (ms), or null. The plan stops then unless they choose one.
    freeUntil: v.union(v.number(), v.null()),
    onFreeTrial: v.boolean(),
    // The no-card trial ended and the team never subscribed.
    freeTrialEnded: v.boolean(),
    // Trial days a checkout would give now (0: charged right away), and
    // whether choosing a plan now ends a trial with more days left than that.
    checkoutTrialDays: v.number(),
    checkoutEndsFreePeriodEarly: v.boolean(),
    // Offer the 14-day refund: the team paid, it's within 14 days of the first
    // payment and nothing was refunded (requestRefund's order policy decides).
    canRequestRefund: v.boolean(),
    // Only a paid subscription blocks deleting the team (teams.deleteTeam).
    canDeleteTeam: v.boolean(),
    role: teamRoleValidator,
    canManageBilling: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const { membership } = await requireTeamAccess(ctx, args.teamId);
    const now = Date.now();
    const {
      team,
      plan,
      subscribedPlan,
      hasActiveSubscription,
      hasPaidSubscription,
      isComplimentary,
    } = await getTeamSubscriptionState(ctx, args.teamId, now);
    const storageUsedBytes = await getTeamStorageUsedBytes(ctx, args.teamId);
    const refunds = await ctx.db
      .query("refundRequests")
      .withIndex("by_team_id", (q) => q.eq("teamId", args.teamId))
      .take(20);
    const refunded = refunds.some((row) => row.status === "completed");

    return {
      plan,
      monthlyPriceUsd: TEAM_PLAN_MONTHLY_PRICE_USD[plan],
      storageLimitBytes: TEAM_PLAN_STORAGE_LIMIT_BYTES[plan],
      storageUsedBytes,
      hasActiveSubscription,
      subscriptionStatus: team.billingStatus ?? null,
      hasBillingAccount: Boolean(team.polarCustomerId),
      currentPeriodEnd: team.billingPeriodEnd ?? null,
      cancelAtPeriodEnd: team.billingCancelAtPeriodEnd ?? false,
      isComplimentary,
      subscribedPlan,
      complimentaryUntil: isComplimentary && hasPaidSubscription ? (team.compUntil ?? null) : null,
      freeUntil: hasPaidSubscription ? null : freePeriodEndsAt(team, now),
      onFreeTrial: isOnFreeTrial(team, now),
      freeTrialEnded:
        team.trialEndsAt !== undefined && !hasActiveSubscription && !everSubscribed(team),
      // Checkout is refused while a subscription is active, so no offer then.
      checkoutTrialDays: hasPaidSubscription ? 0 : checkoutTrialDays(team, now),
      checkoutEndsFreePeriodEarly: !hasPaidSubscription && checkoutEndsFreePeriodEarly(team, now),
      canRequestRefund: membership.role === "owner" && withinRefundWindow(team, now) && !refunded,
      canDeleteTeam: membership.role === "owner" && !hasPaidSubscription,
      role: membership.role,
      canManageBilling: membership.role === "owner",
    };
  },
});

// Applies a Polar subscription to its team. Called by the Polar webhook and
// by the actions above after they change a subscription.
export const syncTeamSubscriptionFromPolar = internalMutation({
  args: syncArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    const normalizedTeamId = args.teamId ? ctx.db.normalizeId("teams", args.teamId) : null;
    let team = normalizedTeamId ? await ctx.db.get(normalizedTeamId) : null;

    if (!team) {
      team = await ctx.db
        .query("teams")
        .withIndex("by_polar_subscription_id", (q) =>
          q.eq("polarSubscriptionId", args.polarSubscriptionId),
        )
        .unique();
    }
    if (!team) {
      return null;
    }

    // An event for an older subscription (e.g. one that was replaced) must not
    // override the team's current active one.
    const isOtherSubscription =
      team.polarSubscriptionId !== undefined &&
      team.polarSubscriptionId !== args.polarSubscriptionId;
    if (
      isOtherSubscription &&
      hasActiveTeamSubscriptionStatus(team.billingStatus) &&
      !hasActiveTeamSubscriptionStatus(args.status)
    ) {
      return null;
    }

    if (
      !isOtherSubscription &&
      args.polarSubscriptionModifiedAt !== undefined &&
      team.polarSubscriptionModifiedAt !== undefined &&
      args.polarSubscriptionModifiedAt < team.polarSubscriptionModifiedAt
    ) {
      return null;
    }

    const mappedPlan = resolvePlanFromPolarProductId(args.polarProductId);
    // Starting to pay ends the no-card trial (also an extended one): from then
    // on Polar decides the plan. Only on that transition. An operator's comp
    // is never touched by Polar events; the operator ends it (setTeamCompPlan)
    // or it ends on its own date. That way no checkout, renewal or webhook
    // order can remove a grant made by hand.
    const endTrial =
      isFreeTrialComp(team) &&
      hasActiveTeamSubscriptionStatus(args.status) &&
      !hasActiveTeamSubscriptionStatus(team.billingStatus);

    await ctx.db.patch(team._id, {
      plan: mappedPlan ?? normalizeStoredTeamPlan(team.plan),
      polarCustomerId: args.polarCustomerId ?? team.polarCustomerId,
      polarSubscriptionId: args.polarSubscriptionId,
      polarSubscriptionModifiedAt:
        args.polarSubscriptionModifiedAt ??
        (isOtherSubscription ? undefined : team.polarSubscriptionModifiedAt),
      polarProductId: args.polarProductId ?? team.polarProductId,
      billingStatus: args.status,
      // First time a Polar subscription was active (a card trial or paid), for the
      // funnel and everSubscribed. Never set by the no-card trial.
      subscribedAt:
        team.subscribedAt ??
        (hasActiveTeamSubscriptionStatus(args.status) ? Date.now() : undefined),
      firstPaidAt: team.firstPaidAt ?? (args.status === "active" ? Date.now() : undefined),
      billingPeriodEnd: args.currentPeriodEnd,
      billingCancelAtPeriodEnd: args.cancelAtPeriodEnd ?? false,
      ...(endTrial ? { compPlan: undefined, compNote: undefined, compUntil: undefined } : {}),
    });

    return null;
  },
});

// Gives a team a plan without payment, or removes it (plan: null). Internal on
// purpose: only callable with the deployment's admin key, e.g.
//   scripts/deploy-prod.sh comp <team-slug> pro "testing"
// With `until` (ms) the plan ends on its own then (expireCompPlans, hourly):
//   scripts/deploy-prod.sh comp <team-slug> basic "trial" 2026-12-14T12:00:00Z
export const setTeamCompPlan = internalMutation({
  args: {
    teamSlug: v.string(),
    plan: v.union(v.literal("basic"), v.literal("pro"), v.literal("studio"), v.null()),
    note: v.optional(v.string()),
    until: v.optional(v.number()),
  },
  returns: v.object({
    teamId: v.id("teams"),
    name: v.string(),
    compPlan: v.union(v.string(), v.null()),
    compUntil: v.union(v.number(), v.null()),
  }),
  handler: async (ctx, args) => {
    const team = await ctx.db
      .query("teams")
      .withIndex("by_slug", (q) => q.eq("slug", args.teamSlug))
      .unique();
    if (!team) {
      throw new Error(`No team with slug "${args.teamSlug}"`);
    }
    if (args.plan && args.until !== undefined && args.until <= Date.now()) {
      throw new Error("`until` must be in the future.");
    }
    const compUntil = args.plan ? args.until : undefined;
    // A timed Basic comp for a team that had the no-card trial and never paid
    // extends that trial, so it stays a trial (billing page, emails). Any
    // other plan is an ordinary comp.
    const extendsTrial =
      args.plan === FREE_TRIAL_PLAN &&
      compUntil !== undefined &&
      team.trialEndsAt !== undefined &&
      !everSubscribed(team);
    await ctx.db.patch(team._id, {
      compPlan: args.plan ?? undefined,
      compNote: args.plan ? args.note : undefined,
      compUntil,
      ...(extendsTrial ? { trialEndsAt: compUntil } : {}),
    });
    return { teamId: team._id, name: team.name, compPlan: args.plan, compUntil: compUntil ?? null };
  },
});

// Ends comp plans whose compUntil has passed. Runs hourly (crons.ts).
export const expireCompPlans = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const now = Date.now();
    const expired = await ctx.db
      .query("teams")
      .withIndex("by_comp_until", (q) => q.gte("compUntil", 0).lte("compUntil", now))
      .take(100);
    for (const team of expired) {
      await ctx.db.patch(team._id, {
        compPlan: undefined,
        compNote: undefined,
        compUntil: undefined,
      });
      console.log(`Comp plan ended for team ${team.slug}`);
    }
    return expired.length;
  },
});

// Lists teams with their billing state, for operators (admin key only).
export const listTeamsBilling = internalQuery({
  args: {},
  returns: v.array(
    v.object({
      slug: v.string(),
      name: v.string(),
      plan: v.string(),
      billingStatus: v.union(v.string(), v.null()),
      compPlan: v.union(v.string(), v.null()),
      compUntil: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx) => {
    const teams = await ctx.db.query("teams").take(500);
    return teams.map((team) => ({
      slug: team.slug,
      name: team.name,
      plan: team.plan,
      billingStatus: team.billingStatus ?? null,
      compPlan: team.compPlan ?? null,
      compUntil: team.compUntil ? new Date(team.compUntil).toISOString() : null,
    }));
  },
});
