import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_INPUTS,
  PROJECT_TYPES,
  buildClause,
  buildKickoffEmail,
  buildSummaryLine,
  clampAmount,
  clampRounds,
  clampWindowDays,
  formatMoney,
  isOutsideTypicalRange,
  roundsPhrase,
  type RevisionInputs,
} from "./revisionRounds";

function inputs(overrides: Partial<RevisionInputs> = {}): RevisionInputs {
  return { ...DEFAULT_INPUTS, ...overrides };
}

test("clause states rounds, window, price and brief handling", () => {
  const clause = buildClause(inputs({ rounds: 3, windowDays: 4, amount: 200, currency: "EUR" }));

  assert.match(clause, /includes three rounds of revisions to the corporate video/);
  assert.match(clause, /within 4 business days/);
  assert.match(clause, /beyond the three rounds included is billed at €200 per additional round/);
  assert.match(clause, /is not a revision\. It is quoted and billed separately/);
  assert.match(clause, /one consolidated list of notes/);
});

test("clause uses singular wording for one round and one day", () => {
  const clause = buildClause(inputs({ rounds: 1, windowDays: 1 }));

  assert.match(clause, /includes one round of revisions/);
  assert.match(clause, /within 1 business day of/);
  assert.doesNotMatch(clause, /1 business days/);
});

test("clause changes when notes do not need to be consolidated", () => {
  const clause = buildClause(inputs({ consolidated: false }));

  assert.match(clause, /Every separate set of notes counts as one round/);
  assert.doesNotMatch(clause, /one consolidated list/);
});

test("clause treats a brief change as a revision when it is not billed separately", () => {
  const clause = buildClause(inputs({ briefChangeBilled: false }));

  assert.match(clause, /handled as revisions and count towards the included rounds/);
  assert.doesNotMatch(clause, /billed separately/);
});

test("hourly pricing names the rate per hour", () => {
  const clause = buildClause(inputs({ pricingMode: "hourly", amount: 45, currency: "GBP" }));

  assert.match(clause, /£45 per hour, for the time actually spent/);
  assert.doesNotMatch(clause, /per additional round/);
});

test("a missing price falls back to a written agreement", () => {
  const clause = buildClause(inputs({ amount: 0 }));
  const summary = buildSummaryLine(inputs({ amount: 0 }));

  assert.match(clause, /a price agreed in writing before the work starts/);
  assert.match(summary, /Extra rounds billed at a rate agreed in writing/);
  assert.doesNotMatch(clause, /\$0/);
});

test("clause names the deliverable for each project type", () => {
  for (const type of PROJECT_TYPES) {
    const clause = buildClause(inputs({ projectType: type.id }));
    assert.ok(clause.includes(`to the ${type.deliverable}.`), type.id);
  }
});

test("out of range values are clamped", () => {
  const clause = buildClause(inputs({ rounds: 99, windowDays: 0, amount: -5 }));

  assert.match(clause, /includes five rounds/);
  assert.match(clause, /within 1 business day/);
  assert.equal(clampRounds(0), 1);
  assert.equal(clampRounds(2.6), 3);
  assert.equal(clampRounds(Number.NaN), 2);
  assert.equal(clampWindowDays(100), 30);
  assert.equal(clampAmount(-1), 0);
  assert.equal(clampAmount(Number.NaN), 0);
  assert.equal(clampAmount(12.345), 12.35);
});

test("kickoff email keeps placeholders and mirrors the settings", () => {
  const { subject, body } = buildKickoffEmail(inputs({ rounds: 2, windowDays: 5, amount: 150 }));

  assert.equal(subject, "How revisions work on [project name]");
  assert.match(body, /^Hi \[client name\],/);
  assert.match(body, /\[your name\]$/);
  assert.match(body, /includes two rounds of revisions/);
  assert.match(body, /within 5 business days/);
  assert.match(body, /Extra rounds are \$150 each/);
  assert.match(body, /quote that separately/);
});

test("kickoff email handles hourly pricing and brief changes counted as revisions", () => {
  const { body } = buildKickoffEmail(
    inputs({ pricingMode: "hourly", amount: 60, briefChangeBilled: false }),
  );

  assert.match(body, /\$60 per hour for the time spent/);
  assert.match(body, /count towards your rounds/);
});

test("summary line is one line", () => {
  const summary = buildSummaryLine(inputs());

  assert.equal(summary.includes("\n"), false);
  assert.match(summary, /^Includes two rounds of revisions/);
  assert.match(summary, /within 5 business days/);
  assert.match(summary, /Extra rounds billed at \$150 each\./);
});

test("no generated text contains an em dash", () => {
  for (const consolidated of [true, false]) {
    for (const briefChangeBilled of [true, false]) {
      for (const pricingMode of ["per-round", "hourly"] as const) {
        const value = inputs({ consolidated, briefChangeBilled, pricingMode });
        const email = buildKickoffEmail(value);
        const all = [buildClause(value), email.subject, email.body, buildSummaryLine(value)];
        for (const text of all) assert.equal(text.includes("—"), false);
      }
    }
  }
});

test("helpers", () => {
  assert.equal(formatMoney(150, "USD"), "$150");
  assert.equal(formatMoney(99.5, "EUR"), "€99.50");
  assert.equal(formatMoney(1200, "GBP"), "£1,200");
  assert.equal(roundsPhrase(1), "one round");
  assert.equal(roundsPhrase(4), "four rounds");
  assert.equal(isOutsideTypicalRange(inputs({ projectType: "corporate", rounds: 2 })), null);
  assert.equal(isOutsideTypicalRange(inputs({ projectType: "corporate", rounds: 1 })), "below");
  assert.equal(isOutsideTypicalRange(inputs({ projectType: "social", rounds: 4 })), "above");
});
