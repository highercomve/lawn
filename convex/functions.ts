/* eslint-disable no-restricted-imports */
import {
  action as rawAction,
  internalMutation as rawInternalMutation,
  mutation as rawMutation,
} from "./_generated/server";
/* eslint-enable no-restricted-imports */
import { ConvexError } from "convex/values";
import type { Auth } from "convex/server";
import type { DataModel } from "./_generated/dataModel";
import { Triggers } from "convex-helpers/server/triggers";
import { customAction, customCtx, customMutation } from "convex-helpers/server/customFunctions";
import { syncFolderEntry, syncVideoEntry } from "./searchEntries";
import { agentAccess } from "./agentScopes";

// Every mutation and action must be built from the wrappers below (enforced by
// ESLint). Mutations so the search triggers see all writes to `projects` and
// `videos`; both so agent API keys (docs/mcp.md) stay inside their scopes.
//
// Anyone holding an API key can call this API directly with an agent token, so
// what a key may do is decided here, not only in the MCP service:
// - Queries run for any agent token. Reading is what a key is for, and every
//   query still checks the user's own access.
// - Mutations and actions refuse agent tokens by default. A function an agent
//   may run is opted in by building it with an explicit wrapper:
//   `agentReadAction` for read-only actions. Write tools get their own wrappers,
//   checked against the token's scopes, when their phase ships.
async function refuseAgentTokens(ctx: { auth: Auth }) {
  const identity = await ctx.auth.getUserIdentity();
  if (identity && agentAccess(identity)) {
    throw new ConvexError("API keys are read-only. This function isn't available to them.");
  }
}

export const triggers = new Triggers<DataModel>();

triggers.register("projects", async (ctx, change) => {
  if (change.operation === "update" && change.oldDoc.name === change.newDoc.name) return;
  await syncFolderEntry(ctx, change.id, change.newDoc);
});

triggers.register("videos", async (ctx, change) => {
  // Upload progress and Mux polling patch videos constantly; skip those writes.
  if (
    change.operation === "update" &&
    change.oldDoc.title === change.newDoc.title &&
    change.oldDoc.projectId === change.newDoc.projectId &&
    change.oldDoc.supersededByVideoId === change.newDoc.supersededByVideoId
  ) {
    return;
  }
  await syncVideoEntry(ctx, change.id, change.newDoc);
});

/** Public mutation. Refuses agent API tokens. */
export const mutation = customMutation(
  rawMutation,
  customCtx(async (ctx) => {
    await refuseAgentTokens(ctx);
    return triggers.wrapDB(ctx);
  }),
);

// Internal functions can't be called by clients. They run on behalf of a public
// function that was already checked, so they don't refuse agent tokens.
export const internalMutation = customMutation(rawInternalMutation, customCtx(triggers.wrapDB));

/** Public action. Refuses agent API tokens. */
export const action = customAction(
  rawAction,
  customCtx(async (ctx) => {
    await refuseAgentTokens(ctx);
    return {};
  }),
);

/**
 * Public action that agent API tokens may run. Only for actions that read:
 * presigned playback and download URLs. It still checks the user's access
 * through the queries it calls, like any other action.
 */
export const agentReadAction = rawAction;
