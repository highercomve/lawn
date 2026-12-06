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
import { desktopIssuer, LINK_TTL_MS } from "./desktopAuth";

export const DESKTOP_AUDIENCE = "cutroom-desktop";
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
const POLL_INTERVAL_SECONDS = 3;
// No 0/O or 1/I/L: the code is read off one screen and typed into another.
const USER_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomToken(byteLength = 32) {
  return base64url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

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

export async function sha256Hex(value: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

type PrivateJwk = JsonWebKey & { kid?: string };

function signingKey(): PrivateJwk | null {
  const raw = process.env.DESKTOP_JWT_PRIVATE_JWK;
  if (!raw) return null;
  try {
    const jwk = JSON.parse(raw) as PrivateJwk;
    return jwk.kty === "EC" && jwk.crv === "P-256" && jwk.d ? jwk : null;
  } catch {
    return null;
  }
}

/** The public half of the signing key, as published in the JWKS. */
export function publicJwk(jwk: PrivateJwk) {
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, kid: jwk.kid, alg: "ES256", use: "sig" };
}

export async function signAccessToken(
  jwk: PrivateJwk,
  claims: { sub: string; name: string; email: string; picture?: string; sid: string },
  issuer: string,
  nowSeconds = Math.floor(Date.now() / 1000),
) {
  const header = { alg: "ES256", typ: "JWT", kid: jwk.kid };
  const payload = {
    iss: issuer,
    aud: DESKTOP_AUDIENCE,
    iat: nowSeconds,
    exp: nowSeconds + ACCESS_TOKEN_TTL_SECONDS,
    ...claims,
  };
  const input = `${base64url(encoder.encode(JSON.stringify(header)))}.${base64url(
    encoder.encode(JSON.stringify(payload)),
  )}`;
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  // WebCrypto's ECDSA signature is r||s, which is what JWS expects.
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(input)),
  );
  return `${input}.${base64url(signature)}`;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = (await request.json()) as unknown;
    return body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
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

  for (let attempt = 0; attempt < 5; attempt++) {
    const deviceCode = randomToken();
    const userCode = randomUserCode();
    const result = await ctx.runMutation(internal.desktopAuth.createLinkRequest, {
      deviceCodeHash: await sha256Hex(deviceCode),
      userCode,
      deviceName,
    });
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
