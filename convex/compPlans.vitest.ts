/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

async function seedTeam(t: ReturnType<typeof convexTest>, slug: string) {
  return await t.run((ctx) =>
    ctx.db.insert("teams", { name: slug, slug, ownerClerkId: "owner", plan: "basic" }),
  );
}

test("a comp plan with an end date ends once that date passes", async () => {
  const t = convexTest(schema, modules);
  const trialId = await seedTeam(t, "trial");
  const keepId = await seedTeam(t, "keep");
  const plainId = await seedTeam(t, "plain");

  const result = await t.mutation(internal.billing.setTeamCompPlan, {
    teamSlug: "trial",
    plan: "basic",
    note: "7-day trial",
    until: Date.now() + HOUR,
  });
  expect(result.compUntil).toBeGreaterThan(Date.now());
  await t.mutation(internal.billing.setTeamCompPlan, { teamSlug: "keep", plan: "pro" });

  // Not yet due: nothing changes.
  expect(await t.mutation(internal.billing.expireCompPlans, {})).toBe(0);

  // Move the end date into the past, as if the hour went by.
  await t.run((ctx) => ctx.db.patch(trialId, { compUntil: Date.now() - 1 }));
  expect(await t.mutation(internal.billing.expireCompPlans, {})).toBe(1);

  const [trial, keep, plain] = await t.run((ctx) =>
    Promise.all([ctx.db.get(trialId), ctx.db.get(keepId), ctx.db.get(plainId)]),
  );
  expect(trial?.compPlan).toBeUndefined();
  expect(trial?.compNote).toBeUndefined();
  expect(trial?.compUntil).toBeUndefined();
  // A comp plan without an end date, and a team without one, are left alone.
  expect(keep?.compPlan).toBe("pro");
  expect(plain?.compPlan).toBeUndefined();
});

test("removing a comp plan clears its end date, and past dates are refused", async () => {
  const t = convexTest(schema, modules);
  const teamId = await seedTeam(t, "acme");

  await expect(
    t.mutation(internal.billing.setTeamCompPlan, {
      teamSlug: "acme",
      plan: "basic",
      until: Date.now() - HOUR,
    }),
  ).rejects.toThrow("must be in the future");

  await t.mutation(internal.billing.setTeamCompPlan, {
    teamSlug: "acme",
    plan: "basic",
    until: Date.now() + HOUR,
  });
  await t.mutation(internal.billing.setTeamCompPlan, { teamSlug: "acme", plan: null });
  const team = await t.run((ctx) => ctx.db.get(teamId));
  expect(team?.compPlan).toBeUndefined();
  expect(team?.compUntil).toBeUndefined();
});

describe("no-card free trial", () => {
  async function createTeam(t: ReturnType<typeof convexTest>, subject: string, name: string) {
    const user = t.withIdentity({ subject, email: `${subject}@example.com`, name: subject });
    const { teamId } = await user.mutation(api.teams.create, { name });
    return { user, teamId };
  }

  test("a new team starts on Basic for 7 days, once per owner", async () => {
    const t = convexTest(schema, modules);
    const { user, teamId } = await createTeam(t, "olga", "Acme");
    const team = await t.run((ctx) => ctx.db.get(teamId));
    expect(team?.compPlan).toBe("basic");
    expect(team?.trialEndsAt).toBe(team?.compUntil);
    const days = ((team?.trialEndsAt ?? 0) - Date.now()) / DAY;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThanOrEqual(7);

    const billing = await user.query(api.billing.getTeamBilling, { teamId });
    expect(billing).toMatchObject({
      plan: "basic",
      hasActiveSubscription: true,
      hadFreeTrial: true,
    });
    expect(billing.freeTrialEndsAt).toBe(team?.trialEndsAt);

    // A second team by the same owner doesn't get another trial.
    const second = await user.mutation(api.teams.create, { name: "Acme Two" });
    const other = await t.run((ctx) => ctx.db.get(second.teamId));
    expect(other?.compPlan).toBeUndefined();
    expect(other?.trialEndsAt).toBeUndefined();
  });

  test("the trial ends on its own and the team remembers it had one", async () => {
    const t = convexTest(schema, modules);
    const { user, teamId } = await createTeam(t, "olga", "Acme");
    await t.run((ctx) => ctx.db.patch(teamId, { compUntil: Date.now() - 1 }));
    expect(await t.mutation(internal.billing.expireCompPlans, {})).toBe(1);
    const billing = await user.query(api.billing.getTeamBilling, { teamId });
    expect(billing).toMatchObject({
      hasActiveSubscription: false,
      freeTrialEndsAt: null,
      hadFreeTrial: true,
    });
  });

  test("subscribing ends the trial, and checkout only gives the days left", async () => {
    const t = convexTest(schema, modules);
    const { teamId } = await createTeam(t, "olga", "Acme");
    const team = await t.run((ctx) => ctx.db.get(teamId));
    if (!team) throw new Error("no team");
    const { checkoutTrialDays } = await import("./billing");
    expect(checkoutTrialDays(team, Date.now() + 2.5 * DAY)).toBe(5);
    expect(
      checkoutTrialDays({ ...team, compPlan: undefined, compUntil: undefined }, Date.now()),
    ).toBe(0);
    expect(checkoutTrialDays({}, Date.now())).toBe(7);

    await t.mutation(internal.billing.syncTeamSubscriptionFromPolar, {
      teamId,
      polarSubscriptionId: "sub_1",
      status: "trialing",
    });
    const after = await t.run((ctx) => ctx.db.get(teamId));
    expect(after?.compPlan).toBeUndefined();
    expect(after?.compUntil).toBeUndefined();
    expect(after?.billingStatus).toBe("trialing");
    expect(after?.trialEndsAt).toBe(team.trialEndsAt);
  });

  test("an operator's comp plan isn't treated as the trial", async () => {
    const t = convexTest(schema, modules);
    const teamId = await seedTeam(t, "comped");
    await t.mutation(internal.billing.setTeamCompPlan, { teamSlug: "comped", plan: "pro" });
    await t.mutation(internal.billing.syncTeamSubscriptionFromPolar, {
      teamId,
      polarSubscriptionId: "sub_2",
      status: "active",
    });
    expect((await t.run((ctx) => ctx.db.get(teamId)))?.compPlan).toBe("pro");
  });
});
