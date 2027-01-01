import { useCallback, useEffect, useState } from "react";
import { useBlocker } from "@tanstack/react-router";

/**
 * Knows which note is being written but not added yet. `afterNotes` runs something
 * that would lose it only once there is none; otherwise it shows the note and sets
 * `warned`. Leaving the page asks first.
 */
export function useUnsentNotes(onBlocked?: () => void) {
  const [writing, setWriting] = useState<readonly string[]>([]);
  const [warned, setWarned] = useState(false);
  const onUnsent = useCallback((composer: string, unsent: boolean) => {
    setWriting((list) => {
      const others = list.filter((id) => id !== composer);
      return unsent ? [...others, composer] : others;
    });
  }, []);
  const unsent = writing[0];
  // The next note starts without a warning.
  if (unsent === undefined && warned) setWarned(false);

  useBlocker({
    disabled: unsent === undefined,
    enableBeforeUnload: unsent !== undefined,
    shouldBlockFn: () => !confirm("You're still writing a note. Leave this page and lose it?"),
  });

  // The cursor is usually in the note; make sure it is also on screen.
  useEffect(() => {
    if (warned && unsent) {
      document.getElementById(unsent)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [unsent, warned]);

  const afterNotes = (next: () => void) => {
    if (unsent === undefined) next();
    else {
      setWarned(true);
      onBlocked?.();
    }
  };
  return { onUnsent, afterNotes, warned };
}
