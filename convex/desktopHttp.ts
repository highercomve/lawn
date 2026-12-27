// HTTP endpoints for the desktop app's sign-in, under /http/desktop/.
//
//   POST /desktop/link/start  { deviceName }   → { deviceCode, userCode, verificationUrl, expiresIn, interval }
//   POST /desktop/link/poll   { deviceCode }   → 202 pending | 200 { refreshToken, user } | 4xx
//   POST /desktop/token       { refreshToken } → { accessToken, expiresIn, user }
//   POST /desktop/logout      { refreshToken } → 204
//   GET  /desktop/jwks.json                    → the public key Convex verifies access tokens with
//
// Access tokens are ES256 JWTs that auth.config.ts accepts as a second
// identity provider, so the app calls the same Convex functions as the
// website (POST /api/query, /api/mutation, /api/action) with the same checks.
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { LINK_TTL_MS } from "./desktopAuth";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  desktopIssuer,
  json,
  publicJwk,
  randomToken,
  readJson,
  sha256Hex,
  signAccessToken,
  signingKey,
} from "./accessTokens";

const POLL_INTERVAL_SECONDS = 3;
// No 0/O or 1/I/L: the code is read off one screen and typed into another.
const USER_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function randomUserCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let code = "";
  // Rejection sampling keeps every character equally likely.
  const limit = 256 - (256 % USER_CODE_ALPHABET.length);
  for (const byte of bytes) {
    if (byte >= limit) continue;
    code += USER_CODE_ALPHABET[byte % USER_CODE_ALPHABET.length];
    if (code.length === 8) break;
  }
  if (code.length < 8) return randomUserCode();
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function notConfigured() {
  console.error("Desktop sign-in needs DESKTOP_APP_ORIGIN and DESKTOP_JWT_PRIVATE_JWK");
  return json({ error: "Desktop sign-in isn't set up on this server." }, 503);
}

export const linkStart = httpAction(async (ctx, request) => {
  const origin = process.env.DESKTOP_APP_ORIGIN;
  if (!origin || !signingKey()) return notConfigured();
  const body = await readJson(request);
  const deviceName = typeof body?.deviceName === "string" ? body.deviceName : "Desktop app";

  // The reverse proxy writes the address it saw last.
  const clientAddress =
    request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || "unknown";

  for (let attempt = 0; attempt < 5; attempt++) {
    const deviceCode = randomToken();
    const userCode = randomUserCode();
    const result = await ctx.runMutation(internal.desktopAuth.createLinkRequest, {
      deviceCodeHash: await sha256Hex(deviceCode),
      userCode,
      deviceName,
      clientAddress,
    });
    if ("rateLimited" in result) {
      return json({ error: "Wait a minute before starting sign-in again." }, 429);
    }
    if (result.created) {
      return json({
        deviceCode,
        userCode,
        verificationUrl: `${origin.replace(/\/$/, "")}/desktop/link?code=${userCode}`,
        expiresIn: LINK_TTL_MS / 1000,
        interval: POLL_INTERVAL_SECONDS,
      });
    }
  }
  return json({ error: "Couldn't start sign-in. Try again." }, 503);
});

export const linkPoll = httpAction(async (ctx, request) => {
  const body = await readJson(request);
  const deviceCode = typeof body?.deviceCode === "string" ? body.deviceCode : "";
  if (!deviceCode) return json({ status: "invalid" }, 400);

  const refreshToken = randomToken();
  const result = await ctx.runMutation(internal.desktopAuth.claimLink, {
    deviceCodeHash: await sha256Hex(deviceCode),
    refreshTokenHash: await sha256Hex(refreshToken),
  });
  switch (result.status) {
    case "approved":
      return json({ status: "approved", refreshToken, user: result.user });
    case "pending":
      return json({ status: "pending" }, 202);
    case "denied":
      return json({ status: "denied" }, 403);
    case "expired":
      return json({ status: "expired" }, 410);
    default:
      return json({ status: "invalid" }, 400);
  }
});

export const token = httpAction(async (ctx, request) => {
  const issuer = desktopIssuer();
  const jwk = signingKey();
  if (!issuer || !jwk) return notConfigured();
  const body = await readJson(request);
  const refreshToken = typeof body?.refreshToken === "string" ? body.refreshToken : "";
  if (!refreshToken) return json({ error: "Missing refresh token" }, 400);

  const session = await ctx.runMutation(internal.desktopAuth.sessionForRefreshToken, {
    refreshTokenHash: await sha256Hex(refreshToken),
  });
  if (!session) return json({ error: "Signed out. Sign in again." }, 401);

  const accessToken = await signAccessToken(
    jwk,
    {
      sub: session.userClerkId,
      name: session.name,
      email: session.email,
      ...(session.pictureUrl ? { picture: session.pictureUrl } : {}),
      sid: session.sessionId,
    },
    issuer,
  );
  return json({
    accessToken,
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    user: { name: session.name, email: session.email, pictureUrl: session.pictureUrl },
  });
});

export const logout = httpAction(async (ctx, request) => {
  const body = await readJson(request);
  const refreshToken = typeof body?.refreshToken === "string" ? body.refreshToken : "";
  if (refreshToken) {
    await ctx.runMutation(internal.desktopAuth.revokeByRefreshToken, {
      refreshTokenHash: await sha256Hex(refreshToken),
    });
  }
  return new Response(null, { status: 204 });
});

export const jwks = httpAction(async () => {
  const jwk = signingKey();
  return new Response(JSON.stringify({ keys: jwk ? [publicJwk(jwk)] : [] }), {
    headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" },
  });
});
