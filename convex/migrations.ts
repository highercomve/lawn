import { Migrations } from "@convex-dev/migrations";
import { components, internal } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { internalQuery } from "./_generated/server";
import { findFolderStats, internalMutation, latestFolderVideos } from "./functions";
import { countTeamStorageBytes, findTeamStorage, recordTrialOrPlan } from "./billingHelpers";
import { uniqueTeamSlug } from "./teams";
import { syncFolderEntry, syncVideoEntry } from "./searchEntries";

export const migrations = new Migrations<DataModel>(components.migrations, { internalMutation });

// Index folders and videos written before the search triggers existed.
export const indexFoldersForSearch = migrations.define({
  table: "projects",
  migrateOne: async (ctx, project) => {
    await syncFolderEntry(ctx, project._id, project);
  },
});

export const indexVideosForSearch = migrations.define({
  table: "videos",
  migrateOne: async (ctx, video) => {
    await syncVideoEntry(ctx, video._id, video);
  },
});

// Record the trial or subscription history of teams from before the
// freeTrials table, so deleting such a team never gives its owner a new trial.
export const recordFreeTrials = migrations.define({
  table: "teams",
  migrateOne: async (ctx, team) => {
    await recordTrialOrPlan(ctx, team);
  },
});

export const setCommentTeams = migrations.define({
  table: "comments",
  migrateOne: async (ctx, comment) => {
    const video = await ctx.db.get(comment.videoId);
    const project = video && (await ctx.db.get(video.projectId));
    if (project && project.teamId !== comment.teamId) return { teamId: project.teamId };
  },
});

export const countVideoComments = migrations.define({
  table: "videos",
  batchSize: 1,
  migrateOne: async (ctx, video) => {
    if (video.commentCount !== undefined) return;
    const comments = ctx.db
      .query("comments")
      .withIndex("by_video", (q) => q.eq("videoId", video._id));
    const iterator = comments[Symbol.asyncIterator]();
    let commentCount = 0;
    while (!(await iterator.next()).done) commentCount++;
    return { commentCount };
  },
});

export const countTeamStorage = migrations.define({
  table: "teams",
  batchSize: 1,
  migrateOne: async (ctx, team) => {
    if (await findTeamStorage(ctx, team._id)) return;
    await ctx.db.insert("teamStorage", {
      teamId: team._id,
      usedBytes: await countTeamStorageBytes(ctx, team._id),
    });
  },
});

export const countFolders = migrations.define({
  table: "projects",
  batchSize: 1,
  migrateOne: async (ctx, project) => {
    if (await findFolderStats(ctx, project._id)) return;
    let videoCount = 0;
    let subfolderCount = 0;
    let lastUploadedAt: number | undefined;
    for await (const video of latestFolderVideos(ctx, project._id)) {
      lastUploadedAt ??= video._creationTime;
      videoCount++;
    }
    const children = ctx.db
      .query("projects")
      .withIndex("by_team_and_parent", (q) =>
        q.eq("teamId", project.teamId).eq("parentId", project._id),
      );
    const iterator = children[Symbol.asyncIterator]();
    while (!(await iterator.next()).done) subfolderCount++;
    await ctx.db.insert("folderStats", {
      projectId: project._id,
      videoCount,
      subfolderCount,
      lastUploadedAt,
    });
  },
});

export const repairEmptyTeamSlugs = migrations.define({
  table: "teams",
  migrateOne: async (ctx, team) => {
    if (!/^(?:-\d+)?$/.test(team.slug)) return;
    return { slug: await uniqueTeamSlug(ctx, team.name) };
  },
});

const series = [
  internal.migrations.indexFoldersForSearch,
  internal.migrations.indexVideosForSearch,
  internal.migrations.recordFreeTrials,
  internal.migrations.setCommentTeams,
  internal.migrations.countVideoComments,
  internal.migrations.countTeamStorage,
  internal.migrations.countFolders,
  internal.migrations.repairEmptyTeamSlugs,
];

// Runs after every deploy; finished migrations are skipped. They go on in the
// background one after another, and a failed one holds up the rest.
export const runAll = migrations.runner(series);

// How far the series is, for the deploy scripts: runAll itself never fails.
export const status = internalQuery({
  args: {},
  handler: async (ctx) => {
    const statuses = await migrations.getStatus(ctx, { migrations: series });
    return statuses.map(({ name, state, error }) => ({ name, state, error }));
  },
});
