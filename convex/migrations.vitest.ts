/// <reference types="vite/client" />
import migrationsTest from "@convex-dev/migrations/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test("status covers the whole series, before it has run and after", async () => {
  const t = convexTest(schema, modules);
  migrationsTest.register(t);

  const before = await t.query(internal.migrations.status, {});
  expect(before.length).toBeGreaterThan(1);
  expect(before.every(({ state }) => state === "unknown")).toBe(true);

  await t.mutation(internal.migrations.runAll, {});
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());

  const after = await t.query(internal.migrations.status, {});
  expect(after.map(({ name }) => name)).toEqual(before.map(({ name }) => name));
  expect(after.every(({ state }) => state === "success")).toBe(true);
});
