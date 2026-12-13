// Usage numbers for the operator dashboard (cutroom-ops ops), run with
// `scripts/deploy-prod.sh run opsStats:usage`. Internal only: no client can
// call it.
//
// Convex has no count operator, so this walks each table once. Every walk is
// capped at SCAN_CAP rows; `truncated` lists the tables that hit the cap, so
// the dashboard can say the numbers are partial. That is fine while cutroom
// is small; past the cap, switch these to denormalized counters.
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalQuery } from "./_generated/server";

const DAY = 24 * 60 * 60 * 1000;
export const SCAN_CAP = 20_000;

const windowed = v.object({ total: v.number(), last7: v.number(), last30: v.number() });

type Windowed = { total: number; last7: number; last30: number };

function counter(): Windowed {
  return { total: 0, last7: 0, last30: 0 };
}

function bump(c: Windowed, createdAt: number, now: number, amount = 1) {
  c.total += amount;
  if (createdAt >= now - 30 * DAY) c.last30 += amount;
  if (createdAt >= now - 7 * DAY) c.last7 += amount;
}

export const usage = internalQuery({
  args: { now: v.optional(v.number()) },
  returns: v.object({
    generatedAt: v.number(),
    truncated: v.array(v.string()),
    teams: windowed,
    projects: windowed,
    videos: windowed,
    videoBytes: windowed,
    videoSeconds: windowed,
    videosByStatus: v.record(v.string(), v.number()),
    assets: windowed,
    assetBytes: windowed,
    comments: windowed,
    clientComments: windowed,
    shareLinks: windowed,
    shareLinkViews: v.number(),
    linkOpens: windowed,
    emails: v.object({
      sent: windowed,
      failed: windowed,
      byKind: v.record(v.string(), v.number()),
    }),
    topTeamsByStorage: v.array(
      v.object({ name: v.string(), bytes: v.number(), videos: v.number(), assets: v.number() }),
    ),
  }),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const truncated: string[] = [];

    // Walks a table oldest-first, stopping at SCAN_CAP rows.
    async function scan<T extends { _creationTime: number }>(
      table: string,
      rows: AsyncIterable<T>,
      visit: (row: T) => void,
    ) {
      let seen = 0;
      for await (const row of rows) {
        if (seen >= SCAN_CAP) {
          truncated.push(table);
          return;
        }
        seen += 1;
        visit(row);
      }
    }

    const teams = counter();
    const teamNames = new Map<Id<"teams">, string>();
    await scan("teams", ctx.db.query("teams"), (team) => {
      bump(teams, team._creationTime, now);
      teamNames.set(team._id, team.name);
    });

    const projects = counter();
    const projectTeam = new Map<Id<"projects">, Id<"teams">>();
    await scan("projects", ctx.db.query("projects"), (project) => {
      bump(projects, project._creationTime, now);
      projectTeam.set(project._id, project.teamId);
    });

    const storage = new Map<Id<"teams">, { bytes: number; videos: number; assets: number }>();
    const teamStorage = (projectId: Id<"projects">) => {
      const teamId = projectTeam.get(projectId);
      if (!teamId) return null;
      let entry = storage.get(teamId);
      if (!entry) {
        entry = { bytes: 0, videos: 0, assets: 0 };
        storage.set(teamId, entry);
      }
      return entry;
    };

    const videos = counter();
    const videoBytes = counter();
    const videoSeconds = counter();
    const videosByStatus: Record<string, number> = {};
    await scan("videos", ctx.db.query("videos"), (video) => {
      bump(videos, video._creationTime, now);
      bump(videoBytes, video._creationTime, now, video.fileSize ?? 0);
      bump(videoSeconds, video._creationTime, now, video.duration ?? 0);
      videosByStatus[video.status] = (videosByStatus[video.status] ?? 0) + 1;
      const entry = teamStorage(video.projectId);
      if (entry) {
        entry.bytes += video.fileSize ?? 0;
        entry.videos += 1;
      }
    });

    const assets = counter();
    const assetBytes = counter();
    await scan("projectAssets", ctx.db.query("projectAssets"), (asset) => {
      if (!asset.ready) return;
      bump(assets, asset._creationTime, now);
      bump(assetBytes, asset._creationTime, now, asset.size);
      const entry = teamStorage(asset.projectId);
      if (entry) {
        entry.bytes += asset.size;
        entry.assets += 1;
      }
    });

    const comments = counter();
    const clientComments = counter();
    await scan("comments", ctx.db.query("comments"), (comment) => {
      bump(comments, comment._creationTime, now);
      if (comment.isGuest) bump(clientComments, comment._creationTime, now);
    });

    const shareLinks = counter();
    let shareLinkViews = 0;
    await scan("shareLinks", ctx.db.query("shareLinks"), (link) => {
      bump(shareLinks, link._creationTime, now);
      shareLinkViews += link.viewCount;
    });

    // Each grant is one viewer opening a review link.
    const linkOpens = counter();
    await scan("shareAccessGrants", ctx.db.query("shareAccessGrants"), (grant) => {
      bump(linkOpens, grant.createdAt, now);
    });

    const sent = counter();
    const failed = counter();
    const byKind: Record<string, number> = {};
    await scan("lifecycleEmails", ctx.db.query("lifecycleEmails"), (email) => {
      if (email.status === "sent") {
        bump(sent, email.sentAt, now);
        byKind[email.kind] = (byKind[email.kind] ?? 0) + 1;
      } else if (email.status === "failed") {
        bump(failed, email.sentAt, now);
      }
    });

    const topTeamsByStorage = [...storage.entries()]
      .map(([teamId, entry]) => ({ name: teamNames.get(teamId) ?? "?", ...entry }))
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, 10);

    return {
      generatedAt: now,
      truncated,
      teams,
      projects,
      videos,
      videoBytes,
      videoSeconds,
      videosByStatus,
      assets,
      assetBytes,
      comments,
      clientComments,
      shareLinks,
      shareLinkViews,
      linkOpens,
      emails: { sent, failed, byKind },
      topTeamsByStorage,
    };
  },
});

// First visits per channel key (visits.ts), summed over the last 90 days, 30
// and 7. Counter rows are one per day and key, so even busy months stay small.
export const visits = internalQuery({
  args: { now: v.optional(v.number()) },
  returns: v.object({
    truncated: v.boolean(),
    keys: v.array(
      v.object({ key: v.string(), last90: v.number(), last30: v.number(), last7: v.number() }),
    ),
  }),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const since90 = dayOf(now - 89 * DAY);
    const since30 = dayOf(now - 29 * DAY);
    const since7 = dayOf(now - 6 * DAY);
    const rows = await ctx.db
      .query("visitCounts")
      .withIndex("by_day_and_key", (q) => q.gte("day", since90))
      .take(SCAN_CAP + 1);
    const byKey = new Map<string, { key: string; last90: number; last30: number; last7: number }>();
    for (const row of rows.slice(0, SCAN_CAP)) {
      const entry = byKey.get(row.key) ?? { key: row.key, last90: 0, last30: 0, last7: 0 };
      entry.last90 += row.count;
      if (row.day >= since30) entry.last30 += row.count;
      if (row.day >= since7) entry.last7 += row.count;
      byKey.set(row.key, entry);
    }
    return {
      truncated: rows.length > SCAN_CAP,
      keys: [...byKey.values()].sort((a, b) => b.last90 - a.last90),
    };
  },
});
