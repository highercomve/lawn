import { useState } from "react";

type State = { text: string; error: string | null; sending: boolean };
export type CommentDraft = State & { update: (change: Partial<State>) => void };

const EMPTY: State = { text: "", error: null, sending: false };

/**
 * The comment being written, one for each `key` (a video or a link). A send that ends
 * after someone went on to another one changes only the comment it belongs to.
 */
export function useCommentDraft(key = ""): CommentDraft {
  const [drafts, setDrafts] = useState<Record<string, State>>({});
  return {
    ...(drafts[key] ?? EMPTY),
    update: (change) =>
      setDrafts((all) => ({ ...all, [key]: { ...(all[key] ?? EMPTY), ...change } })),
  };
}
