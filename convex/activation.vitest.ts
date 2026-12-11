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

  test("a team without a plan gets the start-trial email after a day, once", () => {
    const team = milestones({ createdAt: NOW - 2 * DAY });
    expect(dueEmail(person([team]), NOW, START)?.kind).toBe("start_trial");
    expect(
      dueEmail(person([team], { sentKinds: new Set(["start_trial"]) }), NOW, START),
    ).toBeNull();
    // Too soon.
    expect(dueEmail(person([milestones({ createdAt: NOW - HOUR })]), NOW, START)).toBeNull();
  });

  test("no emails for operators, opted-out people, or signups before the start date", () => {
    const team = milestones({ createdAt: NOW - 2 * DAY });
    expect(dueEmail(person([team], { isOperator: true }), NOW, START)).toBeNull();
    expect(dueEmail(person([team], { optedOut: true }), NOW, START)).toBeNull();
    expect(dueEmail(person([team], { signedUpAt: START - DAY }), NOW, START)).toBeNull();
  });

  test("two help emails are never sent within the minimum gap", () => {
    const team = milestones({ hasPlan: true, subscribedAt: NOW - 2 * DAY });
    const recent = person([team], { sentKinds: new Set(["start_trial"]), lastEmailAt: NOW - HOUR });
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
      expect(due[0]).toMatchObject({ kind: "start_trial", firstName: "Olga", teamSlug: "acme" });

      const claim = await t.mutation(internal.lifecycleEmails.claim, {
        userClerkId: "owner",
        kind: "start_trial",
        email: "owner@example.com",
      });
      expect(claim).not.toBeNull();
      // A second run can't claim the same email.
      expect(
        await t.mutation(internal.lifecycleEmails.claim, {
          userClerkId: "owner",
          kind: "start_trial",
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
  const ended = (ago: number) =>
    milestones({
      trialEndsAt: NOW - ago,
      subscribedAt: NOW - 8 * DAY,
      firstProjectAt: NOW - 7 * DAY,
    });

  test("a no-card trial ending soon gets the trial-ending email that asks for a plan", () => {
    const team = milestones({
      hasPlan: true,
      isComplimentary: true,
      planEndsAt: NOW + DAY,
      trialEndsAt: NOW + DAY,
      subscribedAt: NOW - 6 * DAY,
    });
    expect(dueEmail(person([team]), NOW, START)).toMatchObject({
      kind: "trial_ending",
      daysLeft: 1,
      needsPlan: true,
    });
  });

  test("a trial that ended gets the trial-ended email, then the follow-up, once each", () => {
    expect(dueEmail(person([ended(HOUR)]), NOW, START)?.kind).toBe("trial_ended");
    // Too late for the ended email: nothing, not the follow-up early.
    expect(dueEmail(person([ended(3.5 * DAY)]), NOW, START)).toBeNull();
    const sentEnded = { sentKinds: new Set(["trial_ending", "trial_ended"]) };
    expect(dueEmail(person([ended(2 * DAY)], sentEnded), NOW, START)).toBeNull();
    expect(dueEmail(person([ended(4 * DAY)], sentEnded), NOW, START)?.kind).toBe("trial_followup");
    const sentBoth = { sentKinds: new Set(["trial_ended", "trial_followup"]) };
    expect(dueEmail(person([ended(5 * DAY)], sentBoth), NOW, START)).toBeNull();
  });

  test("a team whose trial ended never gets the start-trial email", () => {
    const team = milestones({ trialEndsAt: NOW - 20 * DAY, createdAt: NOW - 2 * DAY });
    expect(dueEmail(person([team]), NOW, START)).toBeNull();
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
      "start_trial",
      "first_upload",
      "first_share",
      "trial_ending",
      "trial_ended",
      "trial_followup",
    ] as const) {
      for (const needsPlan of [false, true]) {
        const email = renderLifecycleEmail(kind, {
          ...ctx,
          daysLeft: 2,
          needsPlan,
          planEndsAt: NOW,
        });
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
