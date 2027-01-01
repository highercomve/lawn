import { useQuery, type ConvexReactClient } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { makeRouteQuerySpec, prewarmSpecs } from "@/lib/convexRouteData";

export function getScriptEssentialSpecs(params: { scriptId: Id<"scripts"> }) {
  return [
    makeRouteQuerySpec(api.scripts.get, { scriptId: params.scriptId }),
    makeRouteQuerySpec(api.scriptNotes.list, { scriptId: params.scriptId }),
  ];
}

export function useScriptData(params: { scriptId: Id<"scripts"> }) {
  const script = useQuery(api.scripts.get, { scriptId: params.scriptId });
  const notes = useQuery(api.scriptNotes.list, script ? { scriptId: params.scriptId } : "skip");
  return { script, notes };
}

export type ScriptData = NonNullable<ReturnType<typeof useScriptData>["script"]>;

export async function prewarmScript(
  convex: ConvexReactClient,
  params: { scriptId: Id<"scripts"> },
) {
  prewarmSpecs(convex, getScriptEssentialSpecs(params));
}
