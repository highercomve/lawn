/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import {
  DAY,
  HOUR,
  dueEmail,
  stuckState,
  teamStage,
  type PersonForEmail,
  type TeamMilestones,
} from "./activationRules";

const modules = import.meta.glob("./**/*.ts");
const NOW = Date.parse("2026-12-10T12:00:00Z");

function milestones(overrides: Partial<TeamMilestones> = {}): TeamMilestones {
  return {
    teamId: "t1",
    teamName: "Acme",
    teamSlug: "acme",
    role: "owner",
    createdAt: NOW - 3 * DAY,
    hasPlan: false,
    isComplimentary: false,
    billingStatus: null,
    planEndsAt: null,
    trialEndsAt: null,
    onFreeTrial: false,
    hasPaidSubscription: false,
    everSubscribed: false,
    checkoutStartedAt: null,
    subscribedAt: null,
    firstProjectAt: null,
    firstUploadAt: null,
    firstShareAt: null,
    firstClientCommentAt: null,
    memberCount: 1,
    ...overrides,
  };
}

function person(teams: TeamMilestones[], overrides: Partial<PersonForEmail> = {}): PersonForEmail {
  return {
    signedUpAt: NOW - 3 * DAY,
    optedOut: false,
    isOperator: false,
    teams,
    sentKinds: new Set(),
    // Unless a test says otherwise, every claimed email was delivered.
    deliveredKinds: overrides.sentKinds ?? new Set(),
    lastEmailAt: null,
    ...overrides,
  };
}

const START = NOW - 30 * DAY;

describe("activation rules", () => {
  test("a team's stage is the first step it hasn't done", () => {
    expect(teamStage(milestones())).toBe("no_plan");
    expect(teamStage(milestones({ hasPlan: true, subscribedAt: NOW }))).toBe("no_project");
    const shared = milestones({
      hasPlan: true,
      firstProjectAt: NOW,
      firstUploadAt: NOW,
      firstShareAt: NOW,
    });
    expect(teamStage(shared)).toBe("no_feedback");
    expect(teamStage({ ...shared, firstClientCommentAt: NOW })).toBe("activated");
  });

  test("someone counts as stuck only after the step has taken too long", () => {
    const fresh = milestones({ createdAt: NOW - HOUR });
    expect(stuckState([fresh], NOW - HOUR, NOW)).toBeNull();
    const stale = milestones({ createdAt: NOW - 2 * DAY });
    expect(stuckState([stale], NOW - 2 * DAY, NOW)?.stage).toBe("no_plan");
    expect(stuckState([], NOW - 2 * HOUR, NOW)?.stage).toBe("no_team");
  });

  test("a team with a plan and no upload gets the first-upload email after a day, once", () => {
    const team = milestones({ hasPlan: true, subscribedAt: NOW - 2 * DAY });
    expect(dueEmail(person([team]), NOW, START)?.kind).toBe("first_upload");
    expect(
      dueEmail(person([team], { sentKinds: new Set(["first_upload"]) }), NOW, START),
    ).toBeNull();
    // Too soon.
    const fresh = milestones({ hasPlan: true, subscribedAt: NOW - HOUR });
    expect(dueEmail(person([fresh]), NOW, START)).toBeNull();
    // No plan and no trial (a pre-trial team): nothing to nudge toward.
    expect(dueEmail(person([milestones({ createdAt: NOW - 2 * DAY })]), NOW, START)).toBeNull();
  });

  test("no emails for operators, opted-out people, or signups before the start date", () => {
    const team = milestones({ hasPlan: true, subscribedAt: NOW - 2 * DAY });
    expect(dueEmail(person([team], { isOperator: true }), NOW, START)).toBeNull();
    expect(dueEmail(person([team], { optedOut: true }), NOW, START)).toBeNull();
    expect(dueEmail(person([team], { signedUpAt: START - DAY }), NOW, START)).toBeNull();
  });

  test("two help emails are never sent within the minimum gap", () => {
    const team = milestones({ hasPlan: true, subscribedAt: NOW - 2 * DAY });
    const recent = person([team], { sentKinds: new Set(["first_share"]), lastEmailAt: NOW - HOUR });
    expect(dueEmail(recent, NOW, START)).toBeNull();
    expect(dueEmail({ ...recent, lastEmailAt: NOW - DAY }, NOW, START)?.kind).toBe("first_upload");
  });

  test("a trial or free plan ending within two days gets the trial-ending email first", () => {
    const team = milestones({
      hasPlan: true,
      isComplimentary: true,
      planEndsAt: NOW + 1.5 * DAY,
      subscribedAt: NOW - 5 * DAY,
    });
    const due = dueEmail(person([team]), NOW, START);
    expect(due?.kind).toBe("trial_ending");
    expect(due?.daysLeft).toBe(2);
    // A paid (not trialing) subscription renewing soon isn't a trial ending.
    const paid = { ...team, isComplimentary: false, billingStatus: "active" };
    expect(dueEmail(person([paid]), NOW, START)?.kind).toBe("first_upload");
  });

  test("only teams the person owns decide their emails", () => {
    const invited = milestones({ role: "member", createdAt: NOW - 2 * DAY });
    expect(dueEmail(person([invited]), NOW, START)).toBeNull();
  });
});

describe("activation functions", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function seed(t: ReturnType<typeof convexTest>) {
    return await t.run(async (ctx) => {
      const teamId = await ctx.db.insert("teams", {
        name: "Acme",
        slug: "acme",
        ownerClerkId: "owner",
        plan: "basic",
        compPlan: "basic",
      });
      await ctx.db.insert("teamMembers", {
        teamId,
        userClerkId: "owner",
        userEmail: "owner@example.com",
        userName: "Olga Owner",
        role: "owner",
      });
      const projectId = await ctx.db.insert("projects", { teamId, name: "Spot" });
      const videoId = await ctx.db.insert("videos", {
        projectId,
        uploadedByClerkId: "owner",
        uploaderName: "Olga Owner",
        title: "Cut v1",
        visibility: "public",
        publicId: "pub1",
        status: "ready",
        workflowStatus: "review",
      });
      return { teamId, projectId, videoId };
    });
  }

  test("touch records where a person came from, once", async () => {
    const t = convexTest(schema, modules);
    const owner = t.withIdentity({ subject: "owner", email: "owner@example.com", name: "Olga" });
    await owner.mutation(api.activation.touch, {
      device: "mobile",
      source: { ref: "reddit", landingPath: "/tools/frameio-cost-calculator" },
    });
    await owner.mutation(api.activation.touch, { device: "desktop", source: { ref: "other" } });
    const rows = await t.run((ctx) => ctx.db.query("userActivity").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0].source?.ref).toBe("reddit");
    expect(rows[0].emailToken).toMatch(/^[a-f0-9]{48}$/);
  });

  test("the checklist follows uploads, share links and client comments", async () => {
    const t = convexTest(schema, modules);
    const { teamId, videoId } = await seed(t);
    const owner = t.withIdentity({ subject: "owner", email: "owner@example.com" });

    let list = await owner.query(api.activation.checklist, { teamId });
    expect(list).toMatchObject({ hasPlan: true, hasUpload: true, hasShare: false });

    await t.run(async (ctx) => {
      await ctx.db.insert("shareLinks", {
        videoId,
        token: "tok",
        createdByClerkId: "owner",
        createdByName: "Olga",
        allowDownload: false,
        viewCount: 0,
      });
      // A teammate's comment isn't client feedback; a guest's is.
      await ctx.db.insert("comments", {
        videoId,
        userClerkId: "owner",
        userName: "Olga",
        text: "note to self",
        timestampSeconds: 1,
        resolved: false,
      });
    });
    list = await owner.query(api.activation.checklist, { teamId });
    expect(list).toMatchObject({ hasShare: true, hasClientComment: false });

    await t.run((ctx) =>
      ctx.db.insert("comments", {
        videoId,
        userClerkId: "guest:1",
        userName: "Client",
        text: "faster here",
        timestampSeconds: 3,
        resolved: false,
        isGuest: true,
      }),
    );
    list = await owner.query(api.activation.checklist, { teamId });
    expect(list?.hasClientComment).toBe(true);
  });

  test("only operators can read the funnel", async () => {
    vi.stubEnv("ADMIN_CLERK_IDS", "boss");
    const t = convexTest(schema, modules);
    await seed(t);
    const owner = t.withIdentity({ subject: "owner" });
    await expect(owner.query(api.activation.funnel, {})).rejects.toThrow("operators");

    const boss = t.withIdentity({ subject: "boss" });
    const result = await boss.query(api.activation.funnel, {});
    const row = result.people.find((p) => p.userClerkId === "owner");
    expect(row?.stage).toBe("no_share");
    expect(row?.teams[0].teamSlug).toBe("acme");
  });

  test("help emails go to people who signed up after the start date, once, until they opt out", async () => {
    const t = convexTest(schema, modules);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse("2026-12-01T12:00:00Z"));
      await t.run(async (ctx) => {
        const teamId = await ctx.db.insert("teams", {
          name: "Acme",
          slug: "acme",
          ownerClerkId: "owner",
          plan: "basic",
          compPlan: "basic",
        });
        await ctx.db.insert("teamMembers", {
          teamId,
          userClerkId: "owner",
          userEmail: "owner@example.com",
          userName: "Olga Owner",
          role: "owner",
        });
      });
      const owner = t.withIdentity({ subject: "owner", email: "owner@example.com", name: "Olga" });
      await owner.mutation(api.activation.touch, { device: "desktop" });

      vi.setSystemTime(Date.parse("2026-12-03T12:00:00Z"));
      const now = Date.now();

      // Off until a start date is set.
      expect(await t.query(internal.lifecycleEmails.listDue, { now })).toHaveLength(0);

      vi.stubEnv("LIFECYCLE_EMAILS_START", "2026-11-30");
      const due = await t.query(internal.lifecycleEmails.listDue, { now });
      expect(due).toHaveLength(1);
      expect(due[0]).toMatchObject({ kind: "first_upload", firstName: "Olga", teamSlug: "acme" });

      const claim = await t.mutation(internal.lifecycleEmails.claim, {
        userClerkId: "owner",
        kind: "first_upload",
        email: "owner@example.com",
      });
      expect(claim).not.toBeNull();
      // A second run can't claim the same email.
      expect(
        await t.mutation(internal.lifecycleEmails.claim, {
          userClerkId: "owner",
          kind: "first_upload",
          email: "owner@example.com",
        }),
      ).toBeNull();
      expect(await t.query(internal.lifecycleEmails.listDue, { now })).toHaveLength(0);

      // Opting out stops later emails too.
      const token = due[0].emailToken;
      expect(await t.mutation(internal.activation.optOutByToken, { token })).toBe(true);
      expect(await t.mutation(internal.activation.optOutByToken, { token: "nope" })).toBe(false);
      const activity = await t.run((ctx) => ctx.db.query("userActivity").first());
      expect(activity?.emailOptOut).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("no-card trial emails", () => {
  // A no-card trial that ended without a subscription.
  const ended = (ago: number) =>
    milestones({ trialEndsAt: NOW - ago, firstProjectAt: NOW - 7 * DAY });

  test("a no-card trial ending soon gets the trial-ending email that asks for a plan", () => {
    const team = milestones({
      hasPlan: true,
      isComplimentary: true,
      planEndsAt: NOW + DAY,
      trialEndsAt: NOW + DAY,
      onFreeTrial: true,
      subscribedAt: NOW - 6 * DAY,
    });
    expect(dueEmail(person([team]), NOW, START)).toMatchObject({
      kind: "trial_ending",
      daysLeft: 1,
      needsPlan: true,
      isTrial: true,
    });
  });

  test("an operator's free plan ending is not called a trial", () => {
    const team = milestones({
      hasPlan: true,
      isComplimentary: true,
      planEndsAt: NOW + DAY,
      subscribedAt: NOW - 6 * DAY,
    });
    expect(dueEmail(person([team]), NOW, START)).toMatchObject({
      kind: "trial_ending",
      needsPlan: true,
      isTrial: false,
    });
  });

  test("a Polar trial ending gets the trial-ending email without the 'no card' copy", () => {
    const team = milestones({
      hasPlan: true,
      hasPaidSubscription: true,
      everSubscribed: true,
      billingStatus: "trialing",
      planEndsAt: NOW + DAY,
      subscribedAt: NOW - 6 * DAY,
    });
    expect(dueEmail(person([team]), NOW, START)).toMatchObject({
      kind: "trial_ending",
      needsPlan: false,
      isTrial: true,
    });
  });

  test("a trial that ended gets the trial-ended email, then the follow-up, once each", () => {
    expect(dueEmail(person([ended(HOUR)]), NOW, START)?.kind).toBe("trial_ended");
    // Sent late (say email was off) rather than never; the follow-up still comes after.
    expect(dueEmail(person([ended(5 * DAY)]), NOW, START)?.kind).toBe("trial_ended");
    const sentEnded = { sentKinds: new Set(["trial_ending", "trial_ended"]) };
    expect(dueEmail(person([ended(2 * DAY)], sentEnded), NOW, START)).toBeNull();
    expect(dueEmail(person([ended(4 * DAY)], sentEnded), NOW, START)?.kind).toBe("trial_followup");
    const sentBoth = { sentKinds: new Set(["trial_ended", "trial_followup"]) };
    expect(dueEmail(person([ended(5 * DAY)], sentBoth), NOW, START)).toBeNull();
    // Too long ago for either.
    expect(dueEmail(person([ended(11 * DAY)]), NOW, START)).toBeNull();
  });

  test("the follow-up waits for a trial-ended email that was actually delivered", () => {
    const failed = { sentKinds: new Set(["trial_ended"]), deliveredKinds: new Set<string>() };
    expect(dueEmail(person([ended(5 * DAY)], failed), NOW, START)).toBeNull();
  });

  test("an old lapsed trial doesn't silence emails for a newer paying team", () => {
    const old = ended(20 * DAY);
    const paying = milestones({
      teamId: "t2",
      hasPlan: true,
      everSubscribed: true,
      hasPaidSubscription: true,
      billingStatus: "active",
      subscribedAt: NOW - 2 * DAY,
    });
    expect(dueEmail(person([old, paying]), NOW, START)?.kind).toBe("first_upload");
  });

  test("no trial emails for a lapsed trial while another of their teams has a plan", () => {
    const paying = milestones({
      teamId: "t2",
      hasPlan: true,
      hasPaidSubscription: true,
      everSubscribed: true,
      billingStatus: "active",
      subscribedAt: NOW - 5 * DAY,
      firstProjectAt: NOW - 5 * DAY,
      firstUploadAt: NOW - 5 * DAY,
      firstShareAt: NOW - 5 * DAY,
      firstClientCommentAt: NOW - 5 * DAY,
    });
    const sentEnded = { sentKinds: new Set(["trial_ended"]) };
    expect(dueEmail(person([ended(HOUR), paying]), NOW, START)).toBeNull();
    expect(dueEmail(person([ended(5 * DAY), paying], sentEnded), NOW, START)).toBeNull();
  });

  test("a team that subscribed and then cancelled gets no trial-ended email", () => {
    const cancelled = milestones({
      trialEndsAt: NOW - DAY,
      everSubscribed: true,
      subscribedAt: NOW - 5 * DAY,
      billingStatus: "canceled",
    });
    expect(dueEmail(person([cancelled]), NOW, START)?.kind).not.toBe("trial_ended");
  });

  test("the trial team is found even when another owned team is further along", () => {
    // Further along but without a plan now (it paid once, then cancelled).
    const further = milestones({
      teamId: "t2",
      everSubscribed: true,
      billingStatus: "canceled",
      subscribedAt: NOW - 9 * DAY,
      firstProjectAt: NOW - 9 * DAY,
      firstUploadAt: NOW - 9 * DAY,
    });
    const due = dueEmail(person([further, ended(HOUR)]), NOW, START);
    expect(due?.kind).toBe("trial_ended");
    expect(due?.team.trialEndsAt).toBe(NOW - HOUR);
  });

  test("a lapsed trial team that later paid gets no trial emails, nor does another unpaid team", () => {
    const second = milestones({ teamId: "t2", createdAt: NOW - 2 * DAY });
    // Their trial team later paid and cancelled, so no trial emails either.
    const trial = milestones({
      trialEndsAt: NOW - 20 * DAY,
      createdAt: NOW - 30 * DAY,
      everSubscribed: true,
    });
    expect(dueEmail(person([second, trial]), NOW, START)).toBeNull();
  });
});

describe("trial emails end to end", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("listDue sends trial-ended at the given time, before the hourly cleanup", async () => {
    vi.stubEnv("LIFECYCLE_EMAILS_START", "2026-01-01");
    const t = convexTest(schema, modules);
    const owner = t.withIdentity({ subject: "olga", email: "olga@example.com", name: "Olga" });
    await owner.mutation(api.activation.touch, { device: "desktop" });
    const { teamId } = await owner.mutation(api.teams.create, { name: "Acme" });
    const team = await t.run((ctx) => ctx.db.get(teamId));
    const ends = team?.trialEndsAt ?? 0;

    const due = await t.query(internal.lifecycleEmails.listDue, { now: ends + HOUR });
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({ kind: "trial_ended", teamSlug: team?.slug });

    // A claim whose send never finished isn't a delivery: no follow-up.
    const claim = await t.mutation(internal.lifecycleEmails.claim, {
      userClerkId: "olga",
      kind: "trial_ended",
      email: "olga@example.com",
    });
    const later = ends + 5 * DAY;
    expect(await t.query(internal.lifecycleEmails.listDue, { now: later })).toHaveLength(0);
    // Once Resend accepted it, the follow-up comes.
    if (claim) {
      await t.mutation(internal.lifecycleEmails.finish, { id: claim, resendId: "re_1" });
    }
    const followup = await t.query(internal.lifecycleEmails.listDue, { now: later });
    expect(followup[0]?.kind).toBe("trial_followup");
  });

  test("an old row marked sent without a Resend id isn't a delivery; retired kinds keep the gap", async () => {
    vi.stubEnv("LIFECYCLE_EMAILS_START", "2026-01-01");
    const t = convexTest(schema, modules);
    const owner = t.withIdentity({ subject: "olga", email: "olga@example.com", name: "Olga" });
    await owner.mutation(api.activation.touch, { device: "desktop" });
    const { teamId } = await owner.mutation(api.teams.create, { name: "Acme" });
    const ends = (await t.run((ctx) => ctx.db.get(teamId)))?.trialEndsAt ?? 0;

    // A retired start_trial email an hour before: the 20-hour gap still holds.
    await t.run((ctx) =>
      ctx.db.insert("lifecycleEmails", {
        userClerkId: "olga",
        kind: "start_trial",
        email: "olga@example.com",
        sentAt: ends,
        status: "sent",
        resendId: "re_old",
      }),
    );
    expect(await t.query(internal.lifecycleEmails.listDue, { now: ends + HOUR })).toHaveLength(0);

    // trial_ended written "sent" by the old claim, never finished: no follow-up.
    await t.run((ctx) =>
      ctx.db.insert("lifecycleEmails", {
        userClerkId: "olga",
        kind: "trial_ended",
        email: "olga@example.com",
        sentAt: ends + DAY,
        status: "sent",
      }),
    );
    expect(await t.query(internal.lifecycleEmails.listDue, { now: ends + 5 * DAY })).toHaveLength(
      0,
    );
  });

  test("many 'email me a link' rows can't hide a delivered trial-ended email", async () => {
    vi.stubEnv("LIFECYCLE_EMAILS_START", "2026-01-01");
    const t = convexTest(schema, modules);
    const owner = t.withIdentity({ subject: "olga", email: "olga@example.com", name: "Olga" });
    await owner.mutation(api.activation.touch, { device: "desktop" });
    const { teamId } = await owner.mutation(api.teams.create, { name: "Acme" });
    const ends = (await t.run((ctx) => ctx.db.get(teamId)))?.trialEndsAt ?? 0;
    await t.run(async (ctx) => {
      await ctx.db.insert("lifecycleEmails", {
        userClerkId: "olga",
        kind: "trial_ended",
        email: "olga@example.com",
        sentAt: ends + HOUR,
        status: "sent",
        resendId: "re_1",
      });
      for (let i = 0; i < 60; i++) {
        await ctx.db.insert("lifecycleEmails", {
          userClerkId: "olga",
          kind: "open_on_computer",
          email: "olga@example.com",
          sentAt: ends + 2 * HOUR,
          status: "sent",
        });
      }
    });
    const due = await t.query(internal.lifecycleEmails.listDue, { now: ends + 5 * DAY });
    expect(due[0]?.kind).toBe("trial_followup");
  });

  test("finish refuses 'sent' without a Resend id", async () => {
    const t = convexTest(schema, modules);
    const id = await t.mutation(internal.lifecycleEmails.claim, {
      userClerkId: "olga",
      kind: "trial_ended",
      email: "olga@example.com",
    });
    if (!id) throw new Error("no claim");
    await expect(t.mutation(internal.lifecycleEmails.finish, { id })).rejects.toThrow("Resend id");
  });
});

describe("help email copy", () => {
  const ctx = {
    firstName: "Olga",
    teamName: "Acme",
    appOrigin: "https://cutroom.devcrowd.it",
    teamPath: "/dashboard/acme",
    unsubscribeUrl: "https://cutroom.devcrowd.it/http/email/unsubscribe?token=abc",
    signature: "Sergio",
  };

  test("every kind renders with a greeting, a link to the team and an unsubscribe link", async () => {
    const { renderLifecycleEmail } = await import("./emailTemplates");
    for (const kind of [
      "first_upload",
      "first_share",
      "trial_ending",
      "trial_ended",
      "trial_followup",
    ] as const) {
      for (const [needsPlan, isTrial] of [
        [false, true],
        [true, true],
        [true, false],
      ]) {
        const email = renderLifecycleEmail(kind, {
          ...ctx,
          daysLeft: 2,
          needsPlan,
          isTrial,
          planEndsAt: NOW,
        });
        if (kind === "trial_ending" && !isTrial) expect(email.text).not.toMatch(/trial/i);
        expect(email.subject.length).toBeGreaterThan(5);
        expect(email.text).toContain("Hi Olga,");
        expect(email.text).toContain("https://cutroom.devcrowd.it/dashboard/acme");
        expect(email.text).toContain("unsubscribe?token=abc");
        expect(email.html).toContain("unsubscribe?token=abc");
        // Copy rules: the trial is 7 days; 14 days is only the refund window.
        expect(email.text).not.toMatch(/14-day (free )?trial/i);
        expect(email.text).not.toContain("Chile");
      }
    }
  });

  test("names are escaped in the HTML", async () => {
    const { renderLifecycleEmail } = await import("./emailTemplates");
    const email = renderLifecycleEmail("first_upload", { ...ctx, teamName: "<b>Evil</b>" });
    expect(email.html).not.toContain("<b>Evil</b>");
    expect(email.html).toContain("&lt;b&gt;Evil&lt;/b&gt;");
  });
});
