/// <reference types="vite/client" />

import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { isChannelKey } from "./visits";

const modules = import.meta.glob("./**/*.ts");
const DAY = 24 * 60 * 60 * 1000;

afterEach(() => {
  vi.useRealTimers();
});

test("channel keys are validated strictly", () => {
  expect(isChannelKey("ref:instagram-dm")).toBe(true);
  expect(isChannelKey("direct:/")).toBe(true);
  expect(isChannelKey("site:google.com")).toBe(true);
  expect(isChannelKey("ref:<script>")).toBe(false);
  expect(isChannelKey("evil:thing")).toBe(false);
  expect(isChannelKey(`ref:${"x".repeat(81)}`)).toBe(false);
});

test("visits are counted per day and key, and summed per window", async () => {
  vi.useFakeTimers();
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  const now = Date.parse("2026-12-13T12:00:00Z");

  vi.setSystemTime(now - 40 * DAY);
  await t.mutation(internal.visits.record, { key: "ref:instagram-dm" });
  vi.setSystemTime(now - 10 * DAY);
  await t.mutation(internal.visits.record, { key: "ref:instagram-dm" });
  vi.setSystemTime(now - DAY);
  await t.mutation(internal.visits.record, { key: "ref:instagram-dm" });
  await t.mutation(internal.visits.record, { key: "ref:instagram-dm" });
  await t.mutation(internal.visits.record, { key: "direct:/" });
  expect(await t.mutation(internal.visits.record, { key: "bogus" })).toBe(false);

  const rows = await t.run((ctx) => ctx.db.query("visitCounts").collect());
  expect(rows).toHaveLength(4);

  const result = await t.query(internal.opsStats.visits, { now });
  expect(result.truncated).toBe(false);
  expect(result.keys).toEqual([
    { key: "ref:instagram-dm", last90: 4, last30: 3, last7: 2 },
    { key: "direct:/", last90: 1, last30: 1, last7: 1 },
  ]);
});

test("anonymous visits cannot create more than 500 channel rows per day", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-13T12:00:00Z"));
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  for (let i = 0; i < 500; i++) {
    expect(await t.mutation(internal.visits.record, { key: `ref:campaign-${i}` })).toBe(true);
  }
  expect(await t.mutation(internal.visits.record, { key: "ref:over-limit" })).toBe(false);
  expect(await t.mutation(internal.visits.record, { key: "ref:campaign-0" })).toBe(true);
});
