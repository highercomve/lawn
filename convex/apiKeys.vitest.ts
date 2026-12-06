/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { sha256Hex } from "./accessTokens";

const modules = import.meta.glob("./**/*.ts");
const ORIGIN = "https://cutroom.test";
const DESKTOP_ISSUER = `${ORIGIN}/http/desktop`;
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
  vi.stubEnv("S3_ENDPOINT", "https://s3.test");
  vi.stubEnv("S3_BUCKET_NAME", "videos");
  vi.stubEnv("S3_ACCESS_KEY_ID", "test-access");
  vi.stubEnv("S3_SECRET_ACCESS_KEY", "test-secret");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

type Test = ReturnType<typeof convexTest>;

function postToken(t: Test, body: unknown) {
  return t.fetch("/agent/token", {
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

async function createKey(
  t: Test,
  scopes: ("comments:read" | "comments:write")[] = ["comments:read"],
) {
  return await t
    .withIdentity(CLERK)
    .action(api.apiKeys.create, { name: "Claude Code", scopes: scopes as "comments:read"[] });
}

/** Exchanges a key and returns the identity Convex would build from the token. */
async function identityFromKey(t: Test, key: string) {
  const response = await postToken(t, { apiKey: key });
  expect(response.status).toBe(200);
  const { accessToken } = (await response.json()) as { accessToken: string };
  const claims = decodePart(accessToken.split(".")[1]);
  const { iss, sub, ...custom } = claims;
  return t.withIdentity({ ...custom, issuer: iss as string, subject: sub as string });
}

async function seedVideo(t: Test, status: "ready" | "uploading" = "ready") {
  return await t.run(async (ctx) => {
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
      status,
      workflowStatus: "review",
      s3Key: "videos/cut-3.mp4",
      contentType: "video/mp4",
    });
    return { teamId, projectId, videoId };
  });
}

test("creating a key shows it once and stores only its hash", async () => {
  const t = convexTest(schema, modules);
  const { key, keyId } = await createKey(t);
  expect(key).toMatch(/^cr_live_[A-Za-z0-9_-]{43}$/);

  const stored = await t.run(async (ctx) => await ctx.db.get(keyId as never));
  expect(stored).toMatchObject({
    userClerkId: "user_ana",
    userName: "Ana",
    userEmail: "ana@x.test",
    name: "Claude Code",
    scopes: ["comments:read"],
    prefix: key.slice(0, 12),
    keyHash: await sha256Hex(key),
  });
  expect(JSON.stringify(stored)).not.toContain(key);

  const keys = await t.withIdentity(CLERK).query(api.apiKeys.list, {});
  expect(keys).toHaveLength(1);
  expect(keys[0]).toMatchObject({
    name: "Claude Code",
    prefix: key.slice(0, 12),
    scopes: ["comments:read"],
  });
  expect(JSON.stringify(keys)).not.toContain(key);
  expect(JSON.stringify(keys)).not.toContain("keyHash");

  // Keys are personal: someone else sees none.
  const bob = t.withIdentity({ ...CLERK, subject: "user_bob" });
  expect(await bob.query(api.apiKeys.list, {})).toEqual([]);
});

test("a key can be revoked by its owner only", async () => {
  const t = convexTest(schema, modules);
  const { key, keyId } = await createKey(t);
  const id = keyId as never;

  const bob = t.withIdentity({ ...CLERK, subject: "user_bob" });
  await expect(bob.mutation(api.apiKeys.revoke, { keyId: id })).rejects.toThrow(/not found/);

  await t.withIdentity(CLERK).mutation(api.apiKeys.revoke, { keyId: id });
  expect(await t.withIdentity(CLERK).query(api.apiKeys.list, {})).toEqual([]);
  expect((await postToken(t, { apiKey: key })).status).toBe(401);
});

test("keys need a name, an enabled scope and a signed-in website user", async () => {
  const t = convexTest(schema, modules);
  const web = t.withIdentity(CLERK);
  await expect(
    web.action(api.apiKeys.create, { name: "  ", scopes: ["comments:read"] }),
  ).rejects.toThrow(/name/);
  await expect(web.action(api.apiKeys.create, { name: "x", scopes: [] })).rejects.toThrow(/scope/);
  await expect(
    web.action(api.apiKeys.create, { name: "x", scopes: ["comments:write"] }),
  ).rejects.toThrow(/isn't available yet/);
  await expect(
    t.action(api.apiKeys.create, { name: "x", scopes: ["comments:read"] }),
  ).rejects.toThrow(/Not authenticated/);
  expect(await web.query(api.apiKeys.list, {})).toEqual([]);
});

test("a key or desktop token can't mint, list or revoke keys", async () => {
  const t = convexTest(schema, modules);
  const { key, keyId } = await createKey(t);
  const agent = await identityFromKey(t, key);
  const desktop = t.withIdentity({ ...CLERK, issuer: DESKTOP_ISSUER, sid: "session1" });

  async function expectRefused(holder: typeof desktop) {
    await expect(
      holder.action(api.apiKeys.create, { name: "more", scopes: ["comments:read"] }),
    ).rejects.toThrow();
    await expect(holder.query(api.apiKeys.list, {})).rejects.toThrow(/website/);
    await expect(holder.mutation(api.apiKeys.revoke, { keyId: keyId as never })).rejects.toThrow();
  }
  await expectRefused(agent);
  await expectRefused(desktop);
  expect(await t.withIdentity(CLERK).query(api.apiKeys.list, {})).toHaveLength(1);
});

test("the token endpoint trades a key for a scoped ES256 token", async () => {
  const t = convexTest(schema, modules);
  const { key, keyId } = await createKey(t);

  const response = await postToken(t, { apiKey: key });
  expect(response.status).toBe(200);
  const { accessToken, expiresIn } = (await response.json()) as {
    accessToken: string;
    expiresIn: number;
  };
  expect(expiresIn).toBe(600);

  const [header, payload, signature] = accessToken.split(".");
  expect(decodePart(header)).toMatchObject({ alg: "ES256", kid: "test-key" });
  const claims = decodePart(payload);
  expect(claims).toMatchObject({
    iss: DESKTOP_ISSUER,
    aud: "cutroom-desktop",
    sub: "user_ana",
    name: "Ana",
    email: "ana@x.test",
    kind: "agent",
    scope: "comments:read",
    key_id: keyId,
  });
  expect(claims).not.toHaveProperty("sid");
  expect((claims.exp as number) - (claims.iat as number)).toBe(600);

  // The published desktop key verifies it: agent tokens need no extra provider.
  const jwks = (await (await t.fetch("/desktop/jwks.json")).json()) as { keys: JsonWebKey[] };
  const publicKey = await crypto.subtle.importKey(
    "jwk",
    jwks.keys[0],
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  expect(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      base64urlBytes(signature),
      new TextEncoder().encode(`${header}.${payload}`),
    ),
  ).toBe(true);

  const stored = await t.run(async (ctx) => await ctx.db.get(keyId as never));
  expect((stored as { lastUsedAt?: number }).lastUsedAt).toBeTypeOf("number");
});

test("the token endpoint refuses unknown, revoked and malformed keys", async () => {
  const t = convexTest(schema, modules);
  const { key, keyId } = await createKey(t);

  expect((await postToken(t, {})).status).toBe(400);
  expect((await postToken(t, { apiKey: 42 })).status).toBe(400);
  expect((await postToken(t, { apiKey: "not-a-key" })).status).toBe(401);
  expect((await postToken(t, { apiKey: "cr_live_" + "a".repeat(43) })).status).toBe(401);
  expect((await postToken(t, { apiKey: "cr_live_" + "a".repeat(500) })).status).toBe(401);
  expect((await postToken(t, { apiKey: key })).status).toBe(200);

  await t.withIdentity(CLERK).mutation(api.apiKeys.revoke, { keyId: keyId as never });
  const revoked = await postToken(t, { apiKey: key });
  expect(revoked.status).toBe(401);
  expect(await revoked.json()).toMatchObject({ error: expect.stringMatching(/revoked/) });
});

test("the token endpoint says so when signing isn't configured", async () => {
  const t = convexTest(schema, modules);
  const { key } = await createKey(t);
  vi.stubEnv("DESKTOP_JWT_PRIVATE_JWK", "");
  expect((await postToken(t, { apiKey: key })).status).toBe(503);
});

test("a read-only agent token can read but not run mutations or actions", async () => {
  const t = convexTest(schema, modules);
  const { key } = await createKey(t);
  const { videoId, teamId } = await seedVideo(t);
  const agent = await identityFromKey(t, key);

  // Queries work, and still check the user's own access.
  expect(await agent.query(api.comments.getThreaded, { videoId })).toEqual([]);
  expect((await agent.query(api.teams.list, {})).map((team) => team.slug)).toEqual(["garden"]);

  // Mutations don't, even though user_ana could run them on the website.
  await expect(
    agent.mutation(api.comments.create, { videoId, text: "hi", timestampSeconds: 1 }),
  ).rejects.toThrow(/read-only/);
  await expect(agent.mutation(api.videos.updateDuration, { videoId, duration: 5 })).rejects.toThrow(
    /read-only/,
  );
  // Not even a comment shows up.
  expect(await t.withIdentity(CLERK).query(api.comments.getThreaded, { videoId })).toEqual([]);

  // Actions that aren't on the read-only allowlist don't either.
  await expect(
    agent.action(api.videoActions.initiateVideoUpload, {
      videoId,
      filename: "x.mp4",
      fileSize: 1,
      contentType: "video/mp4",
    }),
  ).rejects.toThrow(/read-only/);
  await expect(
    agent.action(api.billing.createCustomerPortalSession, { teamId, returnUrl: "https://x.test" }),
  ).rejects.toThrow(/read-only/);

  // The same user on the website can still write.
  const web = t.withIdentity(CLERK);
  await web.mutation(api.comments.create, { videoId, text: "hi", timestampSeconds: 1 });
  expect(await web.query(api.comments.getThreaded, { videoId })).toHaveLength(1);
});

test("a read-only agent token can run the playback and download URL actions", async () => {
  const t = convexTest(schema, modules);
  const { key } = await createKey(t);
  const { videoId } = await seedVideo(t);
  const agent = await identityFromKey(t, key);

  const download = await agent.action(api.videoActions.getDownloadUrl, { videoId });
  expect(download.url).toContain("https://s3.test/");
  const original = await agent.action(api.videoActions.getOriginalPlaybackUrl, { videoId });
  expect(original.url).toContain("X-Amz-Signature");

  // The actions still check the user's access to the video.
  const stranger = await identityFromKey(
    t,
    (
      await t.withIdentity({ ...CLERK, subject: "user_bob" }).action(api.apiKeys.create, {
        name: "Bob's",
        scopes: ["comments:read"],
      })
    ).key,
  );
  await expect(stranger.action(api.videoActions.getDownloadUrl, { videoId })).rejects.toThrow(
    /Not a team member/,
  );
});

test("a token from the app's issuer that lost its claims is treated as read-only", async () => {
  const t = convexTest(schema, modules);
  const { videoId } = await seedVideo(t);
  const claimless = t.withIdentity({ ...CLERK, issuer: DESKTOP_ISSUER });
  await expect(
    claimless.mutation(api.comments.create, { videoId, text: "hi", timestampSeconds: 1 }),
  ).rejects.toThrow(/read-only/);
  expect(await claimless.query(api.comments.getThreaded, { videoId })).toEqual([]);

  // A desktop session token (it carries sid) and a website user still write.
  const desktop = t.withIdentity({ ...CLERK, issuer: DESKTOP_ISSUER, sid: "session1" });
  await desktop.mutation(api.comments.create, {
    videoId,
    text: "from desktop",
    timestampSeconds: 1,
  });
  await t
    .withIdentity(CLERK)
    .mutation(api.comments.create, { videoId, text: "from web", timestampSeconds: 2 });
  expect(await t.withIdentity(CLERK).query(api.comments.getThreaded, { videoId })).toHaveLength(2);
});

test("a write scope in a token doesn't open mutations while no function opts in", async () => {
  const t = convexTest(schema, modules);
  const { videoId } = await seedVideo(t);
  const writer = t.withIdentity({
    ...CLERK,
    issuer: DESKTOP_ISSUER,
    kind: "agent",
    scope: "comments:read comments:write",
    key_id: "k",
  });
  await expect(
    writer.mutation(api.comments.create, { videoId, text: "hi", timestampSeconds: 1 }),
  ).rejects.toThrow(/read-only/);
});
