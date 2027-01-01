import { useSyncExternalStore } from "react";
import { ConvexError, type Value } from "convex/values";

type Args = Record<string, unknown>;
type Handler = (args: Args) => unknown;

const listeners = new Set<() => void>();
let version = 0;

/** The backend and router behind the page under test; the tests change it through `window.fake`. */
export const fake = {
  params: {} as Record<string, string>,
  /** Nobody is signed in. */
  guest: false,
  queries: {} as Record<string, Handler>,
  calls: [] as Array<{ name: string; args: Args; settled: boolean }>,
  actions: {} as Record<string, Handler>,
  /** Makes a function fail the way the server does: with data for the person, or without. */
  fail(name: string, data?: Value) {
    fake.actions[name] = () => {
      throw data === undefined ? new Error("[CONVEX] Server Error") : new ConvexError(data);
    };
  },
  /** Makes a function wait until `settle` says how it ends. */
  hold(name: string) {
    fake.actions[name] = () =>
      new Promise((resolve, reject) => {
        fake.settle = (error) => (error ? reject(new ConvexError(error)) : resolve(null));
      });
  },
  settle: (_error?: string) => {},
  count: (name: string) => fake.calls.filter((call) => call.name === name).length,
  /** Shows the page what changed. */
  refresh() {
    version += 1;
    for (const listener of listeners) listener();
  },
};

export type Fake = typeof fake;
declare global {
  interface Window {
    fake: Fake;
  }
}
window.fake = fake;

export function useFake() {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );
  return fake;
}
