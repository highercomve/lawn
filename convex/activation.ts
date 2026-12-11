// User activation: where people came from, how far they got with getting
// started, and who looks stuck. The rules live in activationRules.ts; this file
// reads the milestones out of the existing tables.
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, query, type QueryCtx } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import {
  identityEmail,
  identityName,
  requireTeamAccess,
  requireUser,
  requireWebsiteUser,
} from "./auth";
import { everSubscribed, getTeamSubscriptionState, isOnFreeTrial } from "./billingHelpers";
import { emailConfigured } from "./resend";
import {
  dueEmail,
  EMAIL_KINDS,
  RETIRED_EMAIL_KINDS,
  STAGE_LABELS,
  stuckState,
  teamStage,
  userStage,
  type TeamMilestones,
} from "./activationRules";

// Caps that keep the funnel bounded. Early teams are far below them, and the
// milestones only need the first few rows of each kind.
const MAX_PROJECTS_SCANNED = 50;
const MAX_VIDEOS_PER_PROJECT = 50;
const MAX_COMMENTS_PER_VIDEO = 50;
const MAX_PEOPLE = 500;
// lastSeenAt is only rewritten when older than this.
const LAST_SEEN_RESOLUTION_MS = 15 * 60 * 1000;

type Role = TeamMilestones["role"];

function minOf(current: number | null, value: number | null | undefined) {
  if (value === null || value === undefined) return current;
  return current === null ? value : Math.min(current, value);
}

/** Reads when each step of getting started first happened for a team. */
export async function teamMilestones(
  ctx: QueryCtx,
  team: Doc<"teams">,
  role: Role,
  now: number,
): Promise<TeamMilestones> {
  const [members, projects, subscription] = await Promise.all([
    ctx.db
      .query("teamMembers")
      .withIndex("by_team", (q) => q.eq("teamId", team._id))
      .take(200),
    ctx.db
      .query("projects")
      .withIndex("by_team", (q) => q.eq("teamId", team._id))
      .take(MAX_PROJECTS_SCANNED),
    getTeamSubscriptionState(ctx, team._id, now),
  ]);
  const memberIds = new Set(members.map((member) => member.userClerkId));

  let firstUploadAt: number | null = null;
  let firstShareAt: number | null = null;
  let firstClientCommentAt: number | null = null;

  for (const project of projects) {
    const videos = await ctx.db
      .query("videos")
      .withIndex("by_project", (q) => q.eq("projectId", project._id))
      .take(MAX_VIDEOS_PER_PROJECT);
    for (const video of videos) {
      firstUploadAt = minOf(firstUploadAt, video._creationTime);
      const share = await ctx.db
        .query("shareLinks")
        .withIndex("by_video", (q) => q.eq("videoId", video._id))
        .first();
      firstShareAt = minOf(firstShareAt, share?._creationTime);
      const comments = await ctx.db
        .query("comments")
        .withIndex("by_video", (q) => q.eq("videoId", video._id))
        .take(MAX_COMMENTS_PER_VIDEO);
      // A client is anyone who isn't on the team: a share-link guest or a
      // signed-in viewer of a public link.
      const fromClient = comments.find(
        (comment) => comment.isGuest === true || !memberIds.has(comment.userClerkId),
      );
      firstClientCommentAt = minOf(firstClientCommentAt, fromClient?._creationTime);
    }
  }

  const trialEnd =
    team.billingStatus === "trialing" && team.billingPeriodEnd
      ? team.billingPeriodEnd * 1000
      : null;

  return {
    teamId: team._id,
    teamName: team.name,
    teamSlug: team.slug,
    role,
    createdAt: team._creationTime,
    hasPlan: subscription.hasActiveSubscription,
    isComplimentary: subscription.isComplimentary,
    billingStatus: team.billingStatus ?? null,
    // When the plan stops unless they act: a Polar trial's end, or a free
    // period's end. A comp on a team that pays doesn't count: the plan goes on.
    planEndsAt: subscription.hasPaidSubscription
      ? trialEnd
      : subscription.isComplimentary
        ? (team.compUntil ?? null)
        : null,
    onFreeTrial: isOnFreeTrial(team, now),
    trialEndsAt: team.trialEndsAt ?? null,
    hasPaidSubscription: subscription.hasPaidSubscription,
    everSubscribed: everSubscribed(team),
    checkoutStartedAt: team.checkoutStartedAt ?? null,
    subscribedAt:
      team.subscribedAt ?? (subscription.hasActiveSubscription ? team._creationTime : null),
    firstProjectAt: projects.length > 0 ? Math.min(...projects.map((p) => p._creationTime)) : null,
    firstUploadAt,
    firstShareAt,
    firstClientCommentAt,
    memberCount: members.length,
  };
}

function operatorIds(): Set<string> {
  return new Set(
    (process.env.ADMIN_CLERK_IDS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
}

export function isOperator(userClerkId: string) {
  return operatorIds().has(userClerkId);
}

/** Lifecycle emails go only to people who signed up on or after this (ms); unset means off. */
export function lifecycleEmailsStartAt(): number | null {
  const raw = process.env.LIFECYCLE_EMAILS_START;
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function lastSentAt(emails: { sentAt: number }[]): number | null {
  return emails.length > 0 ? Math.max(...emails.map((email) => email.sentAt)) : null;
}

const CURRENT_KINDS = new Set<string>(EMAIL_KINDS);

/**
 * A person's help-email rows, read per kind (current and retired), so other
 * emails such as the requested "email me a link" can never crowd them out.
 */
async function campaignEmails(ctx: QueryCtx, userClerkId: string) {
  const kinds = [...EMAIL_KINDS, ...RETIRED_EMAIL_KINDS];
  const rows = await Promise.all(
    kinds.map((kind) =>
      ctx.db
        .query("lifecycleEmails")
        .withIndex("by_user_clerk_id_and_kind", (q) =>
          q.eq("userClerkId", userClerkId).eq("kind", kind),
        )
        .take(5),
    ),
  );
  return rows.flat();
}

const personValidator = v.object({
  userClerkId: v.string(),
  email: v.string(),
  name: v.string(),
  signedUpAt: v.number(),
  lastSeenAt: v.union(v.number(), v.null()),
  device: v.union(v.literal("mobile"), v.literal("desktop"), v.null()),
  source: v.union(
    v.object({
      ref: v.optional(v.string()),
      utmSource: v.optional(v.string()),
      utmMedium: v.optional(v.string()),
      utmCampaign: v.optional(v.string()),
      referrer: v.optional(v.string()),
      landingPath: v.optional(v.string()),
      firstVisitAt: v.optional(v.number()),
    }),
    v.null(),
  ),
  optedOut: v.boolean(),
  isOperator: v.boolean(),
  stage: v.string(),
  stageLabel: v.string(),
  stuck: v.union(v.object({ stage: v.string(), since: v.number(), hint: v.string() }), v.null()),
  teams: v.array(
    v.object({
      teamId: v.string(),
      teamName: v.string(),
      teamSlug: v.string(),
      role: v.string(),
      stage: v.string(),
      createdAt: v.number(),
      hasPlan: v.boolean(),
      isComplimentary: v.boolean(),
      billingStatus: v.union(v.string(), v.null()),
      planEndsAt: v.union(v.number(), v.null()),
      trialEndsAt: v.union(v.number(), v.null()),
      onFreeTrial: v.boolean(),
      hasPaidSubscription: v.boolean(),
      everSubscribed: v.boolean(),
      checkoutStartedAt: v.union(v.number(), v.null()),
      subscribedAt: v.union(v.number(), v.null()),
      firstProjectAt: v.union(v.number(), v.null()),
      firstUploadAt: v.union(v.number(), v.null()),
      firstShareAt: v.union(v.number(), v.null()),
      firstClientCommentAt: v.union(v.number(), v.null()),
      memberCount: v.number(),
    }),
  ),
  emails: v.array(v.object({ kind: v.string(), sentAt: v.number(), status: v.string() })),
  nextEmail: v.union(
    v.object({
      kind: v.union(...EMAIL_KINDS.map((kind) => v.literal(kind))),
      teamId: v.string(),
      teamName: v.string(),
      teamSlug: v.string(),
      daysLeft: v.union(v.number(), v.null()),
      needsPlan: v.boolean(),
      isTrial: v.boolean(),
      planEndsAt: v.union(v.number(), v.null()),
    }),
    v.null(),
  ),
});

export type FunnelPerson = typeof personValidator.type;

/**
 * Everyone who has signed in or belongs to a team, with their progress. People
 * who signed up before activation tracking only show up through their teams.
 */
export async function loadFunnel(ctx: QueryCtx, now: number): Promise<FunnelPerson[]> {
  const [activityRows, memberRows] = await Promise.all([
    ctx.db.query("userActivity").order("desc").take(MAX_PEOPLE),
    ctx.db
      .query("teamMembers")
      .order("desc")
      .take(MAX_PEOPLE * 2),
  ]);

  const people = new Map<
    string,
    { activity: Doc<"userActivity"> | null; memberships: Doc<"teamMembers">[] }
  >();
  for (const row of activityRows) {
    people.set(row.userClerkId, { activity: row, memberships: [] });
  }
  for (const member of memberRows) {
    const entry = people.get(member.userClerkId) ?? { activity: null, memberships: [] };
    entry.memberships.push(member);
    people.set(member.userClerkId, entry);
  }

  const milestonesByTeam = new Map<Id<"teams">, Omit<TeamMilestones, "role"> | null>();
  async function milestonesFor(teamId: Id<"teams">, role: Role): Promise<TeamMilestones | null> {
    if (!milestonesByTeam.has(teamId)) {
      const team = await ctx.db.get(teamId);
      milestonesByTeam.set(teamId, team ? await teamMilestones(ctx, team, role, now) : null);
    }
    const cached = milestonesByTeam.get(teamId);
    return cached ? { ...cached, role } : null;
  }

  const startsAt = lifecycleEmailsStartAt();
  const result: FunnelPerson[] = [];
  for (const [userClerkId, { activity, memberships }] of people) {
    const teams = (
      await Promise.all(memberships.map((m) => milestonesFor(m.teamId, m.role)))
    ).filter((team): team is TeamMilestones => team !== null);

    const signedUpAt = Math.min(
      activity?.firstSeenAt ?? Number.POSITIVE_INFINITY,
      ...memberships.map((m) => m._creationTime),
    );
    const emails = await ctx.db
      .query("lifecycleEmails")
      .withIndex("by_user_clerk_id_and_kind", (q) => q.eq("userClerkId", userClerkId))
      .take(50);
    // Every help email (retired kinds too) counts for the gap; only current
    // kinds count as campaigns already sent.
    const optedOut = activity?.emailOptOut === true;
    const operator = isOperator(userClerkId);
    // No campaign reads when no email can go out to this person.
    const campaigns =
      startsAt === null || optedOut || operator ? [] : await campaignEmails(ctx, userClerkId);
    const sent = campaigns.filter((email) => CURRENT_KINDS.has(email.kind));
    const next =
      startsAt === null
        ? null
        : dueEmail(
            {
              signedUpAt,
              optedOut,
              isOperator: operator,
              teams,
              sentKinds: new Set(sent.map((email) => email.kind)),
              // Delivered = Resend accepted it (finish marked it "sent"). A
              // claim whose send never finished stays "claimed".
              deliveredKinds: new Set(
                sent
                  .filter((email) => email.status === "sent" && email.resendId !== undefined)
                  .map((email) => email.kind),
              ),
              lastEmailAt: lastSentAt(campaigns),
            },
            now,
            startsAt,
          );

    const stage = userStage(teams);
    const fallbackMember = memberships[0];
    result.push({
      userClerkId,
      email: activity?.email ?? fallbackMember?.userEmail ?? "",
      name: activity?.name ?? fallbackMember?.userName ?? "",
      signedUpAt,
      lastSeenAt: activity?.lastSeenAt ?? null,
      device: activity?.device ?? null,
      source: activity?.source ?? null,
      optedOut,
      isOperator: operator,
      stage,
      stageLabel: STAGE_LABELS[stage],
      stuck: stuckState(teams, signedUpAt, now),
      teams: teams.map((team) => ({ ...team, stage: teamStage(team) })),
      emails: emails.map((email) => ({
        kind: email.kind,
        sentAt: email.sentAt,
        status: email.status,
      })),
      nextEmail: next
        ? {
            kind: next.kind,
            teamId: next.team.teamId,
            teamName: next.team.teamName,
            teamSlug: next.team.teamSlug,
            daysLeft: next.daysLeft ?? null,
            needsPlan: next.needsPlan ?? false,
            isTrial: next.isTrial ?? false,
            planEndsAt: next.team.planEndsAt,
          }
        : null,
    });
  }
  return result.sort((a, b) => b.signedUpAt - a.signedUpAt);
}

/** The operator view (/dashboard/admin). Only accounts in ADMIN_CLERK_IDS may read it. */
export const funnel = query({
  args: {},
  returns: v.object({
    generatedAt: v.number(),
    emailsStartAt: v.union(v.number(), v.null()),
    emailConfigured: v.boolean(),
    people: v.array(personValidator),
  }),
  handler: async (ctx) => {
    const user = await requireWebsiteUser(ctx, "the operator view");
    if (!isOperator(user.subject)) {
      throw new ConvexError("Only Cutroom operators can open this page.");
    }
    const now = Date.now();
    return {
      generatedAt: now,
      emailsStartAt: lifecycleEmailsStartAt(),
      emailConfigured: emailConfigured(),
      people: await loadFunnel(ctx, now),
    };
  },
});

/** Whether the signed-in person may open the operator view. */
export const viewerIsOperator = query({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    return identity ? isOperator(identity.subject) : false;
  },
});

/** The funnel for the CLI (`scripts/deploy-prod.sh funnel`, admin key only). */
export const funnelForOperators = internalQuery({
  args: {},
  returns: v.array(personValidator),
  handler: async (ctx) => await loadFunnel(ctx, Date.now()),
});

const sourceValidator = v.object({
  ref: v.optional(v.string()),
  utmSource: v.optional(v.string()),
  utmMedium: v.optional(v.string()),
  utmCampaign: v.optional(v.string()),
  referrer: v.optional(v.string()),
  landingPath: v.optional(v.string()),
  firstVisitAt: v.optional(v.number()),
});

function clip(value: string | undefined, max: number) {
  return value === undefined ? undefined : value.slice(0, max);
}

function randomToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Called by the dashboard when it opens. Records the person on first sight,
 * with where they came from, and keeps lastSeenAt roughly current.
 */
export const touch = mutation({
  args: {
    device: v.union(v.literal("mobile"), v.literal("desktop")),
    source: v.optional(sourceValidator),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const now = Date.now();
    const existing = await ctx.db
      .query("userActivity")
      .withIndex("by_user_clerk_id", (q) => q.eq("userClerkId", user.subject))
      .unique();

    if (existing) {
      if (now - existing.lastSeenAt < LAST_SEEN_RESOLUTION_MS) return null;
      await ctx.db.patch(existing._id, {
        lastSeenAt: now,
        device: args.device,
        email: identityEmail(user) || existing.email,
        name: identityName(user),
      });
      return null;
    }

    const source = args.source
      ? {
          ref: clip(args.source.ref, 100),
          utmSource: clip(args.source.utmSource, 100),
          utmMedium: clip(args.source.utmMedium, 100),
          utmCampaign: clip(args.source.utmCampaign, 100),
          referrer: clip(args.source.referrer, 300),
          landingPath: clip(args.source.landingPath, 300),
          firstVisitAt: args.source.firstVisitAt,
        }
      : undefined;
    await ctx.db.insert("userActivity", {
      userClerkId: user.subject,
      email: identityEmail(user),
      name: identityName(user),
      firstSeenAt: now,
      lastSeenAt: now,
      device: args.device,
      source,
      emailToken: randomToken(),
    });
    return null;
  },
});

/** The getting-started checklist on a team's home page. */
export const checklist = query({
  args: { teamId: v.id("teams") },
  returns: v.union(
    v.object({
      hasPlan: v.boolean(),
      hasProject: v.boolean(),
      hasUpload: v.boolean(),
      hasShare: v.boolean(),
      hasClientComment: v.boolean(),
      firstProjectId: v.union(v.id("projects"), v.null()),
      planEndsAt: v.union(v.number(), v.null()),
      /** A trial or comp plan without a card. */
      planIsFree: v.boolean(),
      canEmailLink: v.boolean(),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const { membership } = await requireTeamAccess(ctx, args.teamId);
    const team = await ctx.db.get(args.teamId);
    if (!team) return null;
    const milestones = await teamMilestones(ctx, team, membership.role, Date.now());
    const firstProject = await ctx.db
      .query("projects")
      .withIndex("by_team_and_parent", (q) => q.eq("teamId", team._id).eq("parentId", undefined))
      .first();
    return {
      hasPlan: milestones.hasPlan,
      hasProject: milestones.firstProjectAt !== null,
      hasUpload: milestones.firstUploadAt !== null,
      hasShare: milestones.firstShareAt !== null,
      hasClientComment: milestones.firstClientCommentAt !== null,
      firstProjectId: firstProject?._id ?? null,
      planEndsAt: milestones.planEndsAt,
      planIsFree: milestones.isComplimentary && !milestones.hasPaidSubscription,
      canEmailLink: emailConfigured(),
    };
  },
});

/** "Email me a link": sends the signed-in person a link to open on a computer. */
export const emailMeLink = mutation({
  args: { path: v.string() },
  returns: v.object({ queued: v.boolean() }),
  handler: async (ctx, args) => {
    const user = await requireWebsiteUser(ctx, "this");
    const email = identityEmail(user);
    if (!email || !emailConfigured()) {
      return { queued: false };
    }
    // Only paths inside the app, so the email can't be made to link elsewhere.
    const path = args.path.startsWith("/dashboard") ? args.path.slice(0, 300) : "/dashboard";
    const recent = await ctx.db
      .query("lifecycleEmails")
      .withIndex("by_user_clerk_id_and_kind", (q) =>
        q.eq("userClerkId", user.subject).eq("kind", "open_on_computer"),
      )
      .order("desc")
      .first();
    if (recent && Date.now() - recent.sentAt < 10 * 60 * 1000) {
      return { queued: true };
    }
    await ctx.db.insert("lifecycleEmails", {
      userClerkId: user.subject,
      kind: "open_on_computer",
      email,
      sentAt: Date.now(),
      status: "sent",
    });
    await ctx.scheduler.runAfter(0, internal.lifecycleEmails.sendOpenOnComputer, {
      to: email,
      name: identityName(user),
      path,
    });
    return { queued: true };
  },
});

/** Records that a team owner opened checkout (billing.createSubscriptionCheckout). */
export const markCheckoutStarted = internalMutation({
  args: { teamId: v.id("teams") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const team = await ctx.db.get(args.teamId);
    if (team && team.checkoutStartedAt === undefined) {
      await ctx.db.patch(team._id, { checkoutStartedAt: Date.now() });
    }
    return null;
  },
});

/** Unsubscribes the person an email token belongs to (the link in help emails). */
export const optOutByToken = internalMutation({
  args: { token: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    if (args.token.length < 16) return false;
    const row = await ctx.db
      .query("userActivity")
      .withIndex("by_email_token", (q) => q.eq("emailToken", args.token))
      .unique();
    if (!row) return false;
    if (!row.emailOptOut) await ctx.db.patch(row._id, { emailOptOut: true });
    return true;
  },
});
