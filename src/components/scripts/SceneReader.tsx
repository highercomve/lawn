import { useMemo } from "react";
import { ImageIcon } from "lucide-react";
import { sceneSeconds, compareScenes, type ComparedScene, type Scene } from "@/lib/scriptScenes";
import { cn } from "@/lib/utils";
import { NoteThreads, type NoteActions, type ScriptNote } from "./NoteThreads";
import { quiet, SceneNumber, SceneText } from "./parts";

export type ScriptView = "script" | "storyboard";

const changeLabels = { changed: "Changed", new: "New scene", removed: "Removed" } as const;

function changeLabel({ state, moved }: ComparedScene) {
  if (state === "same") return moved ? "Moved" : null;
  return moved ? `${changeLabels[state]} and moved` : changeLabels[state];
}

/** A script as it was sent: for the client, and for the team looking back. */
export function SceneReader({
  scenes,
  base,
  frames,
  view,
  notes,
  versionNumber,
  actions,
}: {
  scenes: readonly Scene[];
  /** The version to mark changes against, if any. */
  base: readonly Scene[] | null;
  frames: Record<string, string>;
  view: ScriptView;
  notes: readonly ScriptNote[];
  versionNumber: number;
  actions: NoteActions;
}) {
  const items = useMemo<ComparedScene[]>(
    () =>
      base
        ? compareScenes(base, scenes)
        : scenes.map((scene) => ({ scene, state: "same", moved: false })),
    [base, scenes],
  );
  const numbers = new Map(scenes.map((scene, index) => [scene.id, index]));

  return (
    <ol
      className={cn(
        view === "storyboard" ? "grid gap-6 sm:grid-cols-2 xl:grid-cols-3" : "space-y-6",
      )}
    >
      {items.map((item) => (
        <ReadScene
          key={item.scene.id}
          item={item}
          index={numbers.get(item.scene.id)}
          frames={frames}
          view={view}
          footer={
            item.state === "removed" ? null : (
              <NoteThreads
                notes={notes.filter(({ sceneId }) => sceneId === item.scene.id)}
                sceneId={item.scene.id}
                versionNumber={versionNumber}
                actions={actions}
                pictureUrl={item.scene.frameId ? frames[item.scene.frameId] : undefined}
              />
            )
          }
        />
      ))}
    </ol>
  );
}

/** Text in two columns, after a narrow one for the picture when there is one. */
export const scriptColumns = (hasPicture: boolean) =>
  cn("grid", hasPicture ? "md:grid-cols-[13rem_1fr_1fr]" : "md:grid-cols-2");

function ReadScene({
  item,
  index,
  frames,
  view,
  footer,
}: {
  item: ComparedScene;
  index: number | undefined;
  frames: Record<string, string>;
  view: ScriptView;
  footer: React.ReactNode;
}) {
  const { scene, before, state } = item;
  const label = changeLabel(item);
  const removed = state === "removed";
  const marked = state === "changed" ? before : undefined;
  const pictureUrl = scene.frameId ? frames[scene.frameId] : undefined;
  const newPicture = state === "changed" && before?.frameId !== scene.frameId;
  const storyboard = view === "storyboard";

  return (
    <li
      id={`scene-${scene.id}`}
      className={cn(
        "flex scroll-mt-24 flex-col border-2 border-(--border)! bg-(--surface)",
        removed && "border-dashed border-(--border-subtle)! opacity-70",
      )}
    >
      <div className="flex items-center gap-3 border-b-2 border-(--border-subtle)! px-4 py-3">
        {index !== undefined ? (
          <SceneNumber index={index} />
        ) : (
          <span className={cn("text-sm font-bold", quiet)}>Scene taken out</span>
        )}
        <span className={cn("text-sm", quiet)}>{sceneSeconds(scene)} s</span>
        {label && (
          <span
            className={cn(
              "ml-auto border-2 px-2 py-0.5 text-xs font-bold",
              removed
                ? "border-(--destructive)! text-(--destructive)"
                : "border-(--accent)! text-(--accent)",
            )}
          >
            {label}
          </span>
        )}
      </div>
      {storyboard && <Picture url={pictureUrl} alt={scene.picture} index={index} />}
      <div className={cn("flex-1", storyboard ? "space-y-4 p-4" : scriptColumns(!!pictureUrl))}>
        {!storyboard && pictureUrl && (
          <Picture url={pictureUrl} alt={scene.picture} index={index} compact />
        )}
        <Column label="We see" plain={storyboard}>
          <SceneText text={scene.picture} before={marked?.picture} empty="Nothing described" />
          {newPicture && (
            <p className="mt-2 text-sm font-bold text-(--accent)">
              {scene.frameId ? "New picture" : "Picture taken out"}
            </p>
          )}
        </Column>
        <Column label="We hear" plain={storyboard} divided>
          <SceneText text={scene.sound} before={marked?.sound} empty="No sound" />
        </Column>
      </div>
      {footer && (
        <div className="border-t-2 border-(--border-subtle)! px-4 py-3 empty:hidden">{footer}</div>
      )}
    </li>
  );
}

function Column({
  label,
  plain,
  divided,
  children,
}: {
  label: string;
  plain: boolean;
  divided?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "min-w-0",
        !plain && "p-4 sm:p-5",
        !plain && divided && "border-t-2 border-(--border-subtle)! md:border-t-0 md:border-l-2",
      )}
    >
      <h3 className={cn("mb-1.5 text-xs font-bold", quiet)}>{label}</h3>
      {children}
    </div>
  );
}

export function Picture({
  url,
  alt,
  index,
  compact,
}: {
  url: string | undefined;
  alt: string;
  index: number | undefined;
  compact?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-center overflow-hidden bg-(--surface-alt)",
        compact ? "max-md:aspect-video max-md:border-b-2 md:border-r-2" : "aspect-video border-b-2",
        "border-(--border-subtle)!",
      )}
    >
      {url ? (
        <img
          src={url}
          alt={alt || `Picture for scene ${(index ?? 0) + 1}`}
          loading="lazy"
          className={"h-full w-full object-contain"}
        />
      ) : (
        <span className={cn("flex flex-col items-center gap-2 text-sm", quiet)}>
          <ImageIcon className="h-6 w-6" aria-hidden="true" />
          No picture yet
        </span>
      )}
    </div>
  );
}
