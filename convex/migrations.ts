import { Migrations } from "@convex-dev/migrations";
import { components, internal } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { internalMutation } from "./functions";
import { recordTrialOrPlan } from "./billingHelpers";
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

// Runs after every deploy (scripts/vercel-build.sh); finished migrations are skipped.
export const runAll = migrations.runner([
  internal.migrations.indexFoldersForSearch,
  internal.migrations.indexVideosForSearch,
  internal.migrations.recordFreeTrials,
]);
