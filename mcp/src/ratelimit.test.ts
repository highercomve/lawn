import { expect, test } from "bun:test";
import { RateLimiter } from "./ratelimit";

test("allows the limit per minute and says how long to wait", () => {
  let now = 0;
  const limiter = new RateLimiter(2, () => now);
  expect(limiter.take("a")).toBe(0);
  now = 10_000;
  expect(limiter.take("a")).toBe(0);
  expect(limiter.take("a")).toBe(50);
  expect(limiter.waitFor("a")).toBe(50);
  expect(limiter.take("b")).toBe(0);
  now = 60_001;
  expect(limiter.take("a")).toBe(0);
});

test("forgets idle keys, and doesn't scan every key on each event", () => {
  let now = 0;
  const limiter = new RateLimiter(5, () => now);
  const hits = (limiter as unknown as { hits: Map<string, number[]> }).hits;
  let scans = 0;
  const iterate = hits[Symbol.iterator].bind(hits);
  hits[Symbol.iterator] = () => {
    scans++;
    return iterate();
  };
  for (let i = 0; i < 6000; i++) limiter.take(`key${i}`);
  expect(scans).toBe(1);
  now = 120_000;
  limiter.take("fresh");
  expect([...hits.keys()]).toEqual(["fresh"]);
});
