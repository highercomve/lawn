/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import {
  checkoutEndsFreePeriodEarly,
  checkoutTrialDays,
  everSubscribed,
  recordTrialOrPlan,
  withinRefundWindow,
} from "./billingHelpers";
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
      onFreeTrial: true,
      freeUntil: team?.trialEndsAt,
      freeTrialEnded: false,
    });

    // A second team by the same owner gets no trial, not even a card one.
    const second = await user.mutation(api.teams.create, { name: "Acme Two" });
    const other = await t.run((ctx) => ctx.db.get(second.teamId));
    expect(other?.compPlan).toBeUndefined();
    expect(other?.trialEndsAt).toBeUndefined();
    expect(
      (await user.query(api.billing.getTeamBilling, { teamId: second.teamId })).checkoutTrialDays,
    ).toBe(0);
  });

  test("deleting the trial team doesn't give the owner another trial", async () => {
    const t = convexTest(schema, modules);
    const { user, teamId } = await createTeam(t, "olga", "Acme");
    await user.mutation(api.teams.deleteTeam, { teamId });
    const again = await user.mutation(api.teams.create, { name: "Acme Again" });
    const team = await t.run((ctx) => ctx.db.get(again.teamId));
    expect(team?.compPlan).toBeUndefined();
    expect(team?.trialEndsAt).toBeUndefined();
  });

  test("the trial stops at its end time, before the hourly cleanup runs", async () => {
    const t = convexTest(schema, modules);
    const { user, teamId } = await createTeam(t, "olga", "Acme");
    const past = Date.now() - 1;
    await t.run((ctx) => ctx.db.patch(teamId, { compUntil: past, trialEndsAt: past }));

    const before = await user.query(api.billing.getTeamBilling, { teamId });
    expect(before).toMatchObject({
      hasActiveSubscription: false,
      freeUntil: null,
      onFreeTrial: false,
      freeTrialEnded: true,
    });
    await expect(user.mutation(api.projects.create, { teamId, name: "Late" })).rejects.toThrow(
      "subscription is required",
    );

    expect(await t.mutation(internal.billing.expireCompPlans, {})).toBe(1);
    const after = await user.query(api.billing.getTeamBilling, { teamId });
    expect(after).toMatchObject({ hasActiveSubscription: false, freeTrialEnded: true });
  });

  test("checkout gives only the full days left of a free period, capped at the trial length", () => {
    const now = Date.now();
    const trial = { compPlan: "basic", compUntil: now + 2.5 * DAY, trialEndsAt: now + 2.5 * DAY };
    expect(checkoutTrialDays(trial, now)).toBe(2);
    // The last day: nothing left to carry, so Polar charges right away.
    expect(checkoutTrialDays(trial, now + 2 * DAY)).toBe(0);
    // Ended (fields cleared by the cron, or not yet): no trial.
    expect(checkoutTrialDays({ ...trial, compPlan: undefined }, now)).toBe(0);
    expect(checkoutTrialDays(trial, now + 3 * DAY)).toBe(0);
    // No free period (another team, a team from before the trial): none.
    expect(checkoutTrialDays({}, now)).toBe(0);
    // A long operator comp carries at most the trial length.
    const longComp = { compPlan: "pro", compUntil: now + 60 * DAY };
    expect(checkoutTrialDays(longComp, now)).toBe(7);
    // An operator's comp isn't ended by subscribing, so no early-end warning;
    // an extended trial longer than the cap is.
    expect(checkoutEndsFreePeriodEarly(longComp, now)).toBe(false);
    const extendedTrial = {
      compPlan: "basic",
      compUntil: now + 20 * DAY,
      trialEndsAt: now + 20 * DAY,
    };
    expect(checkoutEndsFreePeriodEarly(extendedTrial, now)).toBe(true);
    expect(checkoutEndsFreePeriodEarly(trial, now)).toBe(false);
    expect(checkoutEndsFreePeriodEarly({ compPlan: "basic", compUntil: now + 7 * DAY }, now)).toBe(
      false,
    );
  });

  test("the refund link follows a recorded payment, not a Polar trial or a refund", async () => {
    const t = convexTest(schema, modules);
    const { user, teamId } = await createTeam(t, "olga", "Acme");
    const sync = (status: string) =>
      t.mutation(internal.billing.syncTeamSubscriptionFromPolar, {
        teamId,
        polarSubscriptionId: "sub_7",
        status,
      });
    const canRefund = async () =>
      (await user.query(api.billing.getTeamBilling, { teamId })).canRequestRefund;

    // Subscribed during the trial, cancelled before the first charge: nothing paid.
    await sync("trialing");
    expect(await canRefund()).toBe(false);
    await sync("canceled");
    expect(await canRefund()).toBe(false);

    // Charged: Polar reports it active.
    await sync("active");
    expect(await canRefund()).toBe(true);
    expect(withinRefundWindow({ firstPaidAt: Date.now() }, Date.now())).toBe(true);
    expect(withinRefundWindow({ subscribedAt: 1, billingStatus: "canceled" }, Date.now())).toBe(
      false,
    );

    // Past the 14-day window after the first payment, no link.
    const paidAt = (await t.run((ctx) => ctx.db.get(teamId)))?.firstPaidAt;
    await t.run((ctx) => ctx.db.patch(teamId, { firstPaidAt: Date.now() - 15 * DAY }));
    expect(await canRefund()).toBe(false);
    await t.run((ctx) => ctx.db.patch(teamId, { firstPaidAt: paidAt }));
    expect(await canRefund()).toBe(true);

    // Once refunded, no link.
    await t.run((ctx) =>
      ctx.db.insert("refundRequests", {
        teamId,
        userClerkId: "olga",
        emailKey: "olga@example.com",
        status: "completed",
        createdAt: Date.now(),
      }),
    );
    expect(await canRefund()).toBe(false);
  });

  test("a checkout whose first payment failed doesn't count as having subscribed", () => {
    expect(everSubscribed({ polarSubscriptionId: "sub", billingStatus: "incomplete" })).toBe(false);
    expect(everSubscribed({ polarSubscriptionId: "sub", billingStatus: "canceled" })).toBe(true);
    expect(everSubscribed({ subscribedAt: 1 })).toBe(true);
  });

  test("an operator-made team gets no trial; its owner keeps the trial for their own team", async () => {
    const t = convexTest(schema, modules);
    const made = await t.mutation(internal.teams.createForUser, {
      userClerkId: "nina",
      userEmail: "nina@example.com",
      userName: "Nina",
      name: "Made For Nina",
    });
    expect((await t.run((ctx) => ctx.db.get(made.teamId)))?.trialEndsAt).toBeUndefined();
    const nina = t.withIdentity({ subject: "nina", email: "nina@example.com", name: "Nina" });
    const own = await nina.mutation(api.teams.create, { name: "Nina's Own" });
    expect((await t.run((ctx) => ctx.db.get(own.teamId)))?.compPlan).toBe("basic");
  });

  test("only a paid subscription blocks deleting the team", async () => {
    const t = convexTest(schema, modules);
    const { user, teamId } = await createTeam(t, "olga", "Acme");
    await t.mutation(internal.billing.syncTeamSubscriptionFromPolar, {
      teamId,
      polarSubscriptionId: "sub_6",
      status: "active",
    });
    const billing = await user.query(api.billing.getTeamBilling, { teamId });
    expect(billing).toMatchObject({ canDeleteTeam: false, checkoutTrialDays: 0 });
  });

  test("subscribing ends the trial; cancelling later isn't 'trial ended'", async () => {
    const t = convexTest(schema, modules);
    const { user, teamId } = await createTeam(t, "olga", "Acme");
    const team = await t.run((ctx) => ctx.db.get(teamId));

    await t.mutation(internal.billing.syncTeamSubscriptionFromPolar, {
      teamId,
      polarSubscriptionId: "sub_1",
      status: "trialing",
    });
    const after = await t.run((ctx) => ctx.db.get(teamId));
    expect(after?.compPlan).toBeUndefined();
    expect(after?.compUntil).toBeUndefined();
    expect(after?.billingStatus).toBe("trialing");
    expect(after?.trialEndsAt).toBe(team?.trialEndsAt);

    await t.run((ctx) => ctx.db.patch(teamId, { trialEndsAt: Date.now() - DAY }));
    await t.mutation(internal.billing.syncTeamSubscriptionFromPolar, {
      teamId,
      polarSubscriptionId: "sub_1",
      status: "canceled",
    });
    const billing = await user.query(api.billing.getTeamBilling, { teamId });
    expect(billing).toMatchObject({ hasActiveSubscription: false, freeTrialEnded: false });
  });

  test("subscribing never ends an operator's comp, timed or permanent", async () => {
    const t = convexTest(schema, modules);
    const permanentId = await seedTeam(t, "comped");
    const timedId = await seedTeam(t, "timed");
    await t.mutation(internal.billing.setTeamCompPlan, { teamSlug: "comped", plan: "pro" });
    await t.mutation(internal.billing.setTeamCompPlan, {
      teamSlug: "timed",
      plan: "basic",
      until: Date.now() + DAY,
    });
    for (const [teamId, sub] of [
      [permanentId, "sub_2"],
      [timedId, "sub_3"],
    ] as const) {
      await t.mutation(internal.billing.syncTeamSubscriptionFromPolar, {
        teamId,
        polarSubscriptionId: sub,
        status: "active",
      });
    }
    const [permanent, timed] = await t.run((ctx) =>
      Promise.all([ctx.db.get(permanentId), ctx.db.get(timedId)]),
    );
    expect(permanent?.compPlan).toBe("pro");
    expect(timed?.compPlan).toBe("basic");
  });

  test("with a comp and a paid plan both active, the team gets the higher one", async () => {
    vi.stubEnv("POLAR_PRODUCT_BASIC_MONTHLY", "prod_basic");
    vi.stubEnv("POLAR_PRODUCT_PRO_MONTHLY", "prod_pro");
    vi.stubEnv("POLAR_PRODUCT_STUDIO_MONTHLY", "prod_studio");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const t = convexTest(schema, modules);
    const setup = async (subject: string, paidProduct: string) => {
      const { user, teamId } = await createTeam(t, subject, `Team ${subject}`);
      const slug = (await t.run((ctx) => ctx.db.get(teamId)))?.slug ?? "";
      await t.mutation(internal.billing.setTeamCompPlan, {
        teamSlug: slug,
        plan: "pro",
        until: Date.now() + 30 * DAY,
      });
      await t.mutation(internal.billing.syncTeamSubscriptionFromPolar, {
        teamId,
        polarSubscriptionId: `sub_${subject}`,
        polarProductId: paidProduct,
        status: "active",
      });
      return user.query(api.billing.getTeamBilling, { teamId });
    };
    // Pays for Studio over a Pro comp: Studio, not "complimentary".
    expect(await setup("ana", "prod_studio")).toMatchObject({
      plan: "studio",
      subscribedPlan: "studio",
      isComplimentary: false,
      complimentaryUntil: null,
    });
    // Same plan on both sides: the paid one (upgrades are offered from it).
    expect(await setup("cora", "prod_pro")).toMatchObject({
      plan: "pro",
      subscribedPlan: "pro",
      isComplimentary: false,
    });
    // Pays for Basic under a Pro comp: the comp's Pro until it ends, then Basic;
    // upgrades start from Basic, and Billing shows when the comp ends.
    const under = await setup("ben", "prod_basic");
    expect(under).toMatchObject({ plan: "pro", subscribedPlan: "basic", isComplimentary: true });
    expect(under.complimentaryUntil).toBeGreaterThan(Date.now() + 29 * DAY);
  });

  test("a Basic comp after a cancelled subscription isn't the trial, even on the old trial date", async () => {
    const t = convexTest(schema, modules);
    const { user, teamId } = await createTeam(t, "olga", "Acme");
    const team = await t.run((ctx) => ctx.db.get(teamId));
    const sync = (status: string) =>
      t.mutation(internal.billing.syncTeamSubscriptionFromPolar, {
        teamId,
        polarSubscriptionId: "sub_8",
        status,
      });
    await sync("active");
    await sync("canceled");
    await t.mutation(internal.billing.setTeamCompPlan, {
      teamSlug: team?.slug ?? "",
      plan: "basic",
      until: team?.trialEndsAt,
    });
    expect((await user.query(api.billing.getTeamBilling, { teamId })).onFreeTrial).toBe(false);
    await sync("active");
    expect((await t.run((ctx) => ctx.db.get(teamId)))?.compPlan).toBe("basic");
  });

  test("a renewal keeps a timed comp an operator gave a team that already pays", async () => {
    const t = convexTest(schema, modules);
    const teamId = await seedTeam(t, "paying");
    const sync = () =>
      t.mutation(internal.billing.syncTeamSubscriptionFromPolar, {
        teamId,
        polarSubscriptionId: "sub_4",
        status: "active",
      });
    await sync();
    await t.mutation(internal.billing.setTeamCompPlan, {
      teamSlug: "paying",
      plan: "pro",
      until: Date.now() + 30 * DAY,
    });
    await sync();
    expect((await t.run((ctx) => ctx.db.get(teamId)))?.compPlan).toBe("pro");
  });

  test("the billing page gets the checkout's trial days and the delete rule", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-10T12:00:00Z"), toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const t = convexTest(schema, modules);
    const { user, teamId } = await createTeam(t, "olga", "Acme");
    expect(await user.query(api.billing.getTeamBilling, { teamId })).toMatchObject({
      canDeleteTeam: true,
      checkoutTrialDays: 7,
    });
    // Half a day later, 6 full days are left.
    vi.setSystemTime(Date.now() + DAY / 2);
    expect((await user.query(api.billing.getTeamBilling, { teamId })).checkoutTrialDays).toBe(6);
    await user.mutation(api.teams.deleteTeam, { teamId });
    const again = await user.mutation(api.teams.create, { name: "Acme Again" });
    expect(await user.query(api.billing.getTeamBilling, { teamId: again.teamId })).toMatchObject({
      checkoutTrialDays: 0,
      canDeleteTeam: true,
      freeTrialEnded: false,
    });
  });

  test("a timed Pro comp on a trial team is a comp, not a trial extension", async () => {
    const t = convexTest(schema, modules);
    const { user, teamId } = await createTeam(t, "olga", "Acme");
    const before = await t.run((ctx) => ctx.db.get(teamId));
    await t.mutation(internal.billing.setTeamCompPlan, {
      teamSlug: before?.slug ?? "",
      plan: "pro",
      until: Date.now() + 30 * DAY,
    });
    const after = await t.run((ctx) => ctx.db.get(teamId));
    expect(after?.trialEndsAt).toBe(before?.trialEndsAt);
    expect(await user.query(api.billing.getTeamBilling, { teamId })).toMatchObject({
      plan: "pro",
      onFreeTrial: false,
    });
  });

  test("history from before freeTrials is recorded, once", async () => {
    const t = convexTest(schema, modules);
    const teamId = await t.run((ctx) =>
      ctx.db.insert("teams", {
        name: "Old",
        slug: "old",
        ownerClerkId: "early",
        plan: "basic",
        trialEndsAt: Date.now() + DAY,
      }),
    );
    const record = () =>
      t.run(async (ctx) => {
        const team = await ctx.db.get(teamId);
        return team ? recordTrialOrPlan(ctx, team) : false;
      });
    expect(await record()).toBe(true);
    expect(await record()).toBe(false);
  });

  test("deleting a team that paid keeps the owner from a new trial", async () => {
    const t = convexTest(schema, modules);
    const user = t.withIdentity({ subject: "pat", email: "pat@example.com", name: "Pat" });
    // A team from before the no-card trial that subscribed, then cancelled.
    const teamId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("teams", {
        name: "Before",
        slug: "before",
        ownerClerkId: "pat",
        plan: "basic",
        polarSubscriptionId: "sub_old",
        billingStatus: "canceled",
        subscribedAt: Date.now() - 30 * DAY,
      });
      await ctx.db.insert("teamMembers", {
        teamId: id,
        userClerkId: "pat",
        userEmail: "pat@example.com",
        userName: "Pat",
        role: "owner",
      });
      return id;
    });
    await user.mutation(api.teams.deleteTeam, { teamId });
    const again = await user.mutation(api.teams.create, { name: "After" });
    const team = await t.run((ctx) => ctx.db.get(again.teamId));
    expect(team?.compPlan).toBeUndefined();
  });

  test("the checklist shows no end date for a paying team with a timed comp", async () => {
    const t = convexTest(schema, modules);
    const { user, teamId } = await createTeam(t, "olga", "Acme");
    await t.mutation(internal.billing.syncTeamSubscriptionFromPolar, {
      teamId,
      polarSubscriptionId: "sub_5",
      status: "active",
    });
    const slug = (await t.run((ctx) => ctx.db.get(teamId)))?.slug ?? "";
    await t.mutation(internal.billing.setTeamCompPlan, {
      teamSlug: slug,
      plan: "pro",
      until: Date.now() + 30 * DAY,
    });
    expect(await user.query(api.activation.checklist, { teamId })).toMatchObject({
      hasPlan: true,
      planEndsAt: null,
      planIsFree: false,
    });
    // Checkout is refused while it pays, so Billing offers no trial days.
    expect(await user.query(api.billing.getTeamBilling, { teamId })).toMatchObject({
      freeUntil: null,
      checkoutTrialDays: 0,
      canDeleteTeam: false,
    });
  });

  test("an operator extending the trial keeps it a trial", async () => {
    const t = convexTest(schema, modules);
    const { user, teamId } = await createTeam(t, "olga", "Acme");
    const slug = (await t.run((ctx) => ctx.db.get(teamId)))?.slug ?? "";
    const until = Date.now() + 10 * DAY;
    await t.mutation(internal.billing.setTeamCompPlan, {
      teamSlug: slug,
      plan: "basic",
      note: "More time",
      until,
    });
    const billing = await user.query(api.billing.getTeamBilling, { teamId });
    expect(billing).toMatchObject({ onFreeTrial: true, freeUntil: until });
  });
});
