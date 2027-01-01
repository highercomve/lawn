// What people draw on a video frame or a storyboard picture. Notes carry only its
// id; it is read when the note is chosen, with the same access as the note.
import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type MutationCtx } from "./_generated/server";
import { requireVideoAccess } from "./auth";
import { strokeValidator } from "./schema";
import { findLinkAccess, requireScriptAccess } from "./scriptModel";
import { resolveActiveShareGrant } from "./shareAccess";
import { resolvePublicVideo } from "./videoPublicWatch";

export const strokesValidator = v.array(strokeValidator);
type Strokes = Infer<typeof strokesValidator>;

const MAX_STROKES = 40;
const MAX_NUMBERS = 2000;
const MAX_DRAWINGS = 500;
// Reviewers stop before the team does, so the team can always answer with one.
const MAX_DRAWINGS_BY_REVIEWERS = 400;

function checkStrokes(strokes: Strokes) {
  const numbers = strokes.reduce((sum, { points }) => sum + points.length, 0);
  if (strokes.length > MAX_STROKES || numbers > MAX_NUMBERS) {
    throw new ConvexError("That drawing is too detailed. Use fewer lines.");
  }
  for (const { tool, points } of strokes) {
    const complete = tool === "pen" ? points.length >= 4 : points.length === 4;
    const onPicture = points.every((value) => value >= 0 && value <= 1);
    if (!complete || points.length % 2 || !onPicture) {
      throw new ConvexError("That drawing couldn't be read. Draw it again.");
    }
  }
}

/** Stores a drawing for a note, or nothing when there is none. */
export async function saveDrawing(
  ctx: MutationCtx,
  strokes: Strokes | undefined,
  owner: { videoId: Id<"videos"> } | { scriptId: Id<"scripts">; frameId: Id<"scriptFrames"> },
  by: "team" | "reviewer",
): Promise<Id<"drawings"> | undefined> {
  if (!strokes?.length) return undefined;
  checkStrokes(strokes);
  const max = by === "team" ? MAX_DRAWINGS : MAX_DRAWINGS_BY_REVIEWERS;
  const existing =
    "videoId" in owner
      ? await ctx.db
          .query("drawings")
          .withIndex("by_video", (q) => q.eq("videoId", owner.videoId))
          .take(max)
      : await ctx.db
          .query("drawings")
          .withIndex("by_script", (q) => q.eq("scriptId", owner.scriptId))
          .take(max);
  if (existing.length >= max) {
    throw new ConvexError("There are too many drawings here already. Write the note without one.");
  }
  return await ctx.db.insert("drawings", { ...owner, strokes });
}

/** A drawing, for whoever can read the note it belongs to. */
export const get = query({
  args: {
    drawingId: v.id("drawings"),
    // How a viewer without an account got here; leave all out for the team.
    grantToken: v.optional(v.string()),
    publicId: v.optional(v.string()),
    reviewToken: v.optional(v.string()),
  },
  handler: async (ctx, { drawingId, ...access }) => {
    const drawing = await ctx.db.get(drawingId);
    if (!drawing) return null;
    if (drawing.videoId) {
      if (access.grantToken !== undefined) {
        const shared = await resolveActiveShareGrant(ctx, access.grantToken);
        if (shared?.video._id !== drawing.videoId) return null;
      } else if (access.publicId !== undefined) {
        const video = await resolvePublicVideo(ctx, access.publicId);
        if (video?._id !== drawing.videoId) return null;
      } else {
        await requireVideoAccess(ctx, drawing.videoId);
      }
      return { strokes: drawing.strokes, pictureUrl: null };
    }
    if (!drawing.scriptId || !drawing.frameId) return null;
    if (access.reviewToken !== undefined) {
      const link = await findLinkAccess(ctx, access.reviewToken);
      if (link.status !== "ok" || link.script._id !== drawing.scriptId) return null;
      if (!(await wasShown(ctx, drawing, new Set(link.requests.map((r) => r.versionNumber))))) {
        return null;
      }
    } else {
      await requireScriptAccess(ctx, drawing.scriptId, "viewer");
    }
    const frame = await ctx.db.get(drawing.frameId);
    return {
      strokes: drawing.strokes,
      pictureUrl: frame ? await ctx.storage.getUrl(frame.storageId) : null,
    };
  },
});

/** Whether the drawing's note is on a version the reviewer was asked about. */
async function wasShown(
  ctx: Parameters<typeof findLinkAccess>[0],
  drawing: Doc<"drawings">,
  versions: ReadonlySet<number>,
) {
  const note = await ctx.db
    .query("scriptNotes")
    .withIndex("by_drawing", (q) => q.eq("drawingId", drawing._id))
    .first();
  return note !== null && versions.has(note.versionNumber);
}
