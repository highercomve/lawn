// Rules shared by everything that touches scripts: limits, what a version's
// status is, and who a review link belongs to. Registers no Convex functions.
import { HOUR, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, v, type Infer } from "convex/values";
import { components } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireProjectAccess, requireUser } from "./auth";
import { sha256Hex } from "./accessTokens";
import { saveDrawing, type strokesValidator } from "./drawings";
import { sceneValidator } from "./schema";

export type Scene = Infer<typeof sceneValidator>;
export const outcomeValidator = v.union(v.literal("approved"), v.literal("changes_requested"));

export const LINK_LIFETIME_MS = 60 * 24 * 60 * 60 * 1000;
export const MAX_SCRIPTS_PER_PROJECT = 200;
export const MAX_VERSIONS = 100;
export const MAX_REVIEWERS_PER_SEND = 5;
export const MAX_FRAMES = 200;
export const MAX_FRAME_BYTES = 3 * 1024 * 1024;
const MAX_TITLE = 120;
const MAX_SCENES = 100;
const MAX_FIELD = 2000;
const MAX_SCRIPT_BYTES = 200 * 1024;
const MAX_NOTE = 2000;
// Reviewers stop before the team does, so the writer can always answer.
const MAX_REVIEWER_NOTES = 800;
export const MAX_NOTES = 1000;

export const scriptLimits = new RateLimiter(components.rateLimiter, {
  sendByTeam: { kind: "fixed window", rate: 60, period: HOUR },
  noteByReviewer: { kind: "fixed window", rate: 20, period: MINUTE },
  renewByReviewer: { kind: "fixed window", rate: 3, period: HOUR },
});

export function cleanTitle(title: string) {
  const cleaned = title.trim().replace(/\s+/g, " ");
  if (!cleaned) throw new ConvexError("Give the script a title.");
  if (cleaned.length > MAX_TITLE) {
    throw new ConvexError(`Shorten the title to ${MAX_TITLE} characters or fewer.`);
  }
  return cleaned;
}

export function cleanText(text: string, what: string) {
  const cleaned = text.trim();
  if (cleaned.length > MAX_NOTE) {
    throw new ConvexError(`Shorten the ${what} to 2,000 characters or fewer.`);
  }
  return cleaned;
}

export function cleanEmail(email: string) {
  const cleaned = email.trim().toLowerCase();
  if (cleaned.length > 254 || !/^[^\s@,;<>"]+@[^\s@.,;<>"]+(\.[^\s@.,;<>"]+)+$/.test(cleaned)) {
    throw new ConvexError(`"${email.trim().slice(0, 80)}" isn't an email address.`);
  }
  return cleaned;
}

/** Checks scenes before they are stored, including that every picture is this script's. */
export async function checkScenes(ctx: QueryCtx, scriptId: Id<"scripts">, scenes: Scene[]) {
  if (scenes.length > MAX_SCENES) {
    throw new ConvexError(`A script can have up to ${MAX_SCENES} scenes.`);
  }
  const ids = new Set<string>();
  const frameIds = new Set<Id<"scriptFrames">>();
  for (const scene of scenes) {
    if (!/^[A-Za-z0-9_-]{8,40}$/.test(scene.id) || ids.has(scene.id)) {
      throw new ConvexError("This script couldn't be saved. Reload the page and try again.");
    }
    ids.add(scene.id);
    if (scene.picture.length > MAX_FIELD || scene.sound.length > MAX_FIELD) {
      throw new ConvexError("Shorten each part of a scene to 2,000 characters or fewer.");
    }
    const { seconds } = scene;
    if (seconds !== undefined && !(Number.isInteger(seconds) && seconds >= 1 && seconds <= 120)) {
      throw new ConvexError("A scene can last from 1 to 120 seconds.");
    }
    if (scene.frameId) frameIds.add(scene.frameId);
  }
  if (new TextEncoder().encode(JSON.stringify(scenes)).length > MAX_SCRIPT_BYTES) {
    throw new ConvexError("This script is too long. Split it into two scripts.");
  }
  for (const frameId of frameIds) {
    const frame = await ctx.db.get(frameId);
    if (frame?.scriptId !== scriptId) throw new ConvexError("A picture is no longer available.");
  }
}

/** Reads a live script as a team member, through the project the script itself names. */
export async function requireScriptAccess(
  ctx: QueryCtx | MutationCtx,
  scriptId: Id<"scripts">,
  role?: "admin" | "member" | "viewer",
) {
  await requireUser(ctx);
  const script = await ctx.db.get(scriptId);
  if (!script || script.deletingAt !== undefined) throw new ConvexError("Script not found");
  const access = await requireProjectAccess(ctx, script.projectId, role);
  return { ...access, script };
}

export function findVersion(ctx: QueryCtx, scriptId: Id<"scripts">, number: number) {
  return ctx.db
    .query("scriptVersions")
    .withIndex("by_script_and_number", (q) => q.eq("scriptId", scriptId).eq("number", number))
    .unique();
}

export async function versionRequests(ctx: QueryCtx, scriptId: Id<"scripts">, number: number) {
  const requests = await ctx.db
    .query("scriptRequests")
    .withIndex("by_script_and_version", (q) =>
      q.eq("scriptId", scriptId).eq("versionNumber", number),
    )
    .collect();
  return requests.filter((request) => request.cancelledAt === undefined);
}

export type VersionStatus = "in_review" | "approved" | "changes_requested" | "no_reviewers";

/** One request for changes is enough; approval needs everyone who was asked. */
export function versionStatus(
  requests: { outcome?: "approved" | "changes_requested" }[],
): VersionStatus {
  if (requests.length === 0) return "no_reviewers";
  if (requests.some(({ outcome }) => outcome === "changes_requested")) return "changes_requested";
  return requests.every(({ outcome }) => outcome === "approved") ? "approved" : "in_review";
}

/** Web addresses for the pictures these scenes use, by frame id. */
export async function frameUrls(ctx: QueryCtx, scriptId: Id<"scripts">, scenes: Scene[]) {
  const ids = [...new Set(scenes.flatMap(({ frameId }) => (frameId ? [frameId] : [])))];
  const entries = await Promise.all(
    ids.map(async (id) => {
      const frame = await ctx.db.get(id);
      const url = frame?.scriptId === scriptId ? await ctx.storage.getUrl(frame.storageId) : null;
      return url ? [[id, url] as const] : [];
    }),
  );
  return Object.fromEntries(entries.flat()) as Record<Id<"scriptFrames">, string>;
}

export type LinkAccess =
  | { status: "missing" }
  | { status: "expired"; reviewer: Doc<"scriptReviewers">; script: Doc<"scripts"> }
  | {
      status: "ok";
      reviewer: Doc<"scriptReviewers">;
      script: Doc<"scripts">;
      /** What this person was asked about, oldest first. */
      requests: Doc<"scriptRequests">[];
    };

/** Who a review link belongs to, and what it opens. Everything a reviewer does starts here. */
export async function findLinkAccess(ctx: QueryCtx, token: string): Promise<LinkAccess> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return { status: "missing" };
  const digest = await sha256Hex(token);
  const link = await ctx.db
    .query("scriptReviewLinks")
    .withIndex("by_token_digest", (q) => q.eq("tokenDigest", digest))
    .unique();
  const reviewer = link ? await ctx.db.get(link.reviewerId) : null;
  if (!link || !reviewer || reviewer.removedAt !== undefined) return { status: "missing" };
  const script = await ctx.db.get(reviewer.scriptId);
  if (!script || script.deletingAt !== undefined) return { status: "missing" };
  if (!(await ctx.db.get(script.projectId)) || !(await ctx.db.get(script.teamId))) {
    return { status: "missing" };
  }
  if (link.expiresAt <= Date.now()) return { status: "expired", reviewer, script };
  const requests = await ctx.db
    .query("scriptRequests")
    .withIndex("by_reviewer_and_version", (q) => q.eq("reviewerId", reviewer._id))
    .collect();
  return {
    status: "ok",
    reviewer,
    script,
    requests: requests.filter((request) => request.cancelledAt === undefined),
  };
}

export async function requireLink(ctx: QueryCtx, token: string) {
  const access = await findLinkAccess(ctx, token);
  if (access.status !== "ok") {
    throw new ConvexError("This review link has ended. Open the newest email you got.");
  }
  return access;
}

/** Stores a note after checking it belongs to this script, this version and, for a reply, one thread. */
export async function insertNote(
  ctx: MutationCtx,
  note: {
    script: Doc<"scripts">;
    versionNumber: number;
    sceneId?: string;
    parentId?: Id<"scriptNotes">;
    text: string;
    authorName: string;
    memberClerkId?: string;
    reviewerId?: Id<"scriptReviewers">;
    drawing?: Infer<typeof strokesValidator>;
  },
) {
  const text = cleanText(note.text, "note");
  if (!text) throw new ConvexError("Write a note first.");
  const scriptId = note.script._id;
  const max = note.reviewerId ? MAX_REVIEWER_NOTES : MAX_NOTES;
  const existing = await ctx.db
    .query("scriptNotes")
    .withIndex("by_script", (q) => q.eq("scriptId", scriptId))
    .take(max);
  if (existing.length >= max) throw new ConvexError("This script has reached its note limit.");

  let { sceneId, versionNumber } = note;
  let frameId: Id<"scriptFrames"> | undefined;
  if (note.parentId) {
    const parent = await ctx.db.get(note.parentId);
    if (!parent || parent.scriptId !== scriptId || parent.parentId) {
      throw new ConvexError("The note you are replying to no longer exists.");
    }
    ({ sceneId, versionNumber } = parent);
  } else {
    const version = await findVersion(ctx, scriptId, versionNumber);
    const body = version ? await ctx.db.get(version.bodyId) : null;
    if (!body) throw new ConvexError("That version no longer exists.");
    if (sceneId !== undefined && !body.scenes.some(({ id }) => id === sceneId)) {
      throw new ConvexError("That scene isn't in this version.");
    }
    frameId = body.scenes.find(({ id }) => id === sceneId)?.frameId;
  }
  if (note.drawing?.length && !frameId) {
    throw new ConvexError("There is no picture here to draw on.");
  }
  return await ctx.db.insert("scriptNotes", {
    drawingId:
      frameId &&
      (await saveDrawing(
        ctx,
        note.drawing,
        { scriptId, frameId },
        note.reviewerId ? "reviewer" : "team",
      )),
    scriptId,
    versionNumber,
    sceneId,
    parentId: note.parentId,
    memberClerkId: note.memberClerkId,
    reviewerId: note.reviewerId,
    authorName: note.authorName,
    text,
  });
}
