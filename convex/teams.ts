import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { query, type MutationCtx } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import {
  getUser,
  identityAvatarUrl,
  identityEmail,
  identityName,
  requireUser,
  requireTeamAccess,
} from "./auth";
import {
  findTeamStorage,
  getTeamSubscriptionState,
  recordTrialOrPlan,
  startFreeTrial,
} from "./billingHelpers";
import { folderCounts, runSubtreeDeleteBatch } from "./projects";
import { generateOpaqueToken } from "./security";

function normalizedEmail(value: string) {
  return value.trim().toLowerCase();
}

function generateSlug(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "team"
  );
}

/** A slug for `name` that no team uses yet ("acme", then "acme-1", ...). */
export async function uniqueTeamSlug(ctx: MutationCtx, name: string): Promise<string> {
  const base = generateSlug(name);
  let slug = base.slice(0, 50).replace(/-$/, "");
  let counter = 1;
  while (
    await ctx.db
      .query("teams")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique()
  ) {
    const suffix = `-${counter}`;
    slug = base.slice(0, 50 - suffix.length).replace(/-$/, "") + suffix;
    counter++;
  }
  return slug;
}

export const create = mutation({
  args: {
    name: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const slug = await uniqueTeamSlug(ctx, args.name);
    const teamId = await ctx.db.insert("teams", {
      name: args.name,
      slug,
      ownerClerkId: user.subject,
      plan: "basic",
      billingStatus: "not_subscribed",
    });
    await ctx.db.insert("teamStorage", { teamId, usedBytes: 0 });

    await ctx.db.insert("teamMembers", {
      teamId,
      userClerkId: user.subject,
      userEmail: normalizedEmail(identityEmail(user)),
      userName: identityName(user),
      userAvatarUrl: identityAvatarUrl(user),
      role: "owner",
    });
    // A new owner starts on the no-card trial (FREE_TRIAL_DAYS of Basic).
    await startFreeTrial(ctx, teamId, user.subject, Date.now());

    return {
      teamId,
      slug,
    };
  },
});

/**
 * An operator creates a team on a user's behalf (the same team and owner rows
 * `create` makes, but without the no-card trial: the operator sets the plan
 * next with setTeamCompPlan). The owner keeps their one trial for a team they
 * create themselves. Run from the CLI with the admin key.
 */
export const createForUser = internalMutation({
  args: {
    userClerkId: v.string(),
    userEmail: v.string(),
    userName: v.string(),
    name: v.string(),
  },
  returns: v.object({ teamId: v.id("teams"), slug: v.string() }),
  handler: async (ctx, args) => {
    const name = args.name.trim();
    if (!name) throw new ConvexError("The team needs a name.");
    const slug = await uniqueTeamSlug(ctx, name);
    const teamId = await ctx.db.insert("teams", {
      name,
      slug,
      ownerClerkId: args.userClerkId,
      plan: "basic",
      billingStatus: "not_subscribed",
    });
    await ctx.db.insert("teamStorage", { teamId, usedBytes: 0 });
    await ctx.db.insert("teamMembers", {
      teamId,
      userClerkId: args.userClerkId,
      userEmail: normalizedEmail(args.userEmail),
      userName: args.userName,
      role: "owner",
    });
    return { teamId, slug };
  },
});

export const list = query({
  args: {},
  handler: async (ctx) => {
    const user = await getUser(ctx);
    if (!user) return [];

    const memberships = await ctx.db
      .query("teamMembers")
      .withIndex("by_user", (q) => q.eq("userClerkId", user.subject))
      .collect();

    const teams = await Promise.all(
      memberships.map(async (membership) => {
        const team = await ctx.db.get(membership.teamId);
        return team ? { ...team, role: membership.role } : null;
      }),
    );

    return teams.filter((t): t is NonNullable<typeof t> => Boolean(t));
  },
});

export const listWithProjects = query({
  args: {},
  handler: async (ctx) => {
    const user = await getUser(ctx);
    if (!user) return [];

    const memberships = await ctx.db
      .query("teamMembers")
      .withIndex("by_user", (q) => q.eq("userClerkId", user.subject))
      .collect();

    const teams = await Promise.all(
      memberships.map(async (membership) => {
        const team = await ctx.db.get(membership.teamId);
        if (!team) return null;

        // Only root folders show on the dashboard home; nested folders are
        // reached by drilling into their parent.
        const projects = await ctx.db
          .query("projects")
          .withIndex("by_team_and_parent", (q) =>
            q.eq("teamId", team._id).eq("parentId", undefined),
          )
          .collect();

        // Get video + subfolder counts for each root folder. Counts are capped
        // at 100 via .take(101) so a folder with thousands of items doesn't
        // materialize them all just to read .length.
        const projectsWithCounts = await Promise.all(
          projects.map(async (project) => ({ ...project, ...(await folderCounts(ctx, project)) })),
        );

        return { ...team, role: membership.role, projects: projectsWithCounts };
      }),
    );

    return teams.filter((t): t is NonNullable<typeof t> => Boolean(t));
  },
});

export const get = query({
  args: { teamId: v.id("teams") },
  handler: async (ctx, args) => {
    const { membership } = await requireTeamAccess(ctx, args.teamId);
    const team = await ctx.db.get(args.teamId);
    if (!team) return null;
    return { ...team, role: membership.role };
  },
});

export const getMembers = query({
  args: { teamId: v.id("teams") },
  handler: async (ctx, args) => {
    await requireTeamAccess(ctx, args.teamId);

    const memberships = await ctx.db
      .query("teamMembers")
      .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
      .collect();

    return memberships.map((membership) => ({
      ...membership,
      _id: membership._id,
      membershipId: membership._id,
    }));
  },
});

export const update = mutation({
  args: {
    teamId: v.id("teams"),
    name: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireTeamAccess(ctx, args.teamId, "admin");

    const updates: Partial<{ name: string }> = {};
    if (args.name) updates.name = args.name;

    await ctx.db.patch(args.teamId, updates);
  },
});

export const inviteMember = mutation({
  args: {
    teamId: v.id("teams"),
    email: v.string(),
    role: v.union(v.literal("admin"), v.literal("member"), v.literal("viewer")),
  },
  handler: async (ctx, args) => {
    const { user } = await requireTeamAccess(ctx, args.teamId, "admin");

    const inviteEmail = normalizedEmail(args.email);
    if (inviteEmail.length > 254 || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(inviteEmail)) {
      throw new ConvexError("Enter a valid email address.");
    }

    const existingMembership = await ctx.db
      .query("teamMembers")
      .withIndex("by_team_and_email", (q) =>
        q.eq("teamId", args.teamId).eq("userEmail", inviteEmail),
      )
      .unique();

    if (existingMembership) {
      throw new ConvexError("This person is already a member of this team.");
    }

    const existingInvite = await ctx.db
      .query("teamInvites")
      .withIndex("by_team_and_email", (q) => q.eq("teamId", args.teamId).eq("email", inviteEmail))
      .unique();

    if (existingInvite) {
      await ctx.db.delete(existingInvite._id);
    }

    const token = generateOpaqueToken(32);
    const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 days

    await ctx.db.insert("teamInvites", {
      teamId: args.teamId,
      email: inviteEmail,
      role: args.role,
      invitedByClerkId: user.subject,
      invitedByName: identityName(user),
      token,
      expiresAt,
    });

    return token;
  },
});

export const getInvites = query({
  args: { teamId: v.id("teams") },
  handler: async (ctx, args) => {
    await requireTeamAccess(ctx, args.teamId, "admin");

    const invites = await ctx.db
      .query("teamInvites")
      .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
      .collect();

    return invites.filter((i) => i.expiresAt > Date.now());
  },
});

export const acceptInvite = mutation({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);

    const invite = await ctx.db
      .query("teamInvites")
      .withIndex("by_token", (q) => q.eq("token", args.token))
      .unique();

    const team = invite && (await ctx.db.get(invite.teamId));
    if (!invite || !team) {
      throw new ConvexError("Invalid invite");
    }

    if (invite.expiresAt < Date.now()) {
      throw new ConvexError("Invite has expired");
    }

    const email = normalizedEmail(identityEmail(user));
    if (!email) throw new ConvexError("An email address is required to accept an invite.");
    if (invite.email !== email) {
      throw new ConvexError("Invite is for a different email address");
    }

    const existingMembership = await ctx.db
      .query("teamMembers")
      .withIndex("by_team_and_user", (q) =>
        q.eq("teamId", invite.teamId).eq("userClerkId", user.subject),
      )
      .unique();

    if (existingMembership) {
      throw new ConvexError("You are already a member of this team");
    }

    await ctx.db.insert("teamMembers", {
      teamId: invite.teamId,
      userClerkId: user.subject,
      userEmail: email,
      userName: identityName(user),
      userAvatarUrl: identityAvatarUrl(user),
      role: invite.role,
    });

    await ctx.db.delete(invite._id);

    return team;
  },
});

export const getInviteByToken = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const invite = await ctx.db
      .query("teamInvites")
      .withIndex("by_token", (q) => q.eq("token", args.token))
      .unique();

    if (!invite || invite.expiresAt < Date.now()) {
      return null;
    }

    const team = await ctx.db.get(invite.teamId);

    return {
      team: team ? { name: team.name, slug: team.slug } : null,
      invitedBy: invite.invitedByName,
      email: invite.email,
      role: invite.role,
    };
  },
});

export const removeMember = mutation({
  args: {
    teamId: v.id("teams"),
    membershipId: v.id("teamMembers"),
  },
  handler: async (ctx, args) => {
    const { user } = await requireTeamAccess(ctx, args.teamId, "admin");

    const [team, membership] = await Promise.all([
      ctx.db.get(args.teamId),
      ctx.db.get(args.membershipId),
    ]);

    if (!team || !membership) {
      throw new ConvexError("User is not a member of this team");
    }

    if (membership.teamId !== team._id) {
      throw new ConvexError("User is not a member of this team");
    }

    if (team.ownerClerkId === membership.userClerkId) {
      throw new ConvexError("Cannot remove the team owner");
    }

    if (membership.userClerkId === user.subject) {
      throw new ConvexError("Cannot remove yourself. Use leave instead.");
    }

    await ctx.db.delete(membership._id);
  },
});

export const updateMemberRole = mutation({
  args: {
    teamId: v.id("teams"),
    membershipId: v.id("teamMembers"),
    role: v.union(v.literal("admin"), v.literal("member"), v.literal("viewer")),
  },
  handler: async (ctx, args) => {
    await requireTeamAccess(ctx, args.teamId, "admin");

    const [team, membership] = await Promise.all([
      ctx.db.get(args.teamId),
      ctx.db.get(args.membershipId),
    ]);

    if (!team || !membership || membership.teamId !== team._id) {
      throw new ConvexError("User is not a member of this team");
    }

    if (team.ownerClerkId === membership.userClerkId) {
      throw new ConvexError("Cannot change the team owner's role");
    }

    await ctx.db.patch(membership._id, { role: args.role });
  },
});

export const leave = mutation({
  args: { teamId: v.id("teams") },
  handler: async (ctx, args) => {
    const { user, membership } = await requireTeamAccess(ctx, args.teamId);

    const team = await ctx.db.get(args.teamId);
    if (!team) return;

    if (team.ownerClerkId === user.subject) {
      throw new ConvexError(
        "The owner can't leave the team. You can delete it in team settings instead.",
      );
    }

    await ctx.db.delete(membership._id);
  },
});

const TEAM_DELETE_ACCESS_BATCH = 150;

async function deleteTeamAccessBatch(ctx: MutationCtx, teamId: Id<"teams">) {
  const [members, invites] = await Promise.all([
    ctx.db
      .query("teamMembers")
      .withIndex("by_team", (q) => q.eq("teamId", teamId))
      .take(TEAM_DELETE_ACCESS_BATCH),
    ctx.db
      .query("teamInvites")
      .withIndex("by_team", (q) => q.eq("teamId", teamId))
      .take(TEAM_DELETE_ACCESS_BATCH),
  ]);
  for (const member of members) await ctx.db.delete(member._id);
  for (const invite of invites) await ctx.db.delete(invite._id);
  return members.length + invites.length;
}

export const deleteTeam = mutation({
  args: { teamId: v.id("teams") },
  handler: async (ctx, args) => {
    await requireTeamAccess(ctx, args.teamId, "owner");
    const subscriptionState = await getTeamSubscriptionState(ctx, args.teamId);
    if (subscriptionState.hasPaidSubscription) {
      throw new ConvexError(
        "Cannot delete a team with an active subscription. Cancel billing first in team settings.",
      );
    }
    // Keep the owner's trial or subscription history: one trial per person.
    await recordTrialOrPlan(ctx, subscriptionState.team);

    await deleteTeamAccessBatch(ctx, args.teamId);
    const storage = await findTeamStorage(ctx, args.teamId);
    if (storage) await ctx.db.delete(storage._id);
    await ctx.db.delete(args.teamId);
    await ctx.scheduler.runAfter(0, internal.teams.continueTeamDelete, args);
  },
});

export const continueTeamDelete = internalMutation({
  args: { teamId: v.id("teams") },
  handler: async (ctx, args) => {
    if (await ctx.db.get(args.teamId)) return;
    if ((await deleteTeamAccessBatch(ctx, args.teamId)) === 0) {
      const project = await ctx.db
        .query("projects")
        .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
        .first();
      if (!project) return;
      await runSubtreeDeleteBatch(ctx, args.teamId, project._id);
    }
    await ctx.scheduler.runAfter(0, internal.teams.continueTeamDelete, args);
  },
});
