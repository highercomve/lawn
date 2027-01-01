import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const searchEntryFields = {
  teamId: v.id("teams"),
  // The folder itself for folder entries; the containing folder for videos.
  projectId: v.id("projects"),
  title: v.string(),
  searchText: v.string(),
  // Source document's _creationTime, so backfilled entries sort correctly.
  sortAt: v.number(),
};

export const strokeValidator = v.object({
  tool: v.union(v.literal("pen"), v.literal("arrow"), v.literal("box")),
  color: v.union(v.literal("red"), v.literal("yellow"), v.literal("green"), v.literal("white")),
  // x, y, x, y… from 0 to 1 across the picture. Arrows and boxes have two points.
  points: v.array(v.number()),
});

export const sceneValidator = v.object({
  // Made by the editor; stays the same across versions so notes and changes line up.
  id: v.string(),
  picture: v.string(),
  sound: v.string(),
  frameId: v.optional(v.id("scriptFrames")),
  // How long the scene lasts, when someone set it. Otherwise it is estimated.
  seconds: v.optional(v.number()),
});

export default defineSchema({
  // Scripts (docs/plans/scripts.md). Scenes live in scriptBodies, so lists and
  // history never read whole scripts.
  scripts: defineTable({
    projectId: v.id("projects"),
    teamId: v.id("teams"),
    title: v.string(),
    draftBodyId: v.id("scriptBodies"),
    // Goes up with every save; a save based on an older one is refused.
    draftRevision: v.number(),
    sceneCount: v.number(),
    // Size of its storyboard pictures; counts towards the team's storage.
    pictureBytes: v.number(),
    updatedAt: v.number(),
    updatedByName: v.string(),
    // The last version sent for review; 0 before the first.
    latestVersion: v.number(),
    // draftRevision when that version was sent.
    sentRevision: v.number(),
    // Set when deletion starts. The script counts as gone from then on.
    deletingAt: v.optional(v.number()),
  }).index("by_project", ["projectId"]),
  scriptBodies: defineTable({
    scriptId: v.optional(v.id("scripts")),
    scenes: v.array(sceneValidator),
  }).index("by_script", ["scriptId"]),
  // What was sent for review. Never changed afterwards.
  scriptVersions: defineTable({
    scriptId: v.id("scripts"),
    number: v.number(),
    title: v.string(),
    bodyId: v.id("scriptBodies"),
    message: v.optional(v.string()),
    sentByClerkId: v.string(),
    sentByName: v.string(),
    sentByEmail: v.string(),
    sentAt: v.number(),
  }).index("by_script_and_number", ["scriptId", "number"]),
  scriptReviewers: defineTable({
    scriptId: v.id("scripts"),
    email: v.string(),
    name: v.optional(v.string()),
    removedAt: v.optional(v.number()),
    lastOpenedAt: v.optional(v.number()),
  }).index("by_script_and_email", ["scriptId", "email"]),
  // Who was asked about each version, whether the email left, and their answer.
  scriptRequests: defineTable({
    scriptId: v.id("scripts"),
    versionNumber: v.number(),
    reviewerId: v.id("scriptReviewers"),
    deliveryState: v.union(v.literal("queued"), v.literal("sent"), v.literal("failed")),
    deliveryAt: v.number(),
    cancelledAt: v.optional(v.number()),
    outcome: v.optional(v.union(v.literal("approved"), v.literal("changes_requested"))),
    note: v.optional(v.string()),
    decidedAt: v.optional(v.number()),
  })
    .index("by_script_and_version", ["scriptId", "versionNumber"])
    .index("by_reviewer_and_version", ["reviewerId", "versionNumber"]),
  // The links in review emails. Only a digest is kept.
  scriptReviewLinks: defineTable({
    reviewerId: v.id("scriptReviewers"),
    tokenDigest: v.string(),
    expiresAt: v.number(),
  })
    .index("by_token_digest", ["tokenDigest"])
    .index("by_reviewer", ["reviewerId"]),
  scriptNotes: defineTable({
    scriptId: v.id("scripts"),
    versionNumber: v.number(),
    // Missing means a note on the whole script.
    sceneId: v.optional(v.string()),
    parentId: v.optional(v.id("scriptNotes")),
    // Exactly one of these wrote it.
    memberClerkId: v.optional(v.string()),
    reviewerId: v.optional(v.id("scriptReviewers")),
    authorName: v.string(),
    text: v.string(),
    resolvedAt: v.optional(v.number()),
    drawingId: v.optional(v.id("drawings")),
  })
    .index("by_script", ["scriptId"])
    .index("by_drawing", ["drawingId"]),
  // What people draw on a picture, apart from their notes so that reading a
  // thread stays light. Belongs to a video or a script.
  drawings: defineTable({
    videoId: v.optional(v.id("videos")),
    scriptId: v.optional(v.id("scripts")),
    // The storyboard picture it was drawn on.
    frameId: v.optional(v.id("scriptFrames")),
    strokes: v.array(strokeValidator),
  })
    .index("by_video", ["videoId"])
    .index("by_script", ["scriptId"]),
  // Which version of a script a cut follows. One per version stack of the cut.
  scriptCuts: defineTable({
    scriptId: v.id("scripts"),
    stackId: v.id("videos"),
    versionNumber: v.number(),
  })
    .index("by_script", ["scriptId"])
    .index("by_stack", ["stackId"]),
  // Storyboard pictures, in Convex file storage.
  scriptFrames: defineTable({
    scriptId: v.id("scripts"),
    storageId: v.id("_storage"),
    size: v.number(),
  })
    .index("by_script", ["scriptId"])
    .index("by_storage_id", ["storageId"]),
  projectAssets: defineTable({
    projectId: v.id("projects"),
    // Missing means the root of the project's Assets.
    folderId: v.optional(v.id("projectAssetFolders")),
    owner: v.string(),
    filename: v.string(),
    size: v.number(),
    key: v.string(),
    ready: v.boolean(),
  })
    .index("by_project", ["projectId", "ready"])
    .index("by_folder_name", ["projectId", "folderId", "ready", "filename"]),
  // A playable copy (HLS) of a video asset the viewer can't play as-is, made
  // on demand: at most one per asset file, under `<sourceKey>.preview/`.
  assetPreviews: defineTable({
    sourceKey: v.string(),
    projectId: v.id("projects"),
    provider: v.union(v.literal("chunkify"), v.literal("coconut")),
    status: v.union(v.literal("preparing"), v.literal("ready"), v.literal("failed")),
    jobId: v.optional(v.string()),
    output: v.optional(
      v.object({ prefix: v.string(), playlistKey: v.string(), posterKey: v.string() }),
    ),
    attempts: v.number(),
    requestedBy: v.string(),
  }).index("by_sourceKey", ["sourceKey"]),
  projectAssetFolders: defineTable({
    projectId: v.id("projects"),
    // Missing means a top-level folder.
    parentId: v.optional(v.id("projectAssetFolders")),
    name: v.string(),
    createdBy: v.string(),
  }).index("by_parent", ["projectId", "parentId", "name"]),
  teams: defineTable({
    name: v.string(),
    slug: v.string(),
    ownerClerkId: v.string(),
    plan: v.union(
      v.literal("basic"),
      v.literal("pro"),
      v.literal("studio"),
      v.literal("free"),
      v.literal("team"),
    ),
    // Deprecated: Stripe billing from before the move to Polar. Kept optional
    // so existing rows still validate; nothing reads them anymore.
    stripeCustomerId: v.optional(v.string()),
    stripeSubscriptionId: v.optional(v.string()),
    stripePriceId: v.optional(v.string()),
    // Polar billing, kept in sync by the Polar webhook (see polarBilling.ts).
    // The team's _id is the Polar customer's external ID.
    polarCustomerId: v.optional(v.string()),
    polarSubscriptionId: v.optional(v.string()),
    polarProductId: v.optional(v.string()),
    // Unix seconds.
    billingPeriodEnd: v.optional(v.number()),
    billingCancelAtPeriodEnd: v.optional(v.boolean()),
    billingStatus: v.optional(v.string()),
    // Complimentary plan: set by an operator (billing:setTeamCompPlan, admin
    // key only), or the no-card trial a new team gets (see trialEndsAt). While
    // it counts, the team has this plan without paying. Polar syncing leaves an
    // operator's comp alone; starting to pay ends only the no-card trial.
    compPlan: v.optional(v.union(v.literal("basic"), v.literal("pro"), v.literal("studio"))),
    compNote: v.optional(v.string()),
    // When set (ms), the comp plan stops counting then; billing.expireCompPlans
    // (hourly) clears the fields afterwards.
    compUntil: v.optional(v.number()),
    // The no-card trial (ms): a Basic comp plan with compUntil equal to this.
    // Kept after the trial ends. Who used a trial is in freeTrials.
    trialEndsAt: v.optional(v.number()),
    // Activation milestones (ms) that no other row records.
    checkoutStartedAt: v.optional(v.number()),
    subscribedAt: v.optional(v.number()),
    // First time Polar reported the subscription "active" (ms): normally the
    // first payment (a 100% discount code is active at $0; the refund policy
    // then finds nothing to refund). A Polar trial never sets it. The refund
    // link depends on it.
    firstPaidAt: v.optional(v.number()),
    // When Polar last changed the subscription (ms). Older events are ignored.
    polarSubscriptionModifiedAt: v.optional(v.number()),
  })
    .index("by_slug", ["slug"])
    .index("by_polar_subscription_id", ["polarSubscriptionId"])
    .index("by_comp_until", ["compUntil"]),

  // Bytes stored by a team's videos and assets, kept current by triggers in
  // functions.ts. Apart from the team row, which every access check reads: an
  // upload must not re-run every open query. No row until
  // migrations.countTeamStorage has run for the team.
  teamStorage: defineTable({
    teamId: v.id("teams"),
    usedBytes: v.number(),
  }).index("by_team_id", ["teamId"]),

  // What a folder's card shows, kept current by triggers in functions.ts, and
  // apart from the project row for the same reason. No row until
  // migrations.countFolders has run for the folder.
  folderStats: defineTable({
    projectId: v.id("projects"),
    // Latest versions only, like the folder's page.
    videoCount: v.number(),
    subfolderCount: v.number(),
    lastUploadedAt: v.optional(v.number()),
  }).index("by_project_id", ["projectId"]),

  // One row per person who used the no-card trial, or paid on a team they
  // later deleted, so each gets one trial even after deleting the team
  // (billingHelpers.startFreeTrial, recordTrialOrPlan). teamId and
  // startedAt are for operators looking into a case.
  freeTrials: defineTable({
    userClerkId: v.string(),
    teamId: v.id("teams"),
    startedAt: v.number(),
  }).index("by_user", ["userClerkId"]),

  // First visits per channel per day (visits.ts): one counter row per UTC day
  // and channel key such as "ref:instagram-dm". Anonymous; compared with
  // signups per channel in the growth report.
  visitCounts: defineTable({
    day: v.string(),
    key: v.string(),
    count: v.number(),
  }).index("by_day_and_key", ["day", "key"]),

  // One row per signed-in person: where they came from and when they were last
  // seen. Written by activation.touch from the dashboard.
  userActivity: defineTable({
    userClerkId: v.string(),
    email: v.string(),
    name: v.string(),
    firstSeenAt: v.number(),
    lastSeenAt: v.number(),
    device: v.optional(v.union(v.literal("mobile"), v.literal("desktop"))),
    // First visit before signing up, captured in the browser.
    source: v.optional(
      v.object({
        ref: v.optional(v.string()),
        utmSource: v.optional(v.string()),
        utmMedium: v.optional(v.string()),
        utmCampaign: v.optional(v.string()),
        referrer: v.optional(v.string()),
        landingPath: v.optional(v.string()),
        firstVisitAt: v.optional(v.number()),
      }),
    ),
    // Secret for the unsubscribe link in help emails.
    emailToken: v.string(),
    emailOptOut: v.optional(v.boolean()),
  })
    .index("by_user_clerk_id", ["userClerkId"])
    .index("by_email_token", ["emailToken"]),

  // Help emails sent to a person (lifecycleEmails.ts). One row per send, so
  // each kind goes out at most once.
  lifecycleEmails: defineTable({
    userClerkId: v.string(),
    kind: v.string(),
    teamId: v.optional(v.id("teams")),
    email: v.string(),
    sentAt: v.number(),
    // claimed: reserved, send not finished; sent: Resend accepted it; failed.
    status: v.union(v.literal("claimed"), v.literal("sent"), v.literal("failed")),
    error: v.optional(v.string()),
    resendId: v.optional(v.string()),
  })
    .index("by_user_clerk_id_and_kind", ["userClerkId", "kind"])
    .index("by_sent_at", ["sentAt"]),

  teamMembers: defineTable({
    teamId: v.id("teams"),
    userClerkId: v.string(),
    userEmail: v.string(),
    userName: v.string(),
    userAvatarUrl: v.optional(v.string()),
    role: v.union(v.literal("owner"), v.literal("admin"), v.literal("member"), v.literal("viewer")),
  })
    .index("by_team", ["teamId"])
    .index("by_user", ["userClerkId"])
    .index("by_team_and_user", ["teamId", "userClerkId"])
    .index("by_team_and_email", ["teamId", "userEmail"]),

  teamInvites: defineTable({
    teamId: v.id("teams"),
    email: v.string(),
    role: v.union(v.literal("admin"), v.literal("member"), v.literal("viewer")),
    invitedByClerkId: v.string(),
    invitedByName: v.string(),
    token: v.string(),
    expiresAt: v.number(),
  })
    .index("by_team", ["teamId"])
    .index("by_email", ["email"])
    .index("by_token", ["token"])
    .index("by_team_and_email", ["teamId", "email"]),

  projects: defineTable({
    teamId: v.id("teams"),
    name: v.string(),
    description: v.optional(v.string()),
    // Self-reference for nested folders. undefined/missing == top-level (a root
    // folder). Existing rows have no parentId, so they are already roots and no
    // backfill is needed.
    parentId: v.optional(v.id("projects")),
  })
    // Kept: team-wide flat listing (storage usage, team deletion).
    .index("by_team", ["teamId"])
    // Lists the children of a folder, or — with parentId == undefined — the
    // roots of a team.
    .index("by_team_and_parent", ["teamId", "parentId"]),

  videos: defineTable({
    projectId: v.id("projects"),
    uploadedByClerkId: v.string(),
    uploaderName: v.string(),
    title: v.string(),
    description: v.optional(v.string()),
    visibility: v.union(v.literal("public"), v.literal("private")),
    publicId: v.string(),
    // When false, public viewers only ever see the latest ready version and the
    // version switcher is hidden. Unset/true means viewers can browse versions.
    // Kept consistent across every version in a stack (see setPublicVersionBrowsing).
    allowPublicVersionBrowsing: v.optional(v.boolean()),
    externalProcessing: v.optional(
      v.object({
        provider: v.union(v.literal("coconut"), v.literal("chunkify")),
        attempt: v.string(),
        jobId: v.optional(v.string()),
      }),
    ),
    bucketPlayback: v.optional(
      v.object({
        prefix: v.string(),
        playlistKey: v.string(),
        posterKey: v.string(),
      }),
    ),
    // Mux video references
    // Deprecated: from when browsers uploaded straight to Mux. Kept optional so
    // old rows still validate; nothing reads it anymore.
    muxUploadId: v.optional(v.string()),
    muxAssetId: v.optional(v.string()),
    muxPlaybackId: v.optional(v.string()),
    muxAssetStatus: v.optional(
      v.union(v.literal("preparing"), v.literal("ready"), v.literal("errored")),
    ),
    // Deprecated: older deployments stored this on videos. Keep it optional
    // until those rows have been migrated; active presence uses component rooms.
    presenceRoomToken: v.optional(v.string()),
    // Metadata
    s3Key: v.optional(v.string()),
    s3MultipartUploadId: v.optional(v.string()),
    s3MultipartPartSizeBytes: v.optional(v.number()),
    s3MultipartPartCount: v.optional(v.number()),
    uploadUpdatedAt: v.optional(v.number()),
    muxLastPolledAt: v.optional(v.number()),
    duration: v.optional(v.number()),
    thumbnailUrl: v.optional(v.string()),
    fileSize: v.optional(v.number()),
    contentType: v.optional(v.string()),
    uploadError: v.optional(v.string()),
    // Comments and replies on this version, kept current by a trigger in
    // functions.ts. Missing until migrations.countVideoComments has run for it.
    commentCount: v.optional(v.number()),
    status: v.union(
      v.literal("uploading"),
      v.literal("processing"),
      v.literal("ready"),
      v.literal("failed"),
    ),
    workflowStatus: v.union(v.literal("review"), v.literal("rework"), v.literal("done")),
    // Existing rows are implicit v1 videos. These fields are materialized when
    // the first additional version is created, so no backfill is required.
    // versionStackId is an opaque stable identity and can keep referencing a
    // deleted original v1 row.
    versionStackId: v.optional(v.id("videos")),
    versionNumber: v.optional(v.number()),
    supersededByVideoId: v.optional(v.id("videos")),
  })
    .index("by_project", ["projectId"])
    .index("by_project_and_superseded_by_video_id", ["projectId", "supersededByVideoId"])
    .index("by_project_id_and_superseded_by_video_id_and_title", [
      "projectId",
      "supersededByVideoId",
      "title",
    ])
    .index("by_version_stack_id_and_version_number", ["versionStackId", "versionNumber"])
    .index("by_superseded_by_video_id", ["supersededByVideoId"])
    .index("by_public_id", ["publicId"])
    .index("by_mux_asset_id", ["muxAssetId"])
    .index("by_mux_playback_id", ["muxPlaybackId"])
    .index("by_status_and_upload_updated_at", ["status", "uploadUpdatedAt"])
    .index("by_status_and_mux_last_polled_at", ["status", "muxLastPolledAt"]),

  // 14-day money-back guarantee (convex/refunds.ts). A pending or completed
  // row blocks any further refund for the same user, team or email.
  refundRequests: defineTable({
    teamId: v.id("teams"),
    userClerkId: v.string(),
    emailKey: v.string(),
    status: v.union(v.literal("pending"), v.literal("completed"), v.literal("failed")),
    polarOrderId: v.optional(v.string()),
    amount: v.optional(v.number()),
    currency: v.optional(v.string()),
    reason: v.optional(v.string()),
    error: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_user_clerk_id", ["userClerkId"])
    .index("by_team_id", ["teamId"])
    .index("by_email_key", ["emailKey"]),

  cronLocks: defineTable({
    name: v.string(),
    owner: v.string(),
    expiresAt: v.number(),
  }).index("by_name", ["name"]),

  comments: defineTable({
    videoId: v.id("videos"),
    userClerkId: v.string(),
    userName: v.string(),
    userAvatarUrl: v.optional(v.string()),
    text: v.string(),
    timestampSeconds: v.number(),
    parentId: v.optional(v.id("comments")),
    resolved: v.boolean(),
    // Set when a share-link viewer commented without signing in. userClerkId is
    // then "guest:<share grant id>", not a Clerk user.
    isGuest: v.optional(v.boolean()),
    // The team that owns the video, for the inbox. Missing on comments written
    // before migrations.setCommentTeams.
    teamId: v.optional(v.id("teams")),
    // Set when someone asked by email commented through their personal link.
    reviewId: v.optional(v.id("videoReviews")),
    drawingId: v.optional(v.id("drawings")),
  })
    .index("by_team_id_and_parent_id_and_resolved", ["teamId", "parentId", "resolved"])
    .index("by_video", ["videoId"])
    .index("by_video_and_timestamp", ["videoId", "timestampSeconds"])
    .index("by_review", ["reviewId"])
    .index("by_parent", ["parentId"]),

  // Desktop app sign-in, device-code style: the app shows a code, a signed-in
  // user approves it on the website, and the app claims a session. Codes are
  // stored only as SHA-256 hashes.
  desktopLinkRequests: defineTable({
    deviceCodeHash: v.string(),
    userCode: v.string(),
    deviceName: v.string(),
    expiresAt: v.number(),
    status: v.union(
      v.literal("pending"),
      v.literal("approved"),
      v.literal("denied"),
      v.literal("claimed"),
    ),
    userClerkId: v.optional(v.string()),
    userName: v.optional(v.string()),
    userEmail: v.optional(v.string()),
    userPictureUrl: v.optional(v.string()),
  })
    .index("by_device_code_hash", ["deviceCodeHash"])
    .index("by_user_code", ["userCode"])
    .index("by_expires_at", ["expiresAt"]),

  // A signed-in desktop app. The app holds the refresh token (stored here only
  // as a hash) and trades it for short-lived access tokens.
  desktopSessions: defineTable({
    userClerkId: v.string(),
    userName: v.string(),
    userEmail: v.string(),
    userPictureUrl: v.optional(v.string()),
    deviceName: v.string(),
    refreshTokenHash: v.string(),
    lastUsedAt: v.number(),
    revokedAt: v.optional(v.number()),
  })
    .index("by_refresh_token_hash", ["refreshTokenHash"])
    .index("by_user", ["userClerkId"]),

  // A personal API key for AI agents (MCP, docs/mcp.md). The key is shown once
  // at creation and stored only as a SHA-256 hash. An agent trades it for
  // short-lived access tokens limited to `scopes` (agentHttp.ts).
  apiKeys: defineTable({
    userClerkId: v.string(),
    userName: v.string(),
    userEmail: v.string(),
    userPictureUrl: v.optional(v.string()),
    name: v.string(),
    scopes: v.array(
      v.union(v.literal("comments:read"), v.literal("comments:write"), v.literal("versions:write")),
    ),
    keyHash: v.string(),
    // The first characters of the key, for telling keys apart in the list.
    prefix: v.string(),
    lastUsedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
  })
    .index("by_key_hash", ["keyHash"])
    .index("by_user", ["userClerkId"]),

  shareLinks: defineTable({
    videoId: v.id("videos"),
    token: v.string(),
    createdByClerkId: v.string(),
    createdByName: v.string(),
    expiresAt: v.optional(v.number()),
    allowDownload: v.boolean(),
    password: v.optional(v.string()),
    passwordHash: v.optional(v.string()),
    failedAccessAttempts: v.optional(v.number()),
    lockedUntil: v.optional(v.number()),
    viewCount: v.number(),
    // A personal link, emailed to one person who can approve with it. Members
    // never see its token (shareLinks.list).
    reviewer: v.optional(v.object({ email: v.string(), name: v.optional(v.string()) })),
    // The request it belongs to. Only that request's current link answers it.
    reviewId: v.optional(v.id("videoReviews")),
  })
    .index("by_token", ["token"])
    .index("by_video", ["videoId"]),

  // Who was asked to approve a cut, and what they said (videoReviews.ts).
  videoReviews: defineTable({
    videoId: v.id("videos"),
    // Missing once their access ended.
    shareLinkId: v.optional(v.id("shareLinks")),
    email: v.string(),
    name: v.optional(v.string()),
    message: v.optional(v.string()),
    sentByClerkId: v.string(),
    sentByName: v.string(),
    sentByEmail: v.string(),
    sentAt: v.number(),
    deliveryState: v.union(v.literal("queued"), v.literal("sent"), v.literal("failed")),
    deliveryAt: v.number(),
    lastOpenedAt: v.optional(v.number()),
    // Ended before they answered: no longer counts.
    cancelledAt: v.optional(v.number()),
    outcome: v.optional(v.union(v.literal("approved"), v.literal("changes_requested"))),
    note: v.optional(v.string()),
    decidedAt: v.optional(v.number()),
  }).index("by_video", ["videoId"]),

  shareAccessGrants: defineTable({
    shareLinkId: v.id("shareLinks"),
    token: v.string(),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index("by_token", ["token"])
    .index("by_share_link", ["shareLinkId"])
    .index("by_expires_at", ["expiresAt"]),

  // Command palette search index for folders and the latest version of each
  // video. Maintained by triggers in convex/functions.ts.
  searchEntries: defineTable(
    v.union(
      v.object({ kind: v.literal("folder"), ...searchEntryFields }),
      v.object({ kind: v.literal("video"), videoId: v.id("videos"), ...searchEntryFields }),
    ),
  )
    .index("by_kind_and_project_id", ["kind", "projectId"])
    .index("by_video_id", ["videoId"])
    .index("by_team_id_and_kind_and_sort_at", ["teamId", "kind", "sortAt"])
    .searchIndex("search_search_text", {
      searchField: "searchText",
      filterFields: ["teamId"],
    }),
});
