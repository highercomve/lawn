/// <reference types="vite/client" />

import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
type Mail = { to: string[]; reply_to?: string; subject: string; text: string };
let mails: Mail[] = [];
let mailOk = true;
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  mails = [];
  mailOk = true;
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2027, 0, 5));
  vi.stubEnv("RESEND_API_KEY", "test");
  vi.stubEnv("EMAIL_FROM", "Cutroom <support@example.test>");
  vi.stubEnv("APP_ORIGIN", "https://app.example.test");
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    mails.push(JSON.parse(init.body) as Mail);
    return new Response(JSON.stringify(mailOk ? { id: "mail" } : { message: "no" }), {
      status: mailOk ? 200 : 500,
    });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const box = { tool: "box" as const, color: "red" as const, points: [0.1, 0.1, 0.5, 0.5] };

async function setup() {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  const { teamId, projectId } = await t.run(async (ctx) => {
    const teamId = await ctx.db.insert("teams", {
      name: "Northlight",
      slug: "northlight",
      ownerClerkId: "owner",
      plan: "basic",
      compPlan: "pro",
    });
    for (const [userClerkId, role] of [
      ["owner", "owner"],
      ["editor", "member"],
      ["viewer", "viewer"],
    ] as const) {
      await ctx.db.insert("teamMembers", {
        teamId,
        userClerkId,
        userEmail: `${userClerkId}@example.test`,
        userName: userClerkId,
        role,
      });
    }
    return { teamId, projectId: await ctx.db.insert("projects", { teamId, name: "Spring" }) };
  });
  const addVideo = (fields: object = {}) =>
    t.run((ctx) =>
      ctx.db.insert("videos", {
        projectId,
        uploadedByClerkId: "editor",
        uploaderName: "Editor",
        title: "Cut",
        visibility: "private",
        publicId: crypto.randomUUID(),
        status: "ready",
        workflowStatus: "review",
        ...fields,
      }),
    );
  const as = (subject: string) =>
    t.withIdentity({ subject, name: subject, email: `${subject}@example.test` });
  const editor = as("editor");
  const videoId = await addVideo();
  const settle = () => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10));
  const send = async (emails: string[], id = videoId, who = editor) => {
    await who.mutation(api.videoReviews.send, {
      videoId: id,
      reviewers: emails.map((email) => ({ email, name: email.split("@")[0] })),
    });
    await settle();
  };
  const tokenFor = (email: string) =>
    /\/share\/(\w+)/.exec(
      mails.filter((mail) => mail.to[0] === email && mail.text.includes("/share/")).at(-1)!.text,
    )![1];
  const open = async (token: string) => {
    const { grantToken } = await t.mutation(api.shareLinks.issueAccessGrant, { token });
    return grantToken!;
  };
  const list = (id = videoId) => editor.query(api.videoReviews.list, { videoId: id });
  const status = async (id: Id<"videos"> = videoId) =>
    (await t.run((ctx) => ctx.db.get(id)))!.workflowStatus;
  /** A newer version on top of the first. */
  const addVersion = async (fields: object = {}) => {
    const next = await addVideo({ versionStackId: videoId, versionNumber: 2, ...fields });
    await t.run((ctx) =>
      ctx.db.patch(videoId, {
        versionStackId: videoId,
        versionNumber: 1,
        supersededByVideoId: next,
      }),
    );
    return next;
  };
  return {
    ...{ t, teamId, projectId, videoId, as, editor, settle, send, tokenFor, open, list, status },
    addVideo,
    addVersion,
  };
}

test("a client watches, notes, asks for changes, and the team's status follows", async () => {
  const s = await setup();
  await s.send(["Leo@example.test"]);
  expect(mails[0]).toMatchObject({ to: ["leo@example.test"], reply_to: "editor@example.test" });
  const grantToken = await s.open(s.tokenFor("leo@example.test"));
  const decide = (outcome: "approved" | "changes_requested", note?: string) =>
    s.t.mutation(api.videoReviews.decide, { grantToken, outcome, note });
  await expect(decide("changes_requested")).rejects.toThrow("Say what should change");

  await s.t.mutation(api.comments.createForShareGrant, {
    grantToken,
    text: "Too fast",
    timestampSeconds: 3,
    drawing: [box],
  });
  // A new day gives a new grant, and it is still the same person.
  const second = await s.open(s.tokenFor("leo@example.test"));
  expect(await s.t.query(api.videoReviews.forGrant, { grantToken: second })).toMatchObject({
    email: "leo@example.test",
    name: "Leo",
    noteCount: 1,
    isNewest: true,
  });
  await decide("changes_requested");
  await s.settle();
  expect(await s.status()).toBe("rework");
  expect(mails.at(-1)).toMatchObject({ to: ["editor@example.test"] });
  expect(mails.at(-1)!.text).toContain("Open the video");
  await decide("changes_requested"); // Sent twice.
  await expect(decide("approved")).rejects.toThrow("already answered");
  const [comment] = await s.editor.query(api.comments.getThreaded, { videoId: s.videoId });
  expect(comment).toMatchObject({ userName: "Leo", isGuest: true });
  expect(await s.editor.query(api.drawings.get, { drawingId: comment.drawingId! })).toMatchObject({
    strokes: [box],
  });
});

test("members never see a personal link, and can't change it as a normal one", async () => {
  const s = await setup();
  await s.send(["leo@example.test"]);
  const token = s.tokenFor("leo@example.test");
  const links = await s.editor.query(api.shareLinks.list, { videoId: s.videoId });
  expect(links).toEqual([]);
  expect(JSON.stringify(await s.list())).not.toContain(token);
  const linkId = (await s.t.run((ctx) => ctx.db.query("shareLinks").first()))!._id;
  await expect(s.editor.mutation(api.shareLinks.remove, { linkId })).rejects.toThrow("not found");
  await expect(
    s.editor.mutation(api.shareLinks.update, { linkId, allowDownload: true }),
  ).rejects.toThrow("not found");
});

test("who may send, and when", async () => {
  const s = await setup();
  await expect(s.send(["a@b.co"], s.videoId, s.as("viewer"))).rejects.toThrow("Requires member");
  const uploading = await s.addVideo({ status: "uploading" });
  await expect(s.send(["a@b.co"], uploading)).rejects.toThrow("isn't ready");
  await s.send(["leo@example.test"]);
  await expect(s.send(["leo@example.test"])).rejects.toThrow("already has this version");
  await s.addVersion();
  await expect(s.send(["mia@example.test"])).rejects.toThrow("newer version");
});

test.each(["uploading", "failed"])(
  "a newer cut that is %s doesn't close this one",
  async (status) => {
    const s = await setup();
    await s.send(["leo@example.test"]);
    const grantToken = await s.open(s.tokenFor("leo@example.test"));
    const next = await s.addVersion({ status });
    await s.t.mutation(api.videoReviews.decide, { grantToken, outcome: "approved" });
    expect(await s.status()).toBe("done");
    await s.t.run((ctx) => ctx.db.patch(next, { status: "ready" }));
    expect(await s.t.query(api.videoReviews.forGrant, { grantToken })).toMatchObject({
      isNewest: false,
    });
  },
);

test("an older cut can't be answered once the next one is ready", async () => {
  const s = await setup();
  await s.send(["leo@example.test"]);
  const grantToken = await s.open(s.tokenFor("leo@example.test"));
  const next = await s.addVersion();
  await expect(
    s.t.mutation(api.videoReviews.decide, { grantToken, outcome: "approved" }),
  ).rejects.toThrow("newer version");
  expect((await s.list(next)).previous).toEqual([{ name: "leo", email: "leo@example.test" }]);
});

test("approval needs everyone; ending access keeps answers and drops open requests", async () => {
  const s = await setup();
  await s.send(["leo@example.test", "mia@example.test"]);
  const grants = {
    leo: await s.open(s.tokenFor("leo@example.test")),
    mia: await s.open(s.tokenFor("mia@example.test")),
  };
  await s.t.mutation(api.videoReviews.decide, { grantToken: grants.leo, outcome: "approved" });
  expect(await s.status()).toBe("review");
  const byEmail = async (email: string) =>
    (await s.list()).reviews.find((review) => review.email === email)!;
  await s.editor.mutation(api.videoReviews.cancel, {
    reviewId: (await byEmail("mia@example.test")).requestId,
  });
  expect(await s.status()).toBe("done");
  await expect(
    s.t.mutation(api.videoReviews.decide, {
      grantToken: grants.mia,
      outcome: "changes_requested",
      note: "No",
    }),
  ).rejects.toThrow("has ended");

  await s.editor.mutation(api.videoReviews.cancel, {
    reviewId: (await byEmail("leo@example.test")).requestId,
  });
  expect(await s.list()).toMatchObject({ status: "approved", reviews: [{ removed: true }] });
  // Asked again: the new question replaces the old answer.
  await s.send(["leo@example.test"]);
  expect(await s.list()).toMatchObject({ status: "in_review", reviews: [{ removed: false }] });
});

test("asking one more person doesn't hide a request for changes", async () => {
  const s = await setup();
  await s.send(["leo@example.test"]);
  await s.t.mutation(api.videoReviews.decide, {
    grantToken: await s.open(s.tokenFor("leo@example.test")),
    outcome: "changes_requested",
    note: "Shorter",
  });
  await s.send(["mia@example.test"]);
  expect(await s.status()).toBe("rework");
});

test("an ended link can be renewed by its person, and resending extends it", async () => {
  const s = await setup();
  await s.send(["leo@example.test"]);
  const token = s.tokenFor("leo@example.test");
  vi.setSystemTime(Date.now() + 61 * DAY);
  expect(await s.t.query(api.shareLinks.getByToken, { token })).toEqual({
    status: "expired",
    renewTo: "leo@example.test",
  });
  expect(await s.t.mutation(api.videoReviews.renew, { token })).toBe(true);
  await s.settle();
  expect(mails.at(-1)!.to).toEqual(["leo@example.test"]);
  // The new link works. The old one, which may have been forwarded, stays dead.
  const renewed = s.tokenFor("leo@example.test");
  expect(renewed).not.toBe(token);
  expect(await s.t.query(api.shareLinks.getByToken, { token: renewed })).toEqual({ status: "ok" });
  expect(await s.t.query(api.shareLinks.getByToken, { token })).toMatchObject({
    status: "expired",
  });
  expect(await s.t.mutation(api.shareLinks.issueAccessGrant, { token })).toEqual({
    ok: false,
    grantToken: null,
  });
  await s.t.mutation(api.videoReviews.decide, {
    grantToken: await s.open(renewed),
    outcome: "approved",
  });
  expect(await s.list()).toMatchObject({ status: "approved", reviews: [{ removed: false }] });
  await s.editor.mutation(api.videoReviews.cancel, {
    reviewId: (await s.list()).reviews[0].requestId,
  });
  expect(await s.t.query(api.shareLinks.getByToken, { token })).toEqual({ status: "expired" });
  expect(await s.t.mutation(api.videoReviews.renew, { token })).toBe(false);
  // Ordinary links can't be renewed by whoever holds them.
  const { token: plain } = await s.editor.mutation(api.shareLinks.create, {
    videoId: s.videoId,
    expiresInDays: 1,
  });
  vi.setSystemTime(Date.now() + 2 * DAY);
  expect(await s.t.query(api.shareLinks.getByToken, { token: plain })).toEqual({
    status: "expired",
  });
  expect(await s.t.mutation(api.videoReviews.renew, { token: plain })).toBe(false);
});

test("a failed email shows, and is sent again on request", async () => {
  const s = await setup();
  mailOk = false;
  await s.send(["leo@example.test"]);
  const [review] = (await s.list()).reviews;
  expect(review.delivery).toBe("failed");
  mailOk = true;
  await s.editor.mutation(api.videoReviews.resend, { reviewId: review.requestId });
  await s.settle();
  expect((await s.list()).reviews[0].delivery).toBe("sent");
});

test("an email given up on is never sent late", async () => {
  const s = await setup();
  await s.send(["leo@example.test"]);
  const reviewId = (await s.list()).reviews[0].requestId;
  await s.t.run((ctx) => ctx.db.patch(reviewId, { deliveryState: "failed", deliveryAt: 7 }));
  const sent = mails.length;
  await s.t.action(internal.videoReviews.deliver, { reviewId, queuedAt: 7 });
  expect(mails).toHaveLength(sent);
});

test("drawings are checked, private to who can read the note, and deleted with it", async () => {
  const s = await setup();
  const create = (drawing: object[]) =>
    s.editor.mutation(api.comments.create, {
      videoId: s.videoId,
      text: "Here",
      timestampSeconds: 1,
      drawing: drawing as (typeof box)[],
    });
  await expect(create([{ ...box, points: [0, 0, 2, 1] }])).rejects.toThrow("couldn't be read");
  await expect(create([{ ...box, points: [0, 0, 1] }])).rejects.toThrow("couldn't be read");
  await expect(create(Array.from({ length: 41 }, () => box))).rejects.toThrow("too detailed");
  const commentId = await create([box]);
  const drawingId = (await s.t.run((ctx) => ctx.db.get(commentId)))!.drawingId!;

  const other = await s.addVideo();
  await s.send(["leo@example.test"], other);
  const grantToken = await s.open(s.tokenFor("leo@example.test"));
  expect(await s.t.query(api.drawings.get, { drawingId, grantToken })).toBeNull();
  expect(await s.t.query(api.drawings.get, { drawingId, publicId: "nope" })).toBeNull();
  await expect(s.t.query(api.drawings.get, { drawingId })).rejects.toThrow();
  await s.editor.mutation(api.comments.remove, { commentId });
  expect(await s.editor.query(api.drawings.get, { drawingId })).toBeNull();
});

test("deleting a video leaves no reviews, links or drawings", async () => {
  const s = await setup();
  await s.send(["leo@example.test", "mia@example.test"]);
  await s.editor.mutation(api.comments.create, {
    videoId: s.videoId,
    text: "Here",
    timestampSeconds: 1,
    drawing: [box],
  });
  const [first] = (await s.list()).reviews;
  await s.editor.mutation(api.videoReviews.cancel, { reviewId: first.requestId });
  await s.as("owner").mutation(api.videos.remove, { videoId: s.videoId });
  await s.settle();
  const left = await s.t.run(async (ctx) => [
    ...(await ctx.db.query("videoReviews").collect()),
    ...(await ctx.db.query("shareLinks").collect()),
    ...(await ctx.db.query("shareAccessGrants").collect()),
    ...(await ctx.db.query("drawings").collect()),
    ...(await ctx.db.query("comments").collect()),
  ]);
  expect(left).toEqual([]);
});
