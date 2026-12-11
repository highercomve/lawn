// Help emails for people getting started. An hourly cron (crons.ts) sends the
// one email that is due for each person (activationRules.dueEmail), at most
// once per kind. Nothing is sent unless Resend is configured and
// LIFECYCLE_EMAILS_START is set; only people who signed up on or after that
// date get emails.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalQuery } from "./_generated/server";
import { internalMutation } from "./functions";
import { lifecycleEmailsStartAt, loadFunnel } from "./activation";
import { EMAIL_KINDS, type EmailKind } from "./activationRules";
import { renderLifecycleEmail, renderOpenOnComputerEmail } from "./emailTemplates";
import { appOrigin, emailConfigured, emailSignature, sendEmail, type SendResult } from "./resend";

const MAX_PER_RUN = 25;

const emailKindValidator = v.union(...EMAIL_KINDS.map((kind) => v.literal(kind)));

const dueValidator = v.object({
  userClerkId: v.string(),
  email: v.string(),
  firstName: v.string(),
  emailToken: v.string(),
  kind: emailKindValidator,
  teamId: v.string(),
  teamName: v.string(),
  teamSlug: v.string(),
  daysLeft: v.union(v.number(), v.null()),
  needsPlan: v.boolean(),
  isTrial: v.boolean(),
  planEndsAt: v.union(v.number(), v.null()),
});

function firstName(name: string) {
  const first = name.trim().split(/\s+/)[0] ?? "";
  // Names that are really email addresses or "Unknown" make a bad greeting.
  return first.includes("@") || first === "Unknown" ? "" : first;
}

/** The emails due right now, one per person at most. */
export const listDue = internalQuery({
  args: { now: v.number() },
  returns: v.array(dueValidator),
  handler: async (ctx, args) => {
    if (lifecycleEmailsStartAt() === null) return [];
    const people = await loadFunnel(ctx, args.now);
    const due = [];
    for (const person of people) {
      const next = person.nextEmail;
      if (!next || !person.email) continue;
      const activity = await ctx.db
        .query("userActivity")
        .withIndex("by_user_clerk_id", (q) => q.eq("userClerkId", person.userClerkId))
        .unique();
      // No activity row means no unsubscribe token: never email them.
      if (!activity) continue;
      due.push({
        userClerkId: person.userClerkId,
        email: person.email,
        firstName: firstName(person.name),
        emailToken: activity.emailToken,
        kind: next.kind,
        teamId: next.teamId,
        teamName: next.teamName,
        teamSlug: next.teamSlug,
        daysLeft: next.daysLeft,
        needsPlan: next.needsPlan,
        isTrial: next.isTrial,
        planEndsAt: next.planEndsAt,
      });
      if (due.length >= MAX_PER_RUN) break;
    }
    return due;
  },
});

/**
 * Reserves a send so overlapping runs can't email twice. Returns the row to
 * finish with `finish`, or null when this kind was already sent.
 */
export const claim = internalMutation({
  args: {
    userClerkId: v.string(),
    kind: v.string(),
    email: v.string(),
    teamId: v.optional(v.string()),
  },
  returns: v.union(v.id("lifecycleEmails"), v.null()),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("lifecycleEmails")
      .withIndex("by_user_clerk_id_and_kind", (q) =>
        q.eq("userClerkId", args.userClerkId).eq("kind", args.kind),
      )
      .first();
    if (existing) return null;
    const teamId = args.teamId ? ctx.db.normalizeId("teams", args.teamId) : null;
    return await ctx.db.insert("lifecycleEmails", {
      userClerkId: args.userClerkId,
      kind: args.kind,
      email: args.email,
      teamId: teamId ?? undefined,
      sentAt: Date.now(),
      status: "claimed",
    });
  },
});

export const finish = internalMutation({
  args: {
    id: v.id("lifecycleEmails"),
    resendId: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    // "sent" means Resend accepted it, which always comes with its id.
    if (!args.error && !args.resendId) throw new Error("A sent email needs its Resend id.");
    await ctx.db.patch(args.id, {
      status: args.error ? "failed" : "sent",
      resendId: args.resendId,
      error: args.error?.slice(0, 500),
    });
    return null;
  },
});

/** Sends every help email that is due. Runs hourly. */
export const sendDue = internalAction({
  args: {},
  returns: v.object({ sent: v.number(), failed: v.number() }),
  handler: async (ctx) => {
    if (!emailConfigured() || lifecycleEmailsStartAt() === null) return { sent: 0, failed: 0 };
    const due = await ctx.runQuery(internal.lifecycleEmails.listDue, { now: Date.now() });
    let sent = 0;
    let failed = 0;
    for (const item of due) {
      const claimId: Id<"lifecycleEmails"> | null = await ctx.runMutation(
        internal.lifecycleEmails.claim,
        { userClerkId: item.userClerkId, kind: item.kind, email: item.email, teamId: item.teamId },
      );
      if (!claimId) continue;

      const unsubscribeUrl = `${appOrigin()}/http/email/unsubscribe?token=${item.emailToken}`;
      const email = renderLifecycleEmail(item.kind as EmailKind, {
        firstName: item.firstName,
        teamName: item.teamName,
        appOrigin: appOrigin(),
        teamPath: `/dashboard/${item.teamSlug}`,
        unsubscribeUrl,
        signature: emailSignature(),
        daysLeft: item.daysLeft ?? undefined,
        needsPlan: item.needsPlan,
        isTrial: item.isTrial,
        planEndsAt: item.planEndsAt,
      });
      // A network failure is recorded like any other, without stopping the batch.
      const result: SendResult = await sendEmail({ to: item.email, email, unsubscribeUrl }).catch(
        (error: unknown) => ({ ok: false, error: String(error) }),
      );
      if (result.ok) {
        await ctx.runMutation(internal.lifecycleEmails.finish, {
          id: claimId,
          resendId: result.id,
        });
        sent++;
      } else {
        await ctx.runMutation(internal.lifecycleEmails.finish, {
          id: claimId,
          error: result.error,
        });
        failed++;
        console.error(`Help email ${item.kind} to ${item.userClerkId} failed: ${result.error}`);
      }
    }
    return { sent, failed };
  },
});

/** The "Email me a link" button in the dashboard (activation.emailMeLink). */
export const sendOpenOnComputer = internalAction({
  args: { to: v.string(), name: v.string(), path: v.string() },
  returns: v.null(),
  handler: async (_ctx, args) => {
    const email = renderOpenOnComputerEmail({
      firstName: firstName(args.name),
      url: `${appOrigin()}${args.path}`,
      appOrigin: appOrigin(),
      signature: emailSignature(),
    });
    const result = await sendEmail({ to: args.to, email });
    if (result.ok === false) console.error(`Open-on-computer email failed: ${result.error}`);
    return null;
  },
});
