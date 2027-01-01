import { useState } from "react";

type State = {
  text: string;
  /** Where in the video it was being written. */
  time: number;
  error: string | null;
  sending: boolean;
};
export type CommentDraft = State & { update: (change: Partial<State>) => void };

const EMPTY: State = { text: "", time: 0, error: null, sending: false };

/**
 * Comments being written, one for each key. A send that ends after someone went on to
 * another one changes only the comment it belongs to.
 */
export function useCommentDrafts() {
  const [drafts, setDrafts] = useState<Record<string, State>>({});
  return (key: string): CommentDraft => ({
    ...(drafts[key] ?? EMPTY),
    update: (change) =>
      setDrafts((all) => ({ ...all, [key]: { ...(all[key] ?? EMPTY), ...change } })),
  });
}

/** The comment being written on the video or link `key`. */
export const useCommentDraft = (key = "") => useCommentDrafts()(key);
