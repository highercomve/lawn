// Notes on a script, written by the team. Reviewers write theirs through
// scriptReview.ts.
import { ConvexError, v } from "convex/values";
import { query } from "./_generated/server";
import { identityName } from "./auth";
import { strokesValidator } from "./drawings";
import { mutation } from "./functions";
import { insertNote, MAX_NOTES, requireScriptAccess } from "./scriptModel";

export const list = query({
  args: { scriptId: v.id("scripts") },
  handler: async (ctx, { scriptId }) => {
    const { user } = await requireScriptAccess(ctx, scriptId, "viewer");
    const notes = await ctx.db
      .query("scriptNotes")
      .withIndex("by_script", (q) => q.eq("scriptId", scriptId))
      .take(MAX_NOTES);
    return notes.map((note) => ({
      _id: note._id,
      createdAt: note._creationTime,
      versionNumber: note.versionNumber,
      sceneId: note.sceneId ?? null,
      parentId: note.parentId ?? null,
      authorName: note.authorName,
      isTeam: note.memberClerkId !== undefined,
      isMine: note.memberClerkId === user.subject,
      text: note.text,
      drawingId: note.drawingId ?? null,
      resolved: note.resolvedAt !== undefined,
    }));
  },
});

export const add = mutation({
  args: {
    scriptId: v.id("scripts"),
    versionNumber: v.number(),
    sceneId: v.optional(v.string()),
    parentId: v.optional(v.id("scriptNotes")),
    text: v.string(),
    drawing: v.optional(strokesValidator),
  },
  returns: v.id("scriptNotes"),
  handler: async (ctx, { scriptId, ...note }) => {
    const { user, script } = await requireScriptAccess(ctx, scriptId, "member");
    return await insertNote(ctx, {
      ...note,
      script,
      authorName: identityName(user),
      memberClerkId: user.subject,
    });
  },
});

export const setResolved = mutation({
  args: { noteId: v.id("scriptNotes"), resolved: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { noteId, resolved }) => {
    const note = await ctx.db.get(noteId);
    if (!note || note.parentId) throw new ConvexError("That note no longer exists.");
    await requireScriptAccess(ctx, note.scriptId, "member");
    await ctx.db.patch(noteId, { resolvedAt: resolved ? Date.now() : undefined });
    return null;
  },
});
