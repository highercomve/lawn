/// <reference types="vite/client" />

import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { countTeamStorageBytes } from "./billingHelpers";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
type Mail = { to: string[]; reply_to?: string; subject: string; text: string; html: string };
let mails: Mail[] = [];
let mailStatus = 200;

beforeEach(() => {
  mails = [];
  mailStatus = 200;
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2027, 0, 5));
  vi.stubEnv("RESEND_API_KEY", "test");
  vi.stubEnv("EMAIL_FROM", "Cutroom <support@example.test>");
  vi.stubEnv("APP_ORIGIN", "https://app.example.test");
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    if (mailStatus === 0) throw new Error("network down");
    mails.push(JSON.parse(init.body) as Mail);
    return new Response(JSON.stringify(mailStatus === 200 ? { id: "mail" } : { message: "no" }), {
      status: mailStatus,
    });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0];

const scene = (n: number, picture = `Picture ${n}`, sound = `Sound ${n}`) => ({
  id: `scene-000${n}`,
  picture,
  sound,
});

async function setup() {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  const ids = await t.run(async (ctx) => {
    const teamId = await ctx.db.insert("teams", {
      name: "Northlight",
      slug: "northlight",
      ownerClerkId: "owner",
      plan: "basic",
      compPlan: "pro",
    });
    for (const [userClerkId, role] of [
      ["owner", "owner"],
      ["writer", "member"],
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
    await ctx.db.insert("teamStorage", { teamId, usedBytes: 0 });
    return { teamId, projectId: await ctx.db.insert("projects", { teamId, name: "Spring" }) };
  });
  const as = (subject: string) =>
    t.withIdentity({ subject, name: subject, email: `${subject}@example.test` });
  const writer = as("writer");
  const scriptId = await writer.mutation(api.scripts.create, {
    projectId: ids.projectId,
    title: "  Cafe   Norte ",
    firstSceneId: "scene-0001",
  });
  const settle = () => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(10));
  const save = async (scenes: ReturnType<typeof scene>[]) => {
    const script = await writer.query(api.scripts.get, { scriptId });
    return await writer.mutation(api.scripts.save, {
      scriptId,
      baseRevision: script!.draftRevision,
      title: script!.title,
      scenes,
    });
  };
  const send = async (...emails: string[]) => {
    const script = await writer.query(api.scripts.get, { scriptId });
    const result = await writer.mutation(api.scriptSending.send, {
      scriptId,
      draftRevision: script!.draftRevision,
      expectedLatestVersion: script!.latestVersion,
      reviewers: emails.map((email) => ({ email })),
    });
    await settle();
    return result;
  };
  const tokenFor = (email: string) => {
    const mail = mails
      .filter(({ to, text }) => to[0] === email && text.includes("/review/"))
      .at(-1);
    return /\/review\/([A-Za-z0-9_-]{43})/.exec(mail!.text)![1];
  };
  return { t, ...ids, as, writer, scriptId, settle, save, send, tokenFor };
}

async function opened(s: Awaited<ReturnType<typeof setup>>, token: string, version?: number) {
  const review = await s.t.query(api.scriptReview.open, { token, version });
  if (review.status !== "ok") throw new Error(review.status);
  return review;
}

test("write, send, ask for changes, answer, send again, approve", async () => {
  const s = await setup();
  await s.save([scene(1), scene(2)]);
  expect(await s.send("Leo@Example.test")).toEqual({ number: 1 });
  expect(mails[0]).toMatchObject({ to: ["leo@example.test"], reply_to: "writer@example.test" });

  const token = s.tokenFor("leo@example.test");
  const first = await opened(s, token);
  expect(first).toMatchObject({ number: 1, title: "Cafe Norte", isLatest: true, base: null });
  const noteId = await s.t.mutation(api.scriptReview.addNote, {
    token,
    versionNumber: 1,
    sceneId: "scene-0002",
    text: " Warmer, please ",
  });
  await s.t.mutation(api.scriptReview.decide, {
    token,
    versionNumber: 1,
    outcome: "changes_requested",
  });
  await s.settle();
  expect(mails.at(-1)).toMatchObject({ to: ["writer@example.test"] });
  expect(mails.at(-1)!.subject).toContain("asked for changes");

  const [note] = await s.writer.query(api.scriptNotes.list, { scriptId: s.scriptId });
  expect(note).toMatchObject({ text: "Warmer, please", sceneId: "scene-0002", isTeam: false });
  await s.writer.mutation(api.scriptNotes.add, {
    scriptId: s.scriptId,
    versionNumber: 1,
    parentId: noteId,
    text: "Done",
  });
  await s.writer.mutation(api.scriptNotes.setResolved, { noteId, resolved: true });
  await s.save([scene(1), scene(2, "Picture 2", "A warmer line")]);
  await s.send("leo@example.test");

  // The first link keeps working and shows the new version, compared with the answered one.
  const second = await opened(s, token);
  expect(second).toMatchObject({ number: 2, decision: null, versions: [2, 1] });
  expect(second.base).toMatchObject({ number: 1 });
  expect(second.base!.scenes[1].sound).toBe("Sound 2");
  expect(second.notes).toHaveLength(2);
  await s.t.mutation(api.scriptReview.decide, { token, versionNumber: 2, outcome: "approved" });
  const script = await s.writer.query(api.scripts.get, { scriptId: s.scriptId });
  expect(script!.versions.map(({ status }) => status)).toEqual(["approved", "changes_requested"]);
  expect(script!.editedSinceSent).toBe(false);
});

test("a save based on an older draft is refused and changes nothing", async () => {
  const s = await setup();
  const args = { scriptId: s.scriptId, baseRevision: 1, title: "A" };
  expect(await s.writer.mutation(api.scripts.save, { ...args, scenes: [scene(1)] })).toEqual({
    ok: true,
    revision: 2,
  });
  expect(
    await s.as("owner").mutation(api.scripts.save, { ...args, title: "B", scenes: [scene(2)] }),
  ).toEqual({ ok: false, updatedByName: "writer" });
  const script = await s.writer.query(api.scripts.get, { scriptId: s.scriptId });
  expect(script).toMatchObject({ title: "A", scenes: [scene(1)] });
});

test("viewers and outsiders can't write, send or delete", async () => {
  const s = await setup();
  const viewer = s.as("viewer");
  expect(await viewer.query(api.scripts.list, { projectId: s.projectId })).toHaveLength(1);
  await expect(
    viewer.mutation(api.scripts.save, {
      scriptId: s.scriptId,
      baseRevision: 1,
      title: "x",
      scenes: [scene(1)],
    }),
  ).rejects.toThrow("Requires member");
  await expect(
    viewer.mutation(api.scriptSending.send, {
      scriptId: s.scriptId,
      draftRevision: 1,
      expectedLatestVersion: 0,
      reviewers: [{ email: "a@b.co" }],
    }),
  ).rejects.toThrow("Requires member");
  await expect(s.writer.mutation(api.scripts.remove, { scriptId: s.scriptId })).rejects.toThrow(
    "Requires admin",
  );
  await expect(s.as("stranger").query(api.scripts.get, { scriptId: s.scriptId })).rejects.toThrow(
    "Not a team member",
  );
  await expect(s.t.query(api.scripts.get, { scriptId: s.scriptId })).rejects.toThrow();
});

test("a second click can't send the same version twice", async () => {
  const s = await setup();
  await s.save([scene(1)]);
  const args = {
    scriptId: s.scriptId,
    draftRevision: 2,
    expectedLatestVersion: 0,
    reviewers: [{ email: "leo@example.test" }],
  };
  await s.writer.mutation(api.scriptSending.send, args);
  await expect(s.writer.mutation(api.scriptSending.send, args)).rejects.toThrow("changed");
  await s.settle();
  expect(mails).toHaveLength(1);
});

test("empty scripts, bad addresses and missing email setup are refused before freezing", async () => {
  const s = await setup();
  await expect(s.send("leo@example.test")).rejects.toThrow("Write at least one scene");
  await s.save([scene(1)]);
  await expect(s.send("leo")).rejects.toThrow("isn't an email address");
  await expect(s.send()).rejects.toThrow("Add at least one");
  vi.stubEnv("RESEND_API_KEY", "");
  await expect(s.send("leo@example.test")).rejects.toThrow("Email isn't set up");
  const script = await s.writer.query(api.scripts.get, { scriptId: s.scriptId });
  expect(script!.latestVersion).toBe(0);
});

test("the client never receives the draft or anyone else's address", async () => {
  const s = await setup();
  await s.save([scene(1)]);
  await s.send("leo@example.test", "mia@example.test");
  await s.t.mutation(api.scriptReview.addNote, {
    token: s.tokenFor("mia@example.test"),
    versionNumber: 1,
    text: "From Mia",
  });
  await s.save([scene(1, "UNSENT SECRET")]);
  const seen = JSON.stringify(await opened(s, s.tokenFor("leo@example.test")));
  expect(seen).toContain("From Mia");
  expect(seen).not.toContain("UNSENT SECRET");
  expect(seen).not.toContain("mia@example.test");
  expect(seen).not.toContain("writer@example.test");
});

test("approval needs everyone; one request for changes is enough", async () => {
  const s = await setup();
  await s.save([scene(1)]);
  await s.send("leo@example.test", "mia@example.test");
  const status = async () =>
    (await s.writer.query(api.scripts.list, { projectId: s.projectId }))[0].status;
  const decide = (email: string, outcome: "approved" | "changes_requested", note?: string) =>
    s.t.mutation(api.scriptReview.decide, {
      token: s.tokenFor(email),
      versionNumber: 1,
      outcome,
      note,
    });
  await decide("leo@example.test", "approved");
  expect(await status()).toBe("in_review");
  await expect(decide("mia@example.test", "changes_requested")).rejects.toThrow("Say what");
  await decide("mia@example.test", "changes_requested", "Shorter");
  expect(await status()).toBe("changes_requested");
  await expect(decide("mia@example.test", "approved")).rejects.toThrow("already answered");
});

test("someone left out of a newer version can't see it or answer the old one", async () => {
  const s = await setup();
  await s.save([scene(1)]);
  await s.send("leo@example.test", "mia@example.test");
  await s.save([scene(1, "Second")]);
  await s.send("leo@example.test");
  await s.save([scene(1, "Third")]);
  await s.send("leo@example.test", "mia@example.test");
  const mia = await opened(s, s.tokenFor("mia@example.test"));
  expect(mia).toMatchObject({ number: 3, versions: [3, 1] });
  expect(mia.base).toMatchObject({ number: 1 });
  expect(JSON.stringify(mia)).not.toContain("Second");

  await s.save([scene(1, "Fourth")]);
  await s.send("leo@example.test");
  const token = s.tokenFor("mia@example.test");
  expect(await opened(s, token)).toMatchObject({ number: 3, isLatest: false });
  for (const versionNumber of [3, 4]) {
    await expect(
      s.t.mutation(api.scriptReview.decide, { token, versionNumber, outcome: "approved" }),
    ).rejects.toThrow();
  }
  await expect(
    s.t.mutation(api.scriptReview.addNote, { token, versionNumber: 4, text: "hi" }),
  ).rejects.toThrow("isn't part of this review");
});

test("removing a reviewer ends every link, also one whose email is still waiting", async () => {
  const s = await setup();
  await s.save([scene(1)]);
  await s.send("leo@example.test");
  const old = s.tokenFor("leo@example.test");
  const script = await s.writer.query(api.scripts.get, { scriptId: s.scriptId });
  const [{ requestId, reviewerId }] = script!.versions[0].reviewers;
  await s.writer.mutation(api.scriptSending.resend, { requestId });
  await s.writer.mutation(api.scriptSending.removeReviewer, { reviewerId });
  await s.settle();
  expect(mails).toHaveLength(1);
  expect(await s.t.query(api.scriptReview.open, { token: old })).toEqual({ status: "missing" });
  const list = await s.writer.query(api.scripts.list, { projectId: s.projectId });
  expect(list[0].status).toBe("no_reviewers");

  await s.save([scene(1, "Again")]);
  await s.send("leo@example.test");
  expect(await s.t.query(api.scriptReview.open, { token: old })).toEqual({ status: "missing" });
  expect(await opened(s, s.tokenFor("leo@example.test"))).toMatchObject({ versions: [2] });
});

test("an ended link can only ask for a new email to its own address", async () => {
  const s = await setup();
  await s.save([scene(1)]);
  await s.send("leo@example.test");
  const token = s.tokenFor("leo@example.test");
  vi.setSystemTime(Date.now() + 61 * 24 * 60 * 60 * 1000);
  expect(await s.t.query(api.scriptReview.open, { token })).toEqual({
    status: "expired",
    email: "leo@example.test",
  });
  await expect(
    s.t.mutation(api.scriptReview.decide, { token, versionNumber: 1, outcome: "approved" }),
  ).rejects.toThrow("has ended");
  await s.t.mutation(api.scriptReview.renew, { token });
  await s.settle();
  expect(mails.at(-1)!.to).toEqual(["leo@example.test"]);
  expect(await opened(s, s.tokenFor("leo@example.test"))).toMatchObject({ number: 1 });
  for (let i = 0; i < 2; i++) {
    expect(await s.t.mutation(api.scriptReview.renew, { token })).toBe(true);
  }
  vi.stubEnv("RESEND_API_KEY", "");
  await expect(s.t.mutation(api.scriptReview.renew, { token })).rejects.toThrow("can't send email");
  vi.stubEnv("RESEND_API_KEY", "test");
  await expect(s.t.mutation(api.scriptReview.renew, { token })).rejects.toThrow("already sent");
  expect(await s.t.query(api.scriptReview.open, { token: "x".repeat(43) })).toEqual({
    status: "missing",
  });
});

test.each([500, 0])("a failed email is shown and can be sent again (%i)", async (status) => {
  const s = await setup();
  await s.save([scene(1)]);
  mailStatus = status;
  await s.send("leo@example.test");
  const reviewer = async () =>
    (await s.writer.query(api.scripts.get, { scriptId: s.scriptId }))!.versions[0].reviewers[0];
  expect((await reviewer()).delivery).toBe("failed");
  mailStatus = 200;
  await s.writer.mutation(api.scriptSending.resend, { requestId: (await reviewer()).requestId });
  await s.settle();
  expect((await reviewer()).delivery).toBe("sent");
});

test("a late answer from a replaced email changes nothing", async () => {
  const s = await setup();
  await s.save([scene(1)]);
  await s.send("leo@example.test");
  const script = await s.writer.query(api.scripts.get, { scriptId: s.scriptId });
  const { requestId } = script!.versions[0].reviewers[0];
  const request = async () => (await s.t.run((ctx) => ctx.db.get(requestId)))!;
  const first = (await request()).deliveryAt;
  await s.writer.mutation(api.scriptSending.resend, { requestId });
  await expect(s.writer.mutation(api.scriptSending.resend, { requestId })).rejects.toThrow(
    "already on its way",
  );
  await s.t.mutation(internal.scriptSending.recordDelivery, {
    requestId,
    queuedAt: first,
    state: "failed",
  });
  expect((await request()).deliveryState).toBe("queued");
  await s.settle();
  expect((await request()).deliveryState).toBe("sent");
});

test("an email whose action is lost ends as failed, and a storyboard needs no words", async () => {
  const s = await setup();
  const { frameId } = await s.writer.action(api.scripts.addPicture, {
    scriptId: s.scriptId,
    picture: new Uint8Array(JPEG).buffer,
  });
  await s.save([{ ...scene(1, "", ""), frameId } as ReturnType<typeof scene>]);
  await s.send("leo@example.test");
  const script = await s.writer.query(api.scripts.get, { scriptId: s.scriptId });
  const { requestId } = script!.versions[0].reviewers[0];
  const delivery = async () => (await s.t.run((ctx) => ctx.db.get(requestId)))!.deliveryState;
  const queuedAt = 1;
  await s.t.run((ctx) => ctx.db.patch(requestId, { deliveryState: "queued", deliveryAt: 2 }));
  await s.t.mutation(internal.scriptSending.giveUpDelivery, { requestId, queuedAt });
  expect(await delivery()).toBe("queued"); // Queued again since: not this one's business.
  await s.t.mutation(internal.scriptSending.giveUpDelivery, { requestId, queuedAt: 2 });
  expect(await delivery()).toBe("failed");
});

test("a cut keeps its script version through new cuts, and knows when the script moved on", async () => {
  const s = await setup();
  const addVideo = (fields: object = {}) =>
    s.t.run((ctx) =>
      ctx.db.insert("videos", {
        projectId: s.projectId,
        uploadedByClerkId: "writer",
        uploaderName: "Writer",
        title: "First cut",
        visibility: "private",
        publicId: crypto.randomUUID(),
        status: "ready",
        workflowStatus: "review",
        ...fields,
      }),
    );
  const first = await addVideo();
  const link = (who = s.writer, versionNumber = 1, videoId = first) =>
    who.mutation(api.scriptCuts.link, { scriptId: s.scriptId, videoId, versionNumber });
  await expect(link()).rejects.toThrow("Send the script");
  await s.save([scene(1)]);
  await s.send("leo@example.test");
  await expect(link(s.as("viewer"))).rejects.toThrow("Requires member");
  const elsewhere = await s.t.run((ctx) =>
    ctx.db.insert("projects", { teamId: s.teamId, name: "Other" }),
  );
  const foreign = await addVideo({ projectId: elsewhere });
  await expect(link(s.writer, 1, foreign)).rejects.toThrow("same project");
  await link();

  const second = await addVideo({ versionStackId: first, versionNumber: 2, title: "Second cut" });
  await s.t.run((ctx) =>
    ctx.db.patch(first, { versionStackId: first, versionNumber: 1, supersededByVideoId: second }),
  );
  await s.save([scene(1, "Changed")]);
  await s.send("leo@example.test");
  expect(await s.as("viewer").query(api.scriptCuts.forVideo, { videoId: second })).toMatchObject({
    scriptVersion: 1,
    latestVersion: 2,
  });
  const cuts = () => s.writer.query(api.scriptCuts.list, { scriptId: s.scriptId });
  expect(await cuts()).toMatchObject([{ title: "Second cut", cutNumber: 2, scriptVersion: 1 }]);
  await link(s.writer, 2, second);
  expect(await cuts()).toMatchObject([{ scriptVersion: 2 }]);
  const other = await s.writer.mutation(api.scripts.create, {
    projectId: s.projectId,
    title: "Other",
    firstSceneId: "scene-0001",
  });
  await s.t.run(async (ctx) => {
    const version = await ctx.db.query("scriptVersions").first();
    await ctx.db.insert("scriptVersions", {
      scriptId: other,
      number: 1,
      title: "Other",
      bodyId: version!.bodyId,
      sentByClerkId: "writer",
      sentByName: "writer",
      sentByEmail: "",
      sentAt: 0,
    });
  });
  await expect(
    s.writer.mutation(api.scriptCuts.link, { scriptId: other, videoId: second, versionNumber: 1 }),
  ).rejects.toThrow("already follows");
  await s.writer.mutation(api.scriptCuts.unlink, { videoId: second });
  expect(await cuts()).toEqual([]);
  await link();
  await s.t.run(async (ctx) => {
    await ctx.db.delete(first);
    await ctx.db.delete(second);
  });
  expect(await cuts()).toEqual([]);

  // Links to deleted cuts don't use up the limit.
  await s.t.run(async (ctx) => {
    for (let i = 0; i < 49; i++) {
      await ctx.db.insert("scriptCuts", {
        scriptId: s.scriptId,
        stackId: first,
        versionNumber: 1,
      });
    }
  });
  await link(s.writer, 2, await addVideo({ title: "Third cut" }));
  expect(await cuts()).toMatchObject([{ title: "Third cut" }]);
});

test("a client can draw on the storyboard picture they were sent", async () => {
  const s = await setup();
  const { frameId } = await s.writer.action(api.scripts.addPicture, {
    scriptId: s.scriptId,
    picture: new Uint8Array(JPEG).buffer,
  });
  await s.save([{ ...scene(1), frameId, seconds: 7 } as ReturnType<typeof scene>, scene(2)]);
  await s.send("leo@example.test", "mia@example.test");
  const token = s.tokenFor("leo@example.test");
  const drawing = [{ tool: "arrow" as const, color: "red" as const, points: [0, 0, 1, 1] }];
  const add = (sceneId: string) =>
    s.t.mutation(api.scriptReview.addNote, {
      token,
      versionNumber: 1,
      sceneId,
      text: "x",
      drawing,
    });
  await expect(add("scene-0002")).rejects.toThrow("no picture");
  await add("scene-0001");
  const drawingId = (await opened(s, token)).notes[0].drawingId!;
  const read = (reviewToken?: string) => s.t.query(api.drawings.get, { drawingId, reviewToken });
  expect(await read(token)).toMatchObject({ strokes: drawing, pictureUrl: expect.any(String) });
  expect(await read("x".repeat(43))).toBeNull();
  await expect(read()).rejects.toThrow();
  // Someone only asked about another version can't read it.
  await s.save([scene(1, "New")]);
  await s.send("zoe@example.test");
  expect(await read(s.tokenFor("zoe@example.test"))).toBeNull();
  await expect(s.save([{ ...scene(1), seconds: 0 } as ReturnType<typeof scene>])).rejects.toThrow(
    "1 to 120",
  );
  await s.as("owner").mutation(api.scripts.remove, { scriptId: s.scriptId });
  await s.settle();
  expect(await s.t.run((ctx) => ctx.db.query("drawings").collect())).toEqual([]);
});

test("notes stay inside their script, scene and version", async () => {
  const s = await setup();
  await s.save([scene(1)]);
  await s.send("leo@example.test");
  const token = s.tokenFor("leo@example.test");
  const add = (extra: object) =>
    s.t.mutation(api.scriptReview.addNote, { token, versionNumber: 1, text: "hi", ...extra });
  await expect(add({ sceneId: "scene-0009" })).rejects.toThrow("isn't in this version");
  await expect(add({ text: "  " })).rejects.toThrow("Write a note");
  const foreign = await s.t.run(async (ctx) => {
    const script = (await ctx.db.get(s.scriptId))!;
    const other = await ctx.db.insert("scripts", {
      projectId: script.projectId,
      teamId: script.teamId,
      title: "Other",
      draftBodyId: script.draftBodyId,
      draftRevision: 1,
      sceneCount: 1,
      pictureBytes: 0,
      updatedAt: 0,
      updatedByName: "x",
      latestVersion: 1,
      sentRevision: 1,
    });
    return await ctx.db.insert("scriptNotes", {
      scriptId: other,
      versionNumber: 1,
      authorName: "x",
      text: "x",
    });
  });
  await expect(add({ parentId: foreign })).rejects.toThrow("no longer exists");
});

test("pictures count as storage and go away with the project, with everything else", async () => {
  const s = await setup();
  const add = (picture: number[], who = s.writer) =>
    who.action(api.scripts.addPicture, {
      scriptId: s.scriptId,
      picture: new Uint8Array(picture).buffer,
    });
  await expect(add([0x3c, 0x73, 0x76, 0x67])).rejects.toThrow("JPEG, PNG or WebP");
  await expect(add(JPEG, s.as("viewer"))).rejects.toThrow("Requires member");
  await s.t.run(async (ctx) => {
    const storage = (await ctx.db.query("teamStorage").unique())!;
    await ctx.db.patch(storage._id, { usedBytes: Number.MAX_SAFE_INTEGER });
  });
  await expect(add(JPEG)).rejects.toThrow("Storage limit");
  expect(await s.t.run((ctx) => ctx.db.system.query("_storage").collect())).toEqual([]);
  await s.t.run(async (ctx) => {
    const storage = (await ctx.db.query("teamStorage").unique())!;
    await ctx.db.patch(storage._id, { usedBytes: 0 });
  });
  const { frameId } = await add(JPEG);
  const { storageId } = (await s.t.run((ctx) => ctx.db.get(frameId)))!;
  const used = () =>
    s.t.run(async (ctx) => [
      (await ctx.db.query("teamStorage").unique())!.usedBytes,
      await countTeamStorageBytes(ctx, s.teamId),
    ]);
  expect(await used()).toEqual([5, 5]);

  await s.save([{ ...scene(1), frameId } as ReturnType<typeof scene>]);
  await s.send("leo@example.test");
  const token = s.tokenFor("leo@example.test");
  expect(Object.keys((await opened(s, token)).frames)).toEqual([frameId]);
  await s.t.mutation(api.scriptReview.addNote, { token, versionNumber: 1, text: "Nice" });
  for (let i = 0; i < 20; i++) {
    await s.save([scene(1, `Draft ${i}`)]);
    await s.send("leo@example.test");
  }
  await s.as("owner").mutation(api.projects.remove, { projectId: s.projectId });
  expect(await s.t.query(api.scriptReview.open, { token })).toEqual({ status: "missing" });
  await s.settle();
  const left = await s.t.run(async (ctx) => [
    ...(await ctx.db.query("projects").collect()),
    ...(await ctx.db.query("scripts").collect()),
    ...(await ctx.db.query("scriptBodies").collect()),
    ...(await ctx.db.query("scriptVersions").collect()),
    ...(await ctx.db.query("scriptRequests").collect()),
    ...(await ctx.db.query("scriptReviewers").collect()),
    ...(await ctx.db.query("scriptReviewLinks").collect()),
    ...(await ctx.db.query("scriptNotes").collect()),
    ...(await ctx.db.query("scriptFrames").collect()),
  ]);
  expect(left).toEqual([]);
  expect(await s.t.run((ctx) => ctx.db.system.get(storageId))).toBeNull();
  expect((await used())[0]).toBe(0);
});

test("stored pictures no script took are cleared after a day, pictures in use are not", async () => {
  const s = await setup();
  const { frameId } = await s.writer.action(api.scripts.addPicture, {
    scriptId: s.scriptId,
    picture: new Uint8Array(JPEG).buffer,
  });
  const used = (await s.t.run((ctx) => ctx.db.get(frameId)))!.storageId;
  const unused = await s.t.run(
    (ctx) => ctx.storage.store(new Blob(["1"], { type: "image/png" })) as Promise<Id<"_storage">>,
  );
  await s.t.mutation(internal.scriptDeletion.sweepUnusedPictures, {});
  const exists = (id: Id<"_storage">) => s.t.run(async (ctx) => !!(await ctx.db.system.get(id)));
  expect([await exists(used), await exists(unused)]).toEqual([true, true]);
  vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
  await s.t.mutation(internal.scriptDeletion.sweepUnusedPictures, {});
  expect([await exists(used), await exists(unused)]).toEqual([true, false]);
});
