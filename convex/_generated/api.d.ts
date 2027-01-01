/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as accessTokens from "../accessTokens.js";
import type * as activation from "../activation.js";
import type * as activationRules from "../activationRules.js";
import type * as agentHttp from "../agentHttp.js";
import type * as agentScopes from "../agentScopes.js";
import type * as apiKeys from "../apiKeys.js";
import type * as assetPreviews from "../assetPreviews.js";
import type * as assetTypes from "../assetTypes.js";
import type * as auth from "../auth.js";
import type * as billing from "../billing.js";
import type * as billingHelpers from "../billingHelpers.js";
import type * as bucketCleanup from "../bucketCleanup.js";
import type * as checkoutTerms from "../checkoutTerms.js";
import type * as comments from "../comments.js";
import type * as cronLocks from "../cronLocks.js";
import type * as crons from "../crons.js";
import type * as desktopAuth from "../desktopAuth.js";
import type * as desktopHttp from "../desktopHttp.js";
import type * as desktopRelease from "../desktopRelease.js";
import type * as drawings from "../drawings.js";
import type * as emailTemplates from "../emailTemplates.js";
import type * as functions from "../functions.js";
import type * as http from "../http.js";
import type * as lifecycleEmails from "../lifecycleEmails.js";
import type * as migrations from "../migrations.js";
import type * as mux from "../mux.js";
import type * as muxActions from "../muxActions.js";
import type * as opsStats from "../opsStats.js";
import type * as planRank from "../planRank.js";
import type * as polarClient from "../polarClient.js";
import type * as projectAssetActions from "../projectAssetActions.js";
import type * as projectAssets from "../projectAssets.js";
import type * as projects from "../projects.js";
import type * as refundPolicy from "../refundPolicy.js";
import type * as refunds from "../refunds.js";
import type * as resend from "../resend.js";
import type * as s3 from "../s3.js";
import type * as s3Multipart from "../s3Multipart.js";
import type * as scriptCuts from "../scriptCuts.js";
import type * as scriptDeletion from "../scriptDeletion.js";
import type * as scriptEmails from "../scriptEmails.js";
import type * as scriptModel from "../scriptModel.js";
import type * as scriptNotes from "../scriptNotes.js";
import type * as scriptReview from "../scriptReview.js";
import type * as scriptSending from "../scriptSending.js";
import type * as scripts from "../scripts.js";
import type * as search from "../search.js";
import type * as searchEntries from "../searchEntries.js";
import type * as searchText from "../searchText.js";
import type * as security from "../security.js";
import type * as shareAccess from "../shareAccess.js";
import type * as shareLinks from "../shareLinks.js";
import type * as teams from "../teams.js";
import type * as uploadLimits from "../uploadLimits.js";
import type * as videoActions from "../videoActions.js";
import type * as videoDeletion from "../videoDeletion.js";
import type * as videoMedia from "../videoMedia.js";
import type * as videoPipeline_bucketDelivery from "../videoPipeline/bucketDelivery.js";
import type * as videoPipeline_contracts from "../videoPipeline/contracts.js";
import type * as videoPipeline_external from "../videoPipeline/external.js";
import type * as videoPipeline_mux from "../videoPipeline/mux.js";
import type * as videoPresence from "../videoPresence.js";
import type * as videoProcessing from "../videoProcessing.js";
import type * as videoPublicWatch from "../videoPublicWatch.js";
import type * as videoReviews from "../videoReviews.js";
import type * as videoStacks from "../videoStacks.js";
import type * as videoSubmission from "../videoSubmission.js";
import type * as videoUploadRules from "../videoUploadRules.js";
import type * as videoUploadSessions from "../videoUploadSessions.js";
import type * as videoUploadStorage from "../videoUploadStorage.js";
import type * as videoUploads from "../videoUploads.js";
import type * as videos from "../videos.js";
import type * as visits from "../visits.js";
import type * as workspace from "../workspace.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  accessTokens: typeof accessTokens;
  activation: typeof activation;
  activationRules: typeof activationRules;
  agentHttp: typeof agentHttp;
  agentScopes: typeof agentScopes;
  apiKeys: typeof apiKeys;
  assetPreviews: typeof assetPreviews;
  assetTypes: typeof assetTypes;
  auth: typeof auth;
  billing: typeof billing;
  billingHelpers: typeof billingHelpers;
  bucketCleanup: typeof bucketCleanup;
  checkoutTerms: typeof checkoutTerms;
  comments: typeof comments;
  cronLocks: typeof cronLocks;
  crons: typeof crons;
  desktopAuth: typeof desktopAuth;
  desktopHttp: typeof desktopHttp;
  desktopRelease: typeof desktopRelease;
  drawings: typeof drawings;
  emailTemplates: typeof emailTemplates;
  functions: typeof functions;
  http: typeof http;
  lifecycleEmails: typeof lifecycleEmails;
  migrations: typeof migrations;
  mux: typeof mux;
  muxActions: typeof muxActions;
  opsStats: typeof opsStats;
  planRank: typeof planRank;
  polarClient: typeof polarClient;
  projectAssetActions: typeof projectAssetActions;
  projectAssets: typeof projectAssets;
  projects: typeof projects;
  refundPolicy: typeof refundPolicy;
  refunds: typeof refunds;
  resend: typeof resend;
  s3: typeof s3;
  s3Multipart: typeof s3Multipart;
  scriptCuts: typeof scriptCuts;
  scriptDeletion: typeof scriptDeletion;
  scriptEmails: typeof scriptEmails;
  scriptModel: typeof scriptModel;
  scriptNotes: typeof scriptNotes;
  scriptReview: typeof scriptReview;
  scriptSending: typeof scriptSending;
  scripts: typeof scripts;
  search: typeof search;
  searchEntries: typeof searchEntries;
  searchText: typeof searchText;
  security: typeof security;
  shareAccess: typeof shareAccess;
  shareLinks: typeof shareLinks;
  teams: typeof teams;
  uploadLimits: typeof uploadLimits;
  videoActions: typeof videoActions;
  videoDeletion: typeof videoDeletion;
  videoMedia: typeof videoMedia;
  "videoPipeline/bucketDelivery": typeof videoPipeline_bucketDelivery;
  "videoPipeline/contracts": typeof videoPipeline_contracts;
  "videoPipeline/external": typeof videoPipeline_external;
  "videoPipeline/mux": typeof videoPipeline_mux;
  videoPresence: typeof videoPresence;
  videoProcessing: typeof videoProcessing;
  videoPublicWatch: typeof videoPublicWatch;
  videoReviews: typeof videoReviews;
  videoStacks: typeof videoStacks;
  videoSubmission: typeof videoSubmission;
  videoUploadRules: typeof videoUploadRules;
  videoUploadSessions: typeof videoUploadSessions;
  videoUploadStorage: typeof videoUploadStorage;
  videoUploads: typeof videoUploads;
  videos: typeof videos;
  visits: typeof visits;
  workspace: typeof workspace;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  migrations: import("@convex-dev/migrations/_generated/component.js").ComponentApi<"migrations">;
  presence: import("@convex-dev/presence/_generated/component.js").ComponentApi<"presence">;
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
};
