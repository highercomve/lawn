import assert from "node:assert/strict";
import test from "node:test";

import {
  GB_PER_TB,
  clampMembers,
  compareCosts,
  cutroomQuote,
  formatStorage,
  formatUsd,
  frameioQuote,
} from "./frameioCost";

const TB = GB_PER_TB;

test("solo editor with 2 TB: Frame.io Pro is cheaper", () => {
  const result = compareCosts({ members: 1, storageGb: 2 * TB, billing: "monthly" });

  assert.equal(result.frameio.kind, "plan");
  assert.equal(result.cutroom.kind, "plan");
  if (result.frameio.kind !== "plan" || result.cutroom.kind !== "plan") return;
  assert.equal(result.frameio.plan, "pro");
  assert.equal(result.frameio.monthlyUsd, 15);
  assert.equal(result.frameio.yearlyUsd, 180);
  assert.equal(result.frameio.storageIncludedGb, 2 * TB);
  assert.equal(result.cutroom.plan, "pro");
  assert.equal(result.cutroom.monthlyUsd, 25);
  assert.equal(result.cutroom.yearlyUsd, 300);
  assert.equal(result.verdict, "frameio-cheaper");
  assert.equal(result.differenceMonthlyUsd, 10);
  assert.equal(result.differenceYearlyUsd, 120);
});

test("5 members with 1 TB: Frame.io Pro at $75, cutroom Pro at $25", () => {
  const result = compareCosts({ members: 5, storageGb: TB, billing: "monthly" });

  assert.equal(result.frameio.kind, "plan");
  if (result.frameio.kind !== "plan" || result.cutroom.kind !== "plan") return;
  assert.equal(result.frameio.plan, "pro");
  assert.equal(result.frameio.monthlyUsd, 75);
  assert.equal(result.frameio.storageIncludedGb, 10 * TB);
  assert.equal(result.cutroom.plan, "pro");
  assert.equal(result.verdict, "cutroom-cheaper");
  assert.equal(result.differenceMonthlyUsd, -50);
  assert.equal(result.differenceYearlyUsd, -600);
});

test("6 members move Frame.io to Team", () => {
  const quote = frameioQuote({ members: 6, storageGb: TB, billing: "monthly" });

  assert.equal(quote.kind, "plan");
  if (quote.kind !== "plan") return;
  assert.equal(quote.plan, "team");
  assert.equal(quote.monthlyUsd, 150);
  assert.equal(quote.yearlyUsd, 1800);
  // 3 TB included plus 2 TB for each of the 5 additional members.
  assert.equal(quote.storageIncludedGb, 13 * TB);
});

test("15 members is still Team, 16 members needs Enterprise", () => {
  const team = frameioQuote({ members: 15, storageGb: TB, billing: "monthly" });
  assert.equal(team.kind, "plan");
  if (team.kind === "plan") {
    assert.equal(team.plan, "team");
    assert.equal(team.monthlyUsd, 375);
  }

  const enterprise = frameioQuote({ members: 16, storageGb: TB, billing: "monthly" });
  assert.deepEqual(enterprise, { kind: "enterprise", reason: "members", withMoreSeats: null });

  const result = compareCosts({ members: 16, storageGb: TB, billing: "monthly" });
  assert.equal(result.verdict, "frameio-quote");
  assert.equal(result.differenceYearlyUsd, null);
});

test("annual billing takes about 13% off Frame.io only", () => {
  const monthly = frameioQuote({ members: 5, storageGb: TB, billing: "monthly" });
  const annual = frameioQuote({ members: 5, storageGb: TB, billing: "annual" });

  assert.equal(monthly.kind, "plan");
  assert.equal(annual.kind, "plan");
  if (monthly.kind !== "plan" || annual.kind !== "plan") return;
  assert.equal(monthly.yearlyUsd, 900);
  assert.equal(annual.yearlyUsd, 783);
  assert.equal(annual.monthlyUsd, 65.25);

  const result = compareCosts({ members: 5, storageGb: TB, billing: "annual" });
  assert.equal(result.cutroom.kind === "plan" && result.cutroom.yearlyUsd, 300);
  assert.equal(result.differenceYearlyUsd, -483);
});

test("Free fits only 2 members and 2 GB", () => {
  const fits = frameioQuote({ members: 2, storageGb: 2, billing: "monthly" });
  assert.equal(fits.kind === "plan" && fits.plan, "free");
  assert.equal(fits.kind === "plan" && fits.monthlyUsd, 0);

  const tooBig = frameioQuote({ members: 2, storageGb: 100, billing: "monthly" });
  assert.equal(tooBig.kind === "plan" && tooBig.plan, "pro");

  const tooMany = frameioQuote({ members: 3, storageGb: 2, billing: "monthly" });
  assert.equal(tooMany.kind === "plan" && tooMany.plan, "pro");
});

test("storage the member count cannot reach points to extra seats", () => {
  // One member gets 2 TB on Pro and 3 TB on Team, so 5 TB needs more seats.
  const quote = frameioQuote({ members: 1, storageGb: 5 * TB, billing: "monthly" });

  assert.equal(quote.kind, "enterprise");
  if (quote.kind !== "enterprise") return;
  assert.equal(quote.reason, "storage");
  // Pro with 3 members: 6 TB for $45, cheaper than Team with 2 members at $50.
  assert.equal(quote.withMoreSeats?.plan, "pro");
  assert.equal(quote.withMoreSeats?.members, 3);
  assert.equal(quote.withMoreSeats?.monthlyUsd, 45);
});

test("cutroom picks the smallest plan that fits and flags over 10 TB", () => {
  const cases: Array<[number, string]> = [
    [100, "basic"],
    [500, "basic"],
    [TB, "pro"],
    [2 * TB, "pro"],
    [5 * TB, "studio"],
    [10 * TB, "studio"],
  ];
  for (const [gb, plan] of cases) {
    const quote = cutroomQuote(gb);
    assert.equal(quote.kind === "plan" && quote.plan, plan, `${gb} GB`);
  }
  assert.deepEqual(cutroomQuote(10 * TB + 1), { kind: "contact" });
});

test("over 10 TB: Frame.io Team can fit, cutroom says talk to us", () => {
  const result = compareCosts({ members: 5, storageGb: 10 * TB + 1, billing: "monthly" });

  assert.equal(result.verdict, "cutroom-contact");
  assert.equal(result.frameio.kind === "plan" && result.frameio.plan, "team");
});

test("helpers", () => {
  assert.equal(clampMembers(0), 1);
  assert.equal(clampMembers(99), 30);
  assert.equal(clampMembers(Number.NaN), 5);
  assert.equal(formatUsd(65.25), "$65.25");
  assert.equal(formatUsd(1800), "$1,800");
  assert.equal(formatStorage(500), "500 GB");
  assert.equal(formatStorage(13 * TB), "13 TB");
});
