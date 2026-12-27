import { convexToJson, type Value } from "convex/values";
import { getFunctionName } from "convex/server";
import type { ConvexReactClient } from "convex/react";
import type { FunctionArgs, FunctionReference } from "convex/server";

export const PREWARM_DEBOUNCE_MS = 120;
export const PREWARM_EXTEND_MS = 8_000;
export const PREWARM_DEDUPE_MS = 3_000;

export type RouteQuerySpec<Query extends FunctionReference<"query">> = {
  query: Query;
  args: FunctionArgs<Query>;
  key: string;
};

export function buildQueryKey(queryName: string, args: unknown): string {
  return `${queryName}:${JSON.stringify(convexToJson(args as Value))}`;
}

export function makeRouteQuerySpec<Query extends FunctionReference<"query">>(
  query: Query,
  args: FunctionArgs<Query>,
): RouteQuerySpec<Query> {
  return {
    query,
    args,
    key: buildQueryKey(getFunctionName(query), args),
  };
}

/** Lets each key through once per window, and forgets keys whose window is over. */
export function createDedupeWindow(windowMs: number) {
  // Oldest first: a key is only added again after it was dropped.
  const seenAt = new Map<string, number>();

  return {
    shouldRun(key: string, now: number) {
      for (const [seenKey, time] of seenAt) {
        if (now - time < windowMs) break;
        seenAt.delete(seenKey);
      }
      if (seenAt.has(key)) return false;
      seenAt.set(key, now);
      return true;
    },
    clear: () => seenAt.clear(),
    size: () => seenAt.size,
  };
}

const prewarmWindow = createDedupeWindow(PREWARM_DEDUPE_MS);

export function prewarmSpecs(
  convex: ConvexReactClient,
  specs: RouteQuerySpec<FunctionReference<"query">>[],
) {
  const now = Date.now();

  for (const spec of specs) {
    if (!prewarmWindow.shouldRun(spec.key, now)) continue;

    try {
      convex.prewarmQuery({
        query: spec.query,
        args: spec.args,
        extendSubscriptionFor: PREWARM_EXTEND_MS,
      });
    } catch (error) {
      // Prewarm failures should never block navigation.
      console.warn("Convex prewarm failed", {
        key: spec.key,
        error,
      });
    }
  }
}

export function resetPrewarmDedupeForTests() {
  prewarmWindow.clear();
}
