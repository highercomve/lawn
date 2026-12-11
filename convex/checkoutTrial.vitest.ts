/// <reference types="vite/client" />

// What createSubscriptionCheckout sends to Polar about the trial: the days
// left of a no-card trial, or allow_trial: false when there are none.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { isCheckoutTermsChanged, type CheckoutTermsChanged } from "./checkoutTerms";
import schema from "./schema";

const checkoutRequests = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock("@polar-sh/sdk/2026-10/services/checkouts", () => ({
  createCheckouts: () => async (request: Record<string, unknown>) => {
    checkoutRequests.push(request);
    return { id: "checkout_1", url: "https://polar.example/checkout_1" };
  },
}));

vi.mock("./polarClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./polarClient")>()),
  getPolarCore: () => ({}),
}));

const modules = import.meta.glob("./**/*.ts");
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-10T12:00:00Z"), toFake: ["Date"] });
  checkoutRequests.length = 0;
  vi.stubEnv("POLAR_PRODUCT_BASIC_MONTHLY", "prod_basic");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function checkout(t: ReturnType<typeof convexTest>, subject: string, teamName: string) {
  const user = t.withIdentity({ subject, email: `${subject}@example.com`, name: subject });
  const { teamId } = await user.mutation(api.teams.create, { name: teamName });
  // An hour later: 6 full days of the trial are left.
  vi.setSystemTime(Date.now() + 60 * 60 * 1000);
  await user.action(api.billing.createSubscriptionCheckout, {
    teamId,
    plan: "basic",
    successUrl: "https://cutroom.example/ok",
    cancelUrl: "https://cutroom.example/cancel",
  });
  return { user, teamId };
}

test("checkout during the no-card trial carries only the full days left", async () => {
  const t = convexTest(schema, modules);
  const { teamId } = await checkout(t, "olga", "Acme");
  expect(checkoutRequests[0]).toMatchObject({ trial_interval: "day", trial_interval_count: 6 });
  expect(checkoutRequests[0]).not.toHaveProperty("allow_trial");
  const team = await t.run((ctx) => ctx.db.get(teamId));
  expect(team?.trialEndsAt).toBe(Date.parse("2026-12-10T12:00:00Z") + 7 * DAY);
});

test("checkout for an owner's second team asks Polar for no trial", async () => {
  const t = convexTest(schema, modules);
  await checkout(t, "olga", "Acme");
  await checkout(t, "olga", "Acme Two");
  expect(checkoutRequests[1]).toMatchObject({ allow_trial: false });
  expect(checkoutRequests[1]).not.toHaveProperty("trial_interval_count");
});

test("checkout on the trial's last day asks Polar for no trial", async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: "olga", email: "olga@example.com", name: "olga" });
  const { teamId } = await user.mutation(api.teams.create, { name: "Acme" });
  vi.setSystemTime(Date.now() + 6.5 * DAY);
  await user.action(api.billing.createSubscriptionCheckout, {
    teamId,
    plan: "basic",
    successUrl: "https://cutroom.example/ok",
    cancelUrl: "https://cutroom.example/cancel",
  });
  expect(checkoutRequests[0]).toMatchObject({ allow_trial: false });
});

test("checkout stops when the free days changed since Billing showed them", async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: "olga", email: "olga@example.com", name: "olga" });
  const { teamId } = await user.mutation(api.teams.create, { name: "Acme" });
  // Billing showed 1 day; by the click the last full day is gone.
  vi.setSystemTime(Date.now() + 6.5 * DAY);
  await expect(
    user.action(api.billing.createSubscriptionCheckout, {
      teamId,
      plan: "basic",
      successUrl: "https://cutroom.example/ok",
      cancelUrl: "https://cutroom.example/cancel",
      expectedTrialDays: 1,
    }),
  ).rejects.toThrow("billing now starts right away");
  expect(checkoutRequests).toHaveLength(0);
});

test("after a refusal, the count it returned lets the next click through", async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: "olga", email: "olga@example.com", name: "olga" });
  const { teamId } = await user.mutation(api.teams.create, { name: "Acme" });
  vi.setSystemTime(Date.now() + 6.5 * DAY);
  const args = {
    teamId,
    plan: "basic" as const,
    successUrl: "https://cutroom.example/ok",
    cancelUrl: "https://cutroom.example/cancel",
  };
  const refusal = await user
    .action(api.billing.createSubscriptionCheckout, { ...args, expectedTrialDays: 1 })
    .then(
      () => null,
      (error: { data?: unknown }) => error.data as CheckoutTermsChanged,
    );
  // The page reads it with the same shared check.
  expect(isCheckoutTermsChanged(refusal)).toBe(true);
  expect(refusal).toMatchObject({
    kind: "checkout_terms_changed",
    trialDays: 0,
    endsFreePeriodEarly: false,
  });
  await user.action(api.billing.createSubscriptionCheckout, {
    ...args,
    expectedTrialDays: refusal?.trialDays,
    expectedEndsFreePeriodEarly: refusal?.endsFreePeriodEarly,
  });
  expect(checkoutRequests).toHaveLength(1);
  expect(checkoutRequests[0]).toMatchObject({ allow_trial: false });
});

test("checkout stops when only the early-end warning changed, then the retry goes through", async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: "olga", email: "olga@example.com", name: "olga" });
  const { teamId } = await user.mutation(api.teams.create, { name: "Acme" });
  const slug = (await t.run((ctx) => ctx.db.get(teamId)))?.slug ?? "";
  // Billing showed 7 days with no early end; then the trial is extended to 20 days.
  await t.mutation(internal.billing.setTeamCompPlan, {
    teamSlug: slug,
    plan: "basic",
    until: Date.now() + 20 * DAY,
  });
  const args = {
    teamId,
    plan: "basic" as const,
    successUrl: "https://cutroom.example/ok",
    cancelUrl: "https://cutroom.example/cancel",
  };
  const refusal = await user
    .action(api.billing.createSubscriptionCheckout, {
      ...args,
      expectedTrialDays: 7,
      expectedEndsFreePeriodEarly: false,
    })
    .then(
      () => null,
      (error: { data?: unknown }) => error.data as CheckoutTermsChanged,
    );
  expect(isCheckoutTermsChanged(refusal)).toBe(true);
  expect(refusal?.message).toContain("the rest of your free period ends then");
  expect(checkoutRequests).toHaveLength(0);
  await user.action(api.billing.createSubscriptionCheckout, {
    ...args,
    expectedTrialDays: refusal?.trialDays,
    expectedEndsFreePeriodEarly: refusal?.endsFreePeriodEarly,
  });
  expect(checkoutRequests[0]).toMatchObject({ trial_interval: "day", trial_interval_count: 7 });
});

test("a comp granted while checkout is open survives the subscription", async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: "olga", email: "olga@example.com", name: "olga" });
  const { teamId } = await user.mutation(api.teams.create, { name: "Acme" });
  await user.action(api.billing.createSubscriptionCheckout, {
    teamId,
    plan: "basic",
    successUrl: "https://cutroom.example/ok",
    cancelUrl: "https://cutroom.example/cancel",
  });
  // While Polar's page is open, an operator grants 20 days of Pro.
  const slug = (await t.run((ctx) => ctx.db.get(teamId)))?.slug ?? "";
  await t.mutation(internal.billing.setTeamCompPlan, {
    teamSlug: slug,
    plan: "pro",
    until: Date.now() + 20 * DAY,
  });
  await t.mutation(internal.billing.syncTeamSubscriptionFromPolar, {
    teamId,
    polarSubscriptionId: "sub_checkout",
    status: "trialing",
  });
  const team = await t.run((ctx) => ctx.db.get(teamId));
  expect(team?.compPlan).toBe("pro");
});

test("a trial extended while checkout is open still ends when they pay", async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: "olga", email: "olga@example.com", name: "olga" });
  const { teamId } = await user.mutation(api.teams.create, { name: "Acme" });
  await user.action(api.billing.createSubscriptionCheckout, {
    teamId,
    plan: "basic",
    successUrl: "https://cutroom.example/ok",
    cancelUrl: "https://cutroom.example/cancel",
  });
  const slug = (await t.run((ctx) => ctx.db.get(teamId)))?.slug ?? "";
  await t.mutation(internal.billing.setTeamCompPlan, {
    teamSlug: slug,
    plan: "basic",
    until: Date.now() + 20 * DAY,
  });
  await t.mutation(internal.billing.syncTeamSubscriptionFromPolar, {
    teamId,
    polarSubscriptionId: "sub_paid",
    status: "active",
  });
  // The paid plan applies; the extended Basic trial doesn't hold it back.
  expect((await t.run((ctx) => ctx.db.get(teamId)))?.compPlan).toBeUndefined();
});

test("a Pro comp with the trial's end date isn't mistaken for the trial", async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: "olga", email: "olga@example.com", name: "olga" });
  const { teamId } = await user.mutation(api.teams.create, { name: "Acme" });
  const team = await t.run((ctx) => ctx.db.get(teamId));
  await t.mutation(internal.billing.setTeamCompPlan, {
    teamSlug: team?.slug ?? "",
    plan: "pro",
    until: team?.trialEndsAt,
  });
  await t.mutation(internal.billing.syncTeamSubscriptionFromPolar, {
    teamId,
    polarSubscriptionId: "sub_paid",
    status: "active",
  });
  expect((await t.run((ctx) => ctx.db.get(teamId)))?.compPlan).toBe("pro");
});

test("the trial a checkout replaced ends when the subscription starts", async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity({ subject: "olga", email: "olga@example.com", name: "olga" });
  const { teamId } = await user.mutation(api.teams.create, { name: "Acme" });
  await user.action(api.billing.createSubscriptionCheckout, {
    teamId,
    plan: "basic",
    successUrl: "https://cutroom.example/ok",
    cancelUrl: "https://cutroom.example/cancel",
  });
  await t.mutation(internal.billing.syncTeamSubscriptionFromPolar, {
    teamId,
    polarSubscriptionId: "sub_checkout",
    status: "trialing",
  });
  expect((await t.run((ctx) => ctx.db.get(teamId)))?.compPlan).toBeUndefined();
});
