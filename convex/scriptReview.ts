// What someone with a review link can do. No account: every function takes the
// token from the email and checks it again (findLinkAccess). Returns only what that
// person was asked about, never the draft or anyone's address but their own.
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalQuery, query } from "./_generated/server";
import { strokesValidator } from "./drawings";
import { mutation } from "./functions";
import { emailConfigured } from "./resend";
import { queueDelivery } from "./scriptSending";
import {
  cleanText,
  findLinkAccess,
  findVersion,
  frameUrls,
  insertNote,
  MAX_NOTES,
  outcomeValidator,
  requireLink,
  scriptLimits,
} from "./scriptModel";

function reviewerLabel(reviewer: Doc<"scriptReviewers">) {
  return reviewer.name ?? "Reviewer";
}

// Accounts without a name are called by their address; don't show that to clients.
function withoutAddress(name: string, fallback: string) {
  return name.includes("@") || name === "Unknown" ? fallback : name;
}

export const open = query({
  args: { token: v.string(), version: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const access = await findLinkAccess(ctx, args.token);
    if (access.status === "expired") {
      return { status: "expired" as const, email: access.reviewer.email };
    }
    const latestAsked = access.status === "ok" ? access.requests.at(-1) : undefined;
    if (access.status !== "ok" || !latestAsked) return { status: "missing" as const };

    const { reviewer, script, requests } = access;
    const request = requests.find((row) => row.versionNumber === args.version) ?? latestAsked;
    const version = await findVersion(ctx, script._id, request.versionNumber);
    const body = version ? await ctx.db.get(version.bodyId) : null;
    const team = await ctx.db.get(script.teamId);
    if (!version || !body || !team) return { status: "missing" as const };

    // Changes are marked against what this person last answered or, failing
    // that, last received. They never see a version they weren't asked about.
    const earlier = requests.filter((row) => row.versionNumber < request.versionNumber);
    const base = earlier.filter((row) => row.outcome).at(-1) ?? earlier.at(-1);
    const baseVersion = base ? await findVersion(ctx, script._id, base.versionNumber) : null;
    const baseBody = baseVersion ? await ctx.db.get(baseVersion.bodyId) : null;

    const asked = new Set(requests.map((row) => row.versionNumber));
    const notes = await ctx.db
      .query("scriptNotes")
      .withIndex("by_script", (q) => q.eq("scriptId", script._id))
      .take(MAX_NOTES);

    return {
      status: "ok" as const,
      teamName: team.name,
      reviewer: { email: reviewer.email, name: reviewer.name ?? null },
      title: version.title,
      message: version.message ?? null,
      sentByName: withoutAddress(version.sentByName, team.name),
      sentAt: version.sentAt,
      number: version.number,
      versions: [...asked].sort((a, b) => b - a),
      // Only the newest version can be answered, by the people asked about it.
      isLatest: version.number === script.latestVersion,
      decision: request.outcome
        ? {
            outcome: request.outcome,
            note: request.note ?? null,
            decidedAt: request.decidedAt ?? 0,
          }
        : null,
      scenes: body.scenes,
      base:
        baseVersion && baseBody ? { number: baseVersion.number, scenes: baseBody.scenes } : null,
      frames: await frameUrls(ctx, script._id, [...body.scenes, ...(baseBody?.scenes ?? [])]),
      notes: notes
        .filter((note) => asked.has(note.versionNumber))
        .map((note) => ({
          _id: note._id,
          createdAt: note._creationTime,
          versionNumber: note.versionNumber,
          sceneId: note.sceneId ?? null,
          parentId: note.parentId ?? null,
          authorName: withoutAddress(
            note.authorName,
            note.memberClerkId !== undefined ? "Team member" : "Reviewer",
          ),
          isTeam: note.memberClerkId !== undefined,
          isMine: note.reviewerId === reviewer._id,
          text: note.text,
          drawingId: note.drawingId ?? null,
          resolved: note.resolvedAt !== undefined,
        })),
    };
  },
});

/** Lets the team see that the script was opened. Nothing else depends on it. */
export const markOpened = mutation({
  args: { token: v.string() },
  returns: v.null(),
  handler: async (ctx, { token }) => {
    const access = await findLinkAccess(ctx, token);
    const last = access.status === "ok" ? (access.reviewer.lastOpenedAt ?? 0) : Infinity;
    if (access.status === "ok" && Date.now() - last > 60_000) {
      await ctx.db.patch(access.reviewer._id, { lastOpenedAt: Date.now() });
    }
    return null;
  },
});

export const addNote = mutation({
  args: {
    token: v.string(),
    versionNumber: v.number(),
    sceneId: v.optional(v.string()),
    parentId: v.optional(v.id("scriptNotes")),
    text: v.string(),
    drawing: v.optional(strokesValidator),
  },
  returns: v.id("scriptNotes"),
  handler: async (ctx, { token, ...note }) => {
    const { reviewer, script, requests } = await requireLink(ctx, token);
    const parent = note.parentId ? await ctx.db.get(note.parentId) : null;
    const number = parent?.versionNumber ?? note.versionNumber;
    if (!requests.some((request) => request.versionNumber === number)) {
      throw new ConvexError("That version isn't part of this review.");
    }
    const { ok } = await scriptLimits.limit(ctx, "noteByReviewer", { key: reviewer._id });
    if (!ok) throw new ConvexError("Wait a minute before adding more notes.");
    return await insertNote(ctx, {
      ...note,
      script,
      authorName: reviewerLabel(reviewer),
      reviewerId: reviewer._id,
    });
  },
});

export const decide = mutation({
  args: {
    token: v.string(),
    versionNumber: v.number(),
    outcome: outcomeValidator,
    note: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { reviewer, script, requests } = await requireLink(ctx, args.token);
    if (args.versionNumber !== script.latestVersion) {
      throw new ConvexError("There's a newer version. Read that one before you answer.");
    }
    const request = requests.find((row) => row.versionNumber === args.versionNumber);
    if (!request) throw new ConvexError("You weren't asked about this version.");
    if (request.outcome === args.outcome) return null; // The same answer, sent twice.
    if (request.outcome) throw new ConvexError("You already answered this version.");

    const note = cleanText(args.note ?? "", "note");
    if (args.outcome === "changes_requested" && !note) {
      const notes = await ctx.db
        .query("scriptNotes")
        .withIndex("by_script", (q) => q.eq("scriptId", script._id))
        .take(MAX_NOTES);
      const wroteOne = notes.some(
        (row) => row.reviewerId === reviewer._id && row.versionNumber === args.versionNumber,
      );
      if (!wroteOne) throw new ConvexError("Say what should change, here or in a note.");
    }
    await ctx.db.patch(request._id, {
      outcome: args.outcome,
      note: note || undefined,
      decidedAt: Date.now(),
    });
    await ctx.scheduler.runAfter(0, internal.scriptSending.notifyDecision, {
      requestId: request._id,
    });
    return null;
  },
});

/**
 * Emails a new link to the address an ended link belonged to, and nowhere else.
 * False when there is nothing left to send.
 */
export const renew = mutation({
  args: { token: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { token }) => {
    const access = await findLinkAccess(ctx, token);
    if (access.status !== "expired") return false;
    if (!emailConfigured()) {
      throw new ConvexError("We can't send email right now. Ask the person who sent the script.");
    }
    const { ok } = await scriptLimits.limit(ctx, "renewByReviewer", { key: access.reviewer._id });
    if (!ok)
      throw new ConvexError("We already sent a few links. Check your inbox and spam folder.");
    const request = await ctx.db
      .query("scriptRequests")
      .withIndex("by_reviewer_and_version", (q) => q.eq("reviewerId", access.reviewer._id))
      .order("desc")
      .first();
    if (!request || request.cancelledAt !== undefined) return false;
    // One that is still going out is the one they are waiting for.
    if (request.deliveryState !== "queued") await queueDelivery(ctx, request._id);
    return true;
  },
});

export const decisionForEmail = internalQuery({
  args: { requestId: v.id("scriptRequests") },
  handler: async (ctx, { requestId }) => {
    const request = await ctx.db.get(requestId);
    if (!request?.outcome) return null;
    const [script, reviewer, version] = await Promise.all([
      ctx.db.get(request.scriptId),
      ctx.db.get(request.reviewerId),
      findVersion(ctx, request.scriptId, request.versionNumber),
    ]);
    if (!script || script.deletingAt !== undefined || !reviewer || !version?.sentByEmail) {
      return null;
    }
    const team = await ctx.db.get(script.teamId);
    const membership = await ctx.db
      .query("teamMembers")
      .withIndex("by_team_and_user", (q) =>
        q.eq("teamId", script.teamId).eq("userClerkId", version.sentByClerkId),
      )
      .unique();
    if (!team || !membership) return null;
    return {
      to: version.sentByEmail,
      reviewerName: reviewer.name ?? reviewer.email,
      title: version.title,
      versionNumber: version.number,
      outcome: request.outcome,
      note: request.note ?? null,
      path: `/dashboard/${team.slug}/${script.projectId}/scripts/${script._id}`,
    };
  },
});
