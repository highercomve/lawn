import { useEffect, useRef, useState } from "react";
import { useBlocker } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { DraftSaver, type SaveState } from "@/lib/draftSaver";
import { getErrorMessage } from "@/lib/errorMessage";
import type { Scene } from "@/lib/scriptScenes";

export type Draft = { title: string; scenes: Scene[] };

// Offline, a save waits for the connection. Don't hold a click that long.
const LEAVE_WAIT_MS = 2_000;

/** A script's draft on screen, kept saved by DraftSaver. */
export function useScriptDraft(
  scriptId: Id<"scripts">,
  server: Draft & { draftRevision: number },
  canEdit: boolean,
) {
  const save = useMutation(api.scripts.save);
  const [draft, setDraft] = useState<Draft>({ title: server.title, scenes: server.scenes });
  const [state, setState] = useState<SaveState>({ kind: "saved" });
  const [saver] = useState(
    () =>
      new DraftSaver<Draft>(draft, server.draftRevision, {
        save: ({ title, scenes }, baseRevision) =>
          save({
            scriptId,
            baseRevision,
            title: title.trim() || "Untitled script",
            scenes: scenes.map((scene) => ({
              ...scene,
              frameId: scene.frameId as Id<"scriptFrames"> | undefined,
            })),
          }),
        explain: (error) => ({
          message: getErrorMessage(error, "Couldn't save. Trying again…"),
          // A refusal won't change by itself; anything else may be the connection.
          retry: !(error instanceof ConvexError),
        }),
        onChange: (next, nextState) => {
          setDraft(next);
          setState(nextState);
        },
      }),
  );
  const serverRef = useRef(server);
  serverRef.current = server;
  const leavingUnsavedRef = useRef(false);
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;

  // Again after each save: theirs can arrive while one of ours is still going.
  useEffect(() => {
    const { title, scenes, draftRevision } = serverRef.current;
    saver.offer({ title, scenes }, draftRevision);
  }, [saver, server.draftRevision, state]);

  useEffect(() => {
    saver.resume();
    const warn = (event: BeforeUnloadEvent) => {
      if (saver.unsaved) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      if (leavingUnsavedRef.current) saver.abandon();
      else saver.stop();
    };
  }, [saver]);

  // Moving to another page saves first, and asks when that isn't possible.
  useBlocker({
    enableBeforeUnload: false,
    shouldBlockFn: async () => {
      leavingUnsavedRef.current = false;
      if (!saver.unsaved) return false;
      const tooLong = new Promise<false>((resolve) => {
        setTimeout(() => resolve(false), LEAVE_WAIT_MS);
      });
      if (await Promise.race([saver.flush(), tooLong])) return false;
      if (!confirm("Your last changes aren't saved. Leave this page and lose them?")) return true;
      // Only once the page is really left: something else may still keep them here.
      leavingUnsavedRef.current = true;
      return false;
    },
  });

  const [actions] = useState(() => ({
    edit: (change: (draft: Draft) => Draft) => {
      if (canEditRef.current) saver.edit(change);
    },
    flush: () => saver.flush(),
    loadServer: () => {
      const { title, scenes, draftRevision } = serverRef.current;
      saver.replace({ title, scenes }, draftRevision);
    },
    keepMine: () => void saver.keep(serverRef.current.draftRevision),
    /** The revision what's on screen was saved as. */
    savedRevision: () => saver.savedRevision,
  }));

  return { draft, state, ...actions };
}
