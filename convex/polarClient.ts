// Polar (https://polar.sh) API access for billing. Polar is the merchant of
// record: it runs checkout, invoices, taxes and the customer portal.
//
// Environment:
//   POLAR_ACCESS_TOKEN           organization access token
//   POLAR_SERVER                 "sandbox" for the Polar sandbox (default production)
//   POLAR_WEBHOOK_SECRET         webhook signing secret (see http.ts)
//   POLAR_PRODUCT_BASIC_MONTHLY  product ID of the Basic plan
//   POLAR_PRODUCT_PRO_MONTHLY    product ID of the Pro plan
//   POLAR_PRODUCT_STUDIO_MONTHLY product ID of the Studio plan
import { createPolarCore } from "@polar-sh/sdk/2026-10";
import type { models } from "@polar-sh/sdk/2026-10";

export type PolarSubscription = models.Subscription;

let core: ReturnType<typeof createPolarCore> | null = null;

export function getPolarCore() {
  if (core) return core;
  const accessToken = process.env.POLAR_ACCESS_TOKEN;
  if (!accessToken) {
    throw new Error("POLAR_ACCESS_TOKEN is not configured");
  }
  core = createPolarCore({
    accessToken,
    environment: process.env.POLAR_SERVER === "sandbox" ? "sandbox" : "production",
  });
  return core;
}

function toUnixSeconds(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
}

// The fields a team document keeps about its Polar subscription.
export function subscriptionSyncData(subscription: PolarSubscription) {
  const metadataTeamId = subscription.metadata?.teamId;
  const modifiedAt = subscription.modified_at ? Date.parse(subscription.modified_at) : undefined;
  return {
    teamId:
      subscription.customer?.external_id ??
      (typeof metadataTeamId === "string" ? metadataTeamId : undefined),
    polarCustomerId: subscription.customer_id,
    polarSubscriptionId: subscription.id,
    polarSubscriptionModifiedAt: Number.isFinite(modifiedAt) ? modifiedAt : undefined,
    polarProductId: subscription.product_id,
    status: subscription.status,
    currentPeriodEnd: toUnixSeconds(subscription.trial_end ?? subscription.current_period_end),
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
  };
}
