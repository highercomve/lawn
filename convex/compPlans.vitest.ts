/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const HOUR = 60 * 60 * 1000;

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
