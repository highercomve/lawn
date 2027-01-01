import { useState } from "react";
import { useCommentDrafts } from "@/components/comments/useCommentDraft";

/**
 * The replies being written, by the note they answer. Kept by the page where a thread
 * can move: a note whose scene is taken out goes on under the whole script.
 */
export function useReplies() {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const draftFor = useCommentDrafts();
  const toggle = (noteId: string, opened: boolean) => {
    setOpen((old) => {
      const next = new Set(old);
      if (opened) next.add(noteId);
      else next.delete(noteId);
      return next;
    });
    draftFor(noteId).update({ text: "", error: null, sending: false });
  };
  return {
    isOpen: (noteId: string) => open.has(noteId),
    open: (noteId: string) => toggle(noteId, true),
    close: (noteId: string) => toggle(noteId, false),
    draftFor,
  };
}

export type Replies = ReturnType<typeof useReplies>;
