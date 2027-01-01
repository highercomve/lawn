import { getFunctionName, type FunctionReference } from "convex/server";
import { fake, useFake } from "./fake";

type AnyFunction = FunctionReference<"query" | "mutation" | "action">;
type Args = Record<string, unknown>;

// Pages expect the same object until something changes, as Convex gives it.
const answers = new Map<string, { json: string; value: unknown }>();

function answer(ref: AnyFunction, args: Args) {
  const name = getFunctionName(ref);
  const value = fake.queries[name]?.(args);
  const json = JSON.stringify(value) ?? "";
  const key = name + JSON.stringify(args);
  const known = answers.get(key);
  if (known?.json === json) return known.value;
  answers.set(key, { json, value });
  return value;
}

const client = {
  prewarmQuery() {},
  query: async (ref: AnyFunction, args: Args) => answer(ref, args),
};
export const useConvex = () => client;

export function useQuery(ref: AnyFunction, args: Args | "skip") {
  useFake();
  return args === "skip" ? undefined : answer(ref, args);
}

export const usePaginatedQuery = () => ({
  results: [],
  status: "Exhausted" as const,
  loadMore() {},
});

const callers = new Map<string, (args: Args) => Promise<unknown>>();

function useCaller(ref: AnyFunction) {
  const name = getFunctionName(ref);
  const known = callers.get(name);
  if (known) return known;
  const caller = async (args: Args) => {
    const call = { name, args, settled: false };
    fake.calls.push(call);
    try {
      return await fake.actions[name]?.(args);
    } finally {
      call.settled = true;
    }
  };
  callers.set(name, caller);
  return caller;
}
export const useMutation = useCaller;
export const useAction = useCaller;
