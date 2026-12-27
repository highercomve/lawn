// HTTP endpoint for AI agents, under /http/agent/.
//
//   POST /agent/token  { apiKey }  → { accessToken, expiresIn }
//
// The MCP service (mcp/) trades a personal API key (apiKeys.ts) for a
// short-lived access token and calls the Convex API with it. The token is an
// ES256 JWT signed with the same key and issuer as the desktop app's, so
// auth.config.ts needs no entry of its own. It carries the claims in
// agentScopes.ts (kind, scope, key_id), which functions.ts enforces.
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import {
  json,
  readJson,
  desktopIssuer,
  sha256Hex,
  signAccessToken,
  signingKey,
} from "./accessTokens";
import { API_KEY_PREFIX } from "./agentScopes";

// Shorter than the desktop app's hour: a revoked key stops working within this.
export const AGENT_TOKEN_TTL_SECONDS = 10 * 60;
// What apiKeys.create issues; anything else is refused before a database read.
const KEY_SUFFIX = /^[A-Za-z0-9_-]{43}$/;

export const token = httpAction(async (ctx, request) => {
  const issuer = desktopIssuer();
  const jwk = signingKey();
  if (!issuer || !jwk) {
    console.error("Agent API keys need DESKTOP_APP_ORIGIN and DESKTOP_JWT_PRIVATE_JWK");
    return json({ error: "API keys aren't set up on this server." }, 503);
  }

  const body = await readJson(request);
  const apiKey = typeof body?.apiKey === "string" ? body.apiKey.trim() : "";
  if (!apiKey) return json({ error: "Missing apiKey" }, 400);
  if (!apiKey.startsWith(API_KEY_PREFIX) || !KEY_SUFFIX.test(apiKey.slice(API_KEY_PREFIX.length))) {
    return json({ error: "That isn't a valid API key." }, 401);
  }

  // Checked with a query first: guesses must not queue up as write transactions.
  const keyHash = await sha256Hex(apiKey);
  const key = (await ctx.runQuery(internal.apiKeys.isActiveKey, { keyHash }))
    ? await ctx.runMutation(internal.apiKeys.redeemKey, { keyHash })
    : null;
  // Unknown and revoked keys look the same from outside.
  if (!key) return json({ error: "That API key is invalid or has been revoked." }, 401);

  const accessToken = await signAccessToken(
    jwk,
    {
      sub: key.userClerkId,
      name: key.name,
      email: key.email,
      ...(key.pictureUrl ? { picture: key.pictureUrl } : {}),
      kind: "agent",
      scope: key.scopes.join(" "),
      key_id: key.keyId,
    },
    issuer,
    Math.floor(Date.now() / 1000),
    AGENT_TOKEN_TTL_SECONDS,
  );
  return json({ accessToken, expiresIn: AGENT_TOKEN_TTL_SECONDS });
});
