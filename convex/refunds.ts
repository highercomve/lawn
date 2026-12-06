import { listOrders } from "@polar-sh/sdk/2026-10/services/orders";
import { createRefunds } from "@polar-sh/sdk/2026-10/services/refunds";
import { revokeSubscriptions } from "@polar-sh/sdk/2026-10/services/subscriptions";
import { ConvexError, v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, query, type MutationCtx } from "./_generated/server";
import { internalMutation } from "./functions";
import { getIdentity, requireTeamAccess } from "./auth";
import { getPolarCore, subscriptionSyncData } from "./polarClient";
import { REFUND_WINDOW_DAYS, decideRefund, normalizeEmailKey } from "./refundPolicy";

const refundResult = v.object({
  status: v.literal("refunded"),
  amount: v.number(),
  currency: v.string(),
});

// Any pending or completed refund for this user, team or email blocks another.
async function priorRefundBlock(
  ctx: MutationCtx,
  args: { teamId: Id<"teams">; userClerkId: string; emailKey: string },
): Promise<string | null> {
  const active = (status: string) => status === "pending" || status === "completed";
  const byUser = await ctx.db
    .query("refundRequests")
    .withIndex("by_user_clerk_id", (q) => q.eq("userClerkId", args.userClerkId))
    .take(20);
  if (byUser.some((row) => active(row.status))) {
    return "You have already used your refund. The guarantee applies once per person.";
  }
  const byTeam = await ctx.db
    .query("refundRequests")
    .withIndex("by_team_id", (q) => q.eq("teamId", args.teamId))
    .take(20);
  if (byTeam.some((row) => active(row.status))) {
    return "This team has already been refunded.";
  }
  const byEmail = await ctx.db
    .query("refundRequests")
    .withIndex("by_email_key", (q) => q.eq("emailKey", args.emailKey))
    .take(20);
  if (byEmail.some((row) => active(row.status))) {
    return "A refund was already given to this email address.";
  }
  return null;
}

// Reserves the refund in one transaction before Polar is called, so double
// clicks or parallel tabs can't produce two refunds.
export const reserveRefund = internalMutation({
  args: {
    teamId: v.id("teams"),
    userClerkId: v.string(),
    emailKey: v.string(),
    reason: v.optional(v.string()),
  },
  returns: v.id("refundRequests"),
  handler: async (ctx, args) => {
    const blocked = await priorRefundBlock(ctx, args);
    if (blocked) throw new ConvexError(blocked);
    return await ctx.db.insert("refundRequests", {
      teamId: args.teamId,
      userClerkId: args.userClerkId,
      emailKey: args.emailKey,
      status: "pending",
      reason: args.reason,
      createdAt: Date.now(),
    });
  },
});

export const finishRefund = internalMutation({
  args: {
    requestId: v.id("refundRequests"),
    status: v.union(v.literal("completed"), v.literal("failed")),
    polarOrderId: v.optional(v.string()),
    amount: v.optional(v.number()),
    currency: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { requestId, ...patch } = args;
    await ctx.db.patch(requestId, patch);
    return null;
  },
});

// Whether to offer the refund button. The action re-checks everything.
export const getRefundStatus = query({
  args: { teamId: v.id("teams") },
  returns: v.object({
    windowDays: v.number(),
    alreadyRefunded: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireTeamAccess(ctx, args.teamId);
    const rows = await ctx.db
      .query("refundRequests")
      .withIndex("by_team_id", (q) => q.eq("teamId", args.teamId))
      .take(20);
    return {
      windowDays: REFUND_WINDOW_DAYS,
      alreadyRefunded: rows.some((row) => row.status === "completed"),
    };
  },
});

export const requestRefund = action({
  args: {
    teamId: v.id("teams"),
    reason: v.optional(v.string()),
  },
  returns: refundResult,
  handler: async (ctx, args) => {
    const identity = await getIdentity(ctx);
    const team = await ctx.runQuery(api.teams.get, { teamId: args.teamId });
    if (!team) throw new ConvexError("Team not found");
    if (team.role !== "owner") throw new ConvexError("Only the team owner can request a refund.");
    if (team.compPlan) throw new ConvexError("Complimentary plans have nothing to refund.");
    if (!team.polarSubscriptionId) throw new ConvexError("This team has no paid subscription.");

    const email = typeof identity.email === "string" ? identity.email : "";
    if (!email) throw new ConvexError("Your account needs an email address to request a refund.");

    const polar = getPolarCore();
    const orders = await listOrders(polar)({ external_customer_id: team._id, limit: 100 });
    const decision = decideRefund(
      orders.items.map((order) => ({
        id: order.id,
        createdAt: order.created_at,
        status: order.status,
        billingReason: order.billing_reason,
        refundableAmount: order.refundable_amount,
      })),
      Date.now(),
    );
    if (decision.kind === "rejected") throw new ConvexError(decision.reason);

    const reason = args.reason?.trim().slice(0, 500) || undefined;
    const requestId = await ctx.runMutation(internal.refunds.reserveRefund, {
      teamId: team._id,
      userClerkId: identity.subject,
      emailKey: normalizeEmailKey(email),
      reason,
    });

    const order = orders.items.find((item) => item.id === decision.order.id)!;
    try {
      await createRefunds(polar)({
        order_id: order.id,
        amount: decision.order.refundableAmount,
        reason: "satisfaction_guarantee",
        comment: reason,
        revoke_benefits: true,
        metadata: { teamId: team._id, refundRequestId: requestId },
      });
    } catch (error) {
      await ctx.runMutation(internal.refunds.finishRefund, {
        requestId,
        status: "failed",
        polarOrderId: order.id,
        error: error instanceof Error ? error.message.slice(0, 500) : "Refund failed",
      });
      throw new ConvexError("The refund couldn't be processed. Please contact support.");
    }

    await ctx.runMutation(internal.refunds.finishRefund, {
      requestId,
      status: "completed",
      polarOrderId: order.id,
      amount: decision.order.refundableAmount,
      currency: order.currency,
    });

    // The money is back; end the subscription now instead of at period end.
    try {
      const revoked = await revokeSubscriptions(polar)(team.polarSubscriptionId);
      await ctx.runMutation(internal.billing.syncTeamSubscriptionFromPolar, {
        ...subscriptionSyncData(revoked),
        teamId: team._id,
      });
    } catch (error) {
      // The refund is done; the webhook or the next reconcile will catch up.
      console.error("Subscription revoke after refund failed", error);
    }

    return {
      status: "refunded" as const,
      amount: decision.order.refundableAmount,
      currency: order.currency,
    };
  },
});
