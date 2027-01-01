import { useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { useAction } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { getErrorMessage } from "@/lib/errorMessage";
import { emptyScene, type Scene } from "@/lib/scriptScenes";
import { shrinkPicture } from "@/lib/shrinkPicture";
import type { SceneChanges } from "./SceneEditor";
import type { useScriptDraft } from "./useScriptDraft";

const UNDO_MS = 8_000;

/** Everything that can be done to the scenes of a draft. */
export function useSceneChanges(
  scriptId: Id<"scripts">,
  { edit }: Pick<ReturnType<typeof useScriptDraft>, "edit">,
  showError: (message: string) => void,
) {
  const addPicture = useAction(api.scripts.addPicture);
  // Pictures added here, until the saved script brings their addresses.
  const [addedFrames, setAddedFrames] = useState<Record<string, string>>({});
  // Scenes whose picture is still on its way.
  const [uploading, setUploading] = useState<readonly string[]>([]);
  const [removed, setRemoved] = useState<{ scene: Scene; index: number } | null>(null);

  useEffect(() => {
    if (!removed) return;
    const timeout = window.setTimeout(() => setRemoved(null), UNDO_MS);
    return () => window.clearTimeout(timeout);
  }, [removed]);

  const changes = useMemo<SceneChanges>(() => {
    const editScenes = (change: (scenes: Scene[]) => Scene[]) =>
      edit((draft) => ({ ...draft, scenes: change(draft.scenes) }));
    return {
      change: (sceneId, fields) =>
        editScenes((scenes) =>
          scenes.map((scene) => (scene.id === sceneId ? { ...scene, ...fields } : scene)),
        ),
      addAfter: (sceneId) => {
        const scene = emptyScene();
        // On the page before the cursor moves to it.
        flushSync(() =>
          editScenes((scenes) => {
            const index = scenes.findIndex(({ id }) => id === sceneId);
            return [...scenes.slice(0, index + 1), scene, ...scenes.slice(index + 1)];
          }),
        );
        const element = document.getElementById(`scene-${scene.id}`);
        element?.querySelector("textarea")?.focus({ preventScroll: true });
        element?.scrollIntoView({ behavior: "smooth", block: "center" });
      },
      move: (sceneId, by) =>
        editScenes((scenes) => {
          const from = scenes.findIndex(({ id }) => id === sceneId);
          const to = from + by;
          if (from === -1 || to < 0 || to >= scenes.length) return scenes;
          const next = [...scenes];
          [next[from], next[to]] = [next[to], next[from]];
          return next;
        }),
      remove: (sceneId) =>
        editScenes((scenes) => {
          const index = scenes.findIndex(({ id }) => id === sceneId);
          if (index === -1) return scenes;
          setRemoved({ scene: scenes[index], index });
          const next = scenes.filter(({ id }) => id !== sceneId);
          return next.length ? next : [emptyScene()];
        }),
      addPicture: async (sceneId, file) => {
        setUploading((list) => [...list, sceneId]);
        try {
          const picture = await shrinkPicture(file);
          const { frameId, url } = await addPicture({
            scriptId,
            picture: await picture.arrayBuffer(),
          });
          setAddedFrames((frames) => ({ ...frames, [frameId]: url }));
          editScenes((scenes) =>
            scenes.map((scene) => (scene.id === sceneId ? { ...scene, frameId } : scene)),
          );
        } catch (error) {
          const unreadable = error instanceof Error && error.message === "unreadable";
          showError(
            unreadable
              ? "That file isn't a picture we can read. Use a JPEG, PNG or WebP."
              : getErrorMessage(error, "The picture didn't upload. Try again."),
          );
        } finally {
          setUploading((list) => list.filter((_, index) => index !== list.indexOf(sceneId)));
        }
      },
    };
  }, [addPicture, edit, scriptId, showError]);

  const undoRemove = removed
    ? () => {
        edit((draft) => {
          // Loading someone else's draft can have brought it back already.
          if (draft.scenes.some(({ id }) => id === removed.scene.id)) return draft;
          const scenes = [...draft.scenes];
          scenes.splice(removed.index, 0, removed.scene);
          return { ...draft, scenes };
        });
        setRemoved(null);
      }
    : null;

  return { changes, addedFrames, uploading, undoRemove };
}
