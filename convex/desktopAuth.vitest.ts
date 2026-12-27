/// <reference types="vite/client" />

import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const ORIGIN = "https://cutroom.test";
const CLERK = {
  subject: "user_ana",
  issuer: "https://clerk.test",
  name: "Ana",
  email: "ana@x.test",
};

let privateJwk: JsonWebKey & { kid: string };

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  privateJwk = { ...(await crypto.subtle.exportKey("jwk", pair.privateKey)), kid: "test-key" };
});

beforeEach(() => {
  vi.stubEnv("DESKTOP_APP_ORIGIN", ORIGIN);
  vi.stubEnv("DESKTOP_JWT_PRIVATE_JWK", JSON.stringify(privateJwk));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function post(t: ReturnType<typeof convexTest>, path: string, body: unknown) {
  return t.fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function decodePart(part: string) {
  const padded = part.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4))) as Record<
    string,
    unknown
  >;
}

function base64urlBytes(part: string) {
  const padded = part.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function startLink(t: ReturnType<typeof convexTest>) {
  const response = await post(t, "/desktop/link/start", { deviceName: "Ana's laptop" });
  expect(response.status).toBe(200);
  return (await response.json()) as {
    deviceCode: string;
    userCode: string;
    verificationUrl: string;
  };
}

test("a desktop app signs in with a code approved on the website", async () => {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  const link = await startLink(t);
  expect(link.userCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  expect(link.verificationUrl).toBe(`${ORIGIN}/desktop/link?code=${link.userCode}`);

  const pending = await post(t, "/desktop/link/poll", { deviceCode: link.deviceCode });
  expect(pending.status).toBe(202);

  const web = t.withIdentity(CLERK);
  // People type codes loosely.
  const typed = link.userCode.toLowerCase().replace("-", " ");
  expect(await web.query(api.desktopAuth.getLinkRequest, { userCode: typed })).toEqual({
    deviceName: "Ana's laptop",
    status: "pending",
  });
  await web.mutation(api.desktopAuth.approveLink, { userCode: typed });

  const approved = await post(t, "/desktop/link/poll", { deviceCode: link.deviceCode });
  expect(approved.status).toBe(200);
  const claim = (await approved.json()) as { refreshToken: string; user: { name: string } };
  expect(claim.user.name).toBe("Ana");

  // The device code works once.
  const again = await post(t, "/desktop/link/poll", { deviceCode: link.deviceCode });
  expect(again.status).toBe(400);

  const tokenResponse = await post(t, "/desktop/token", { refreshToken: claim.refreshToken });
  expect(tokenResponse.status).toBe(200);
  const { accessToken } = (await tokenResponse.json()) as { accessToken: string };
  const [header, payload, signature] = accessToken.split(".");
  expect(decodePart(header)).toMatchObject({ alg: "ES256", kid: "test-key" });
  expect(decodePart(payload)).toMatchObject({
    iss: `${ORIGIN}/http/desktop`,
    aud: "cutroom-desktop",
    sub: "user_ana",
    name: "Ana",
    email: "ana@x.test",
  });

  // The published key verifies the token.
  const jwks = (await (await t.fetch("/desktop/jwks.json")).json()) as { keys: JsonWebKey[] };
  expect(jwks.keys).toHaveLength(1);
  expect(jwks.keys[0]).not.toHaveProperty("d");
  const publicKey = await crypto.subtle.importKey(
    "jwk",
    jwks.keys[0],
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    publicKey,
    base64urlBytes(signature),
    new TextEncoder().encode(`${header}.${payload}`),
  );
  expect(valid).toBe(true);

  // The session shows up on the website and can be revoked there.
  const sessions = await web.query(api.desktopAuth.listSessions, {});
  expect(sessions).toHaveLength(1);
  await web.mutation(api.desktopAuth.revokeSession, { sessionId: sessions[0]._id });
  const revoked = await post(t, "/desktop/token", { refreshToken: claim.refreshToken });
  expect(revoked.status).toBe(401);
});

test("a desktop token can't approve another device", async () => {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  const link = await startLink(t);
  const desktop = t.withIdentity({
    ...CLERK,
    issuer: `${ORIGIN}/http/desktop`,
    sid: "session1",
  });
  await expect(
    desktop.mutation(api.desktopAuth.approveLink, { userCode: link.userCode }),
  ).rejects.toThrow(/website/);
});

test("a denied or expired code gives no session", async () => {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  const web = t.withIdentity(CLERK);

  const denied = await startLink(t);
  await web.mutation(api.desktopAuth.denyLink, { userCode: denied.userCode });
  const deniedPoll = await post(t, "/desktop/link/poll", { deviceCode: denied.deviceCode });
  expect(deniedPoll.status).toBe(403);

  vi.useFakeTimers();
  const expired = await startLink(t);
  vi.advanceTimersByTime(11 * 60 * 1000);
  await expect(
    web.mutation(api.desktopAuth.approveLink, { userCode: expired.userCode }),
  ).rejects.toThrow(/expired/);
  const expiredPoll = await post(t, "/desktop/link/poll", { deviceCode: expired.deviceCode });
  expect(expiredPoll.status).toBe(410);
});

test("logging out from the app ends the session", async () => {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  const link = await startLink(t);
  await t.withIdentity(CLERK).mutation(api.desktopAuth.approveLink, { userCode: link.userCode });
  const claim = (await (
    await post(t, "/desktop/link/poll", { deviceCode: link.deviceCode })
  ).json()) as { refreshToken: string };

  const out = await post(t, "/desktop/logout", { refreshToken: claim.refreshToken });
  expect(out.status).toBe(204);
  const after = await post(t, "/desktop/token", { refreshToken: claim.refreshToken });
  expect(after.status).toBe(401);
});

test("the inbox lists other people's open notes, newest first", async () => {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  const { videoId } = await t.run(async (ctx) => {
    const teamId = await ctx.db.insert("teams", {
      name: "Garden",
      slug: "garden",
      ownerClerkId: "user_ana",
      plan: "basic",
    });
    await ctx.db.insert("teamMembers", {
      teamId,
      userClerkId: "user_ana",
      userEmail: "ana@x.test",
      userName: "Ana",
      role: "owner",
    });
    const projectId = await ctx.db.insert("projects", { teamId, name: "Campaign" });
    const videoId = await ctx.db.insert("videos", {
      projectId,
      uploadedByClerkId: "user_ana",
      uploaderName: "Ana",
      title: "Cut 3",
      visibility: "private",
      publicId: "cut-3",
      status: "ready",
      workflowStatus: "review",
    });
    const note = (text: string, extra: Record<string, unknown> = {}) =>
      ctx.db.insert("comments", {
        videoId,
        teamId,
        userClerkId: "guest:x",
        userName: "Client",
        text,
        timestampSeconds: 12,
        resolved: false,
        isGuest: true,
        ...extra,
      });
    const first = await note("Logo is too small");
    await note("Reply to logo", { parentId: first });
    await note("Already fixed", { resolved: true });
    await note("My own note", { userClerkId: "user_ana", isGuest: false });
    await note("Music too loud");
    return { videoId };
  });

  const inbox = await t.withIdentity(CLERK).query(api.comments.inbox, {});
  expect(inbox.map((item) => item.text)).toEqual(["Music too loud", "Logo is too small"]);
  expect(inbox[0]).toMatchObject({
    videoId,
    videoTitle: "Cut 3",
    projectName: "Campaign",
    teamSlug: "garden",
    isGuest: true,
  });
  expect(inbox[0].webPath).toBe(`/dashboard/garden/${inbox[0].projectId}/${videoId}`);

  const newer = await t
    .withIdentity(CLERK)
    .query(api.comments.inbox, { since: inbox[1].createdAt });
  expect(newer.map((item) => item.text)).toEqual(["Music too loud"]);
});

test("desktop link starts are bounded per client address", async () => {
  vi.useFakeTimers();
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  const start = (address: string) =>
    t.fetch("/desktop/link/start", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": `1.1.1.1, ${address}` },
      body: JSON.stringify({ deviceName: "Desktop" }),
    });
  for (let i = 0; i < 20; i++) expect((await start("2.2.2.2")).status).toBe(200);
  expect((await start("2.2.2.2")).status).toBe(429);
  // Other people can still sign in.
  expect((await start("3.3.3.3")).status).toBe(200);
});

test("expired desktop link cleanup drains multiple batches", async () => {
  vi.useFakeTimers();
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    for (let i = 0; i < 520; i++) {
      await ctx.db.insert("desktopLinkRequests", {
        deviceCodeHash: String(i),
        userCode: String(i),
        deviceName: "Desktop",
        expiresAt: 0,
        status: "pending",
      });
    }
  });
  expect(await t.mutation(internal.desktopAuth.deleteExpiredLinkRequests, {})).toBe(500);
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  expect(await t.run((ctx) => ctx.db.query("desktopLinkRequests").first())).toBeNull();
});
