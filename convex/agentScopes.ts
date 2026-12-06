// Scopes for agent API keys, and how to tell an agent's access token from a
// person's. This module registers no Convex functions.
//
// An agent token is an ES256 JWT from /http/agent/token (agentHttp.ts) with
// these custom claims, which Convex passes through on `identity`:
//   kind: "agent"    marks the token
//   scope: "a b"     the key's scopes, space separated
//   key_id: "<id>"   the apiKeys row, for audit
//
// Anyone holding a key can call the Convex API directly with such a token, so
// the limits are enforced here in Convex (functions.ts), not in the MCP service.
import type { UserIdentity } from "convex/server";
import { desktopIssuer } from "./accessTokens";

/** Every API key starts with this, followed by 32 random bytes in base64url. */
export const API_KEY_PREFIX = "cr_live_";

export const AGENT_SCOPES = ["comments:read", "comments:write", "versions:write"] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];

/**
 * Scopes a new key can be given today. The write scopes are reserved for the
 * phases that add write tools (docs/mcp.md): until then no function accepts
 * them, so keys can't be created with them.
 */
export const ENABLED_AGENT_SCOPES: readonly AgentScope[] = ["comments:read"];

export const AGENT_SCOPE_LABELS: Record<AgentScope, string> = {
  "comments:read": "Read projects, videos, comments and frames",
  "comments:write": "Add comments, reply, resolve and set status",
  "versions:write": "Upload new versions",
};

export function isAgentScope(value: string): value is AgentScope {
  return (AGENT_SCOPES as readonly string[]).includes(value);
}

export type AgentAccess = { scopes: AgentScope[]; keyId?: string };

/**
 * The limits on this identity if it is an agent's, else null (a person on the
 * website, or the desktop app).
 *
 * Fails closed: a token from Cutroom's own issuer that carries neither the
 * agent marker nor the desktop app's session id is treated as an agent with no
 * scopes, so a token that lost its claims never gets more access.
 */
export function agentAccess(identity: UserIdentity): AgentAccess | null {
  if (identity.kind === "agent") {
    const scope = typeof identity.scope === "string" ? identity.scope : "";
    return {
      scopes: scope.split(" ").filter(isAgentScope),
      keyId: typeof identity.key_id === "string" ? identity.key_id : undefined,
    };
  }
  const issuer = desktopIssuer();
  if (issuer && identity.issuer === issuer && typeof identity.sid !== "string") {
    return { scopes: [] };
  }
  return null;
}
