/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { internal } from "./_generated/api";
import { decideRefund, normalizeEmailKey, type RefundableOrder } from "./refundPolicy";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-02T12:00:00Z");

function order(overrides: Partial<RefundableOrder> = {}): RefundableOrder {
  return {
    id: "order_1",
    createdAt: new Date(NOW - 3 * DAY).toISOString(),
    status: "paid",
    totalAmount: 900,
    refundableAmount: 900,
    ...overrides,
  };
}

describe("normalizeEmailKey", () => {
  test("treats case, +tags and Gmail dots as the same mailbox", () => {
    expect(normalizeEmailKey(" Jane.Doe+cutroom@Gmail.com ")).toBe("janedoe@gmail.com");
    expect(normalizeEmailKey("jane.doe@googlemail.com")).toBe("janedoe@gmail.com");
  });

  test("keeps dots for other providers", () => {
    expect(normalizeEmailKey("jane.doe+x@example.com")).toBe("jane.doe@example.com");
  });
});

describe("decideRefund", () => {
  test("refunds the first payment inside 14 days", () => {
    const decision = decideRefund([order()], NOW);
    expect(decision).toEqual({ kind: "eligible", order: order() });
  });

  test("rejects after 14 days", () => {
    const decision = decideRefund(
      [order({ createdAt: new Date(NOW - 15 * DAY).toISOString() })],
      NOW,
    );
    expect(decision.kind).toBe("rejected");
  });

  test("rejects renewals: a team with more than one charged payment", () => {
    const renewal = order({ id: "order_2" });
    const first = order({ createdAt: new Date(NOW - 40 * DAY).toISOString() });
    expect(decideRefund([first, renewal], NOW).kind).toBe("rejected");
  });

  test("after a trial, the first charged order is the first payment", () => {
    // A $0 order at checkout, then the first charge when the Polar trial ends.
    const atCheckout = order({
      id: "order_0",
      createdAt: new Date(NOW - 10 * DAY).toISOString(),
      totalAmount: 0,
      refundableAmount: 0,
    });
    const firstCharge = order({ id: "order_1" });
    expect(decideRefund([atCheckout, firstCharge], NOW)).toEqual({
      kind: "eligible",
      order: firstCharge,
    });
    expect(decideRefund([firstCharge], NOW).kind).toBe("eligible");
  });

  test("rejects when nothing was paid or it was already refunded", () => {
    expect(decideRefund([], NOW)).toMatchObject({ reason: expect.stringMatching(/no payment/i) });
    expect(decideRefund([order({ status: "refunded" })], NOW)).toMatchObject({
      reason: expect.stringMatching(/already been refunded/i),
    });
    expect(decideRefund([order({ refundableAmount: 0 })], NOW).kind).toBe("rejected");
  });
});

describe("reserveRefund", () => {
  async function setup() {
    const t = convexTest(schema, modules);
    const [teamA, teamB] = await t.run(async (ctx) => {
      const make = (slug: string) =>
        ctx.db.insert("teams", { name: slug, slug, ownerClerkId: "owner", plan: "basic" });
      return [await make("a"), await make("b")];
    });
    return { t, teamA, teamB };
  }

  test("allows one refund, then blocks the same user on another team", async () => {
    const { t, teamA, teamB } = await setup();
    await t.mutation(internal.refunds.reserveRefund, {
      teamId: teamA,
      userClerkId: "owner",
      emailKey: "owner@example.com",
    });
    await expect(
      t.mutation(internal.refunds.reserveRefund, {
        teamId: teamB,
        userClerkId: "owner",
        emailKey: "owner@example.com",
      }),
    ).rejects.toThrow(/once per person/);
  });

  test("blocks a new account using the same email", async () => {
    const { t, teamA, teamB } = await setup();
    await t.mutation(internal.refunds.reserveRefund, {
      teamId: teamA,
      userClerkId: "user_1",
      emailKey: normalizeEmailKey("jane.doe@gmail.com"),
    });
    await expect(
      t.mutation(internal.refunds.reserveRefund, {
        teamId: teamB,
        userClerkId: "user_2",
        emailKey: normalizeEmailKey("janedoe+again@gmail.com"),
      }),
    ).rejects.toThrow(/email address/);
  });

  test("a failed attempt does not use up the refund", async () => {
    const { t, teamA } = await setup();
    const requestId = await t.mutation(internal.refunds.reserveRefund, {
      teamId: teamA,
      userClerkId: "owner",
      emailKey: "owner@example.com",
    });
    await t.mutation(internal.refunds.finishRefund, { requestId, status: "failed" });
    await expect(
      t.mutation(internal.refunds.reserveRefund, {
        teamId: teamA,
        userClerkId: "owner",
        emailKey: "owner@example.com",
      }),
    ).resolves.toBeTruthy();
  });
});
