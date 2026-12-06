// Helpers shared by everything that hands out Cutroom-signed access tokens:
// the desktop app (desktopHttp.ts) and agent API keys (agentHttp.ts). Both use
// the same ES256 key and issuer, which auth.config.ts accepts as a second
// identity provider, so they call the same Convex functions as the website.
// This module registers no Convex functions.

export const DESKTOP_AUDIENCE = "cutroom-desktop";
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;

const encoder = new TextEncoder();

/** The issuer of Cutroom-signed access tokens, so website-only functions can refuse them. */
export function desktopIssuer() {
  const origin = process.env.DESKTOP_APP_ORIGIN;
  return origin ? `${origin.replace(/\/$/, "")}/http/desktop` : undefined;
}

export function base64url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomToken(byteLength = 32) {
  return base64url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export async function sha256Hex(value: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type PrivateJwk = JsonWebKey & { kid?: string };

export function signingKey(): PrivateJwk | null {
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

export type AccessTokenClaims = { sub: string } & Record<string, string | number | undefined>;

export async function signAccessToken(
  jwk: PrivateJwk,
  claims: AccessTokenClaims,
  issuer: string,
  nowSeconds = Math.floor(Date.now() / 1000),
  ttlSeconds = ACCESS_TOKEN_TTL_SECONDS,
) {
  const header = { alg: "ES256", typ: "JWT", kid: jwk.kid };
  // Registered claims go last so a caller's claims can never override them.
  const payload = {
    ...claims,
    iss: issuer,
    aud: DESKTOP_AUDIENCE,
    iat: nowSeconds,
    exp: nowSeconds + ttlSeconds,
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

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = (await request.json()) as unknown;
    return body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
