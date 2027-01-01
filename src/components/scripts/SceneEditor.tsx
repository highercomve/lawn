import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ImagePlus, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { estimateSeconds, type Scene } from "@/lib/scriptScenes";
import { cn } from "@/lib/utils";
import { GrowingText, quiet, SceneNumber } from "./parts";
import { scriptColumns, type ScriptView } from "./SceneReader";

export type SceneChanges = {
  change: (sceneId: string, fields: Partial<Scene>) => void;
  addAfter: (sceneId: string | null) => void;
  move: (sceneId: string, by: -1 | 1) => void;
  remove: (sceneId: string) => void;
  /** Uploads a picture and puts it on the scene. */
  addPicture: (sceneId: string, file: File) => Promise<void>;
};

/** The draft, scene by scene, as a script or as a storyboard. */
export function SceneEditor({
  scenes,
  frames,
  view,
  changes,
  uploading,
  renderNotes,
}: {
  scenes: readonly Scene[];
  frames: Record<string, string>;
  view: ScriptView;
  changes: SceneChanges;
  /** Scenes whose picture is on its way. */
  uploading: readonly string[];
  renderNotes: (scene: Scene) => ReactNode;
}) {
  return (
    <div>
      <ol
        className={cn(
          view === "storyboard" ? "grid gap-6 sm:grid-cols-2 xl:grid-cols-3" : "space-y-6",
        )}
      >
        {scenes.map((scene, index) => (
          <EditableScene
            key={scene.id}
            scene={scene}
            index={index}
            count={scenes.length}
            pictureUrl={scene.frameId ? frames[scene.frameId] : undefined}
            view={view}
            changes={changes}
            uploading={uploading.includes(scene.id)}
            notes={renderNotes(scene)}
          />
        ))}
      </ol>
      <Button
        variant="outline"
        className="mt-6 w-full"
        onClick={() => changes.addAfter(scenes.at(-1)?.id ?? null)}
      >
        <Plus aria-hidden="true" />
        Add scene
      </Button>
    </div>
  );
}

function EditableScene({
  scene,
  index,
  count,
  pictureUrl,
  view,
  changes,
  uploading,
  notes,
}: {
  scene: Scene;
  index: number;
  count: number;
  pictureUrl: string | undefined;
  view: ScriptView;
  changes: SceneChanges;
  uploading: boolean;
  notes: ReactNode;
}) {
  const storyboard = view === "storyboard";
  const addNext = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      changes.addAfter(scene.id);
    }
  };

  return (
    <li
      id={`scene-${scene.id}`}
      aria-label={`Scene ${index + 1}`}
      className="flex scroll-mt-24 flex-col border-2 border-(--border)! bg-(--surface) focus-within:shadow-[4px_4px_0px_0px_var(--shadow-accent)]"
    >
      <div className="flex items-center gap-1 border-b-2 border-(--border-subtle)! py-2 pr-2 pl-4">
        <SceneNumber index={index} />
        <SceneLength
          scene={scene}
          index={index}
          onChange={(seconds) => changes.change(scene.id, { seconds })}
        />
        <div className="ml-auto flex items-center">
          <SceneButton
            label={`Move scene ${index + 1} up`}
            disabled={index === 0}
            onClick={() => changes.move(scene.id, -1)}
          >
            <ArrowUp className="h-4 w-4" />
          </SceneButton>
          <SceneButton
            label={`Move scene ${index + 1} down`}
            disabled={index === count - 1}
            onClick={() => changes.move(scene.id, 1)}
          >
            <ArrowDown className="h-4 w-4" />
          </SceneButton>
          <SceneMenu scene={scene} index={index} changes={changes} />
        </div>
      </div>
      <div
        className={cn(
          "flex-1",
          storyboard ? "flex flex-col" : scriptColumns(!!pictureUrl || uploading),
        )}
      >
        {(storyboard || pictureUrl || uploading) && (
          <PictureSlot
            scene={scene}
            index={index}
            url={pictureUrl}
            compact={!storyboard}
            busy={uploading}
            onPick={(file) => changes.addPicture(scene.id, file)}
          />
        )}

        <Field
          label="We see"
          placeholder={
            index === 0 ? "Dawn. Steam rises from a coffee machine." : "What is on screen"
          }
          value={scene.picture}
          plain={storyboard}
          // The newest empty scene is where writing goes on.
          autoFocus={!storyboard && !scene.picture && !scene.sound && index === count - 1}
          onKeyDown={addNext}
          onChange={(picture) => changes.change(scene.id, { picture })}
        />
        <Field
          label="We hear"
          placeholder={
            index === 0 ? "Voice: Some mornings are worth waking up for." : "Voice, music or sound"
          }
          value={scene.sound}
          plain={storyboard}
          divided
          onKeyDown={addNext}
          onChange={(sound) => changes.change(scene.id, { sound })}
        />
      </div>
      {notes && (
        <div className="border-t-2 border-(--border-subtle)! px-4 py-3 empty:hidden">{notes}</div>
      )}
    </li>
  );
}

function Field({
  label,
  placeholder,
  value,
  plain,
  divided,
  autoFocus,
  onKeyDown,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string;
  plain: boolean;
  divided?: boolean;
  autoFocus?: boolean;
  onKeyDown: (event: KeyboardEvent) => void;
  onChange: (value: string) => void;
}) {
  return (
    // The whole area is the label, so a click anywhere in it starts writing.
    <label
      className={cn(
        "block min-w-0 cursor-text focus-within:bg-(--accent-light)/10",
        plain ? "px-4 pt-3 last:pb-4" : "p-4 sm:p-5",
        !plain && divided && "border-t-2 border-(--border-subtle)! md:border-t-0 md:border-l-2",
      )}
    >
      <span className={cn("mb-1.5 block text-xs font-bold", quiet)}>{label}</span>
      <GrowingText
        value={value}
        placeholder={placeholder}
        maxLength={2000}
        autoFocus={autoFocus}
        onKeyDown={onKeyDown}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-7 text-base"
      />
    </label>
  );
}

/** Seconds on screen. Empty uses the estimate, shown in grey. */
function SceneLength({
  scene,
  index,
  onChange,
}: {
  scene: Scene;
  index: number;
  onChange: (seconds: number | undefined) => void;
}) {
  return (
    <label className={cn("ml-2 flex items-center gap-1 text-sm", quiet)}>
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={120}
        value={scene.seconds ?? ""}
        placeholder={String(estimateSeconds(scene))}
        aria-label={`Seconds for scene ${index + 1}`}
        title="Seconds on screen. Leave it empty to use the estimate."
        onChange={(event) => {
          const seconds = Math.round(Number(event.target.value));
          onChange(seconds >= 1 ? Math.min(120, seconds) : undefined);
        }}
        className="h-8 w-9 [appearance:textfield] border-b-2 border-(--border-subtle)! bg-transparent text-center text-(--foreground) placeholder:text-(--foreground)/45 hover:border-(--border)! focus:border-(--accent)! focus:outline-none [&::-webkit-inner-spin-button]:appearance-none"
      />
      s
    </label>
  );
}

function SceneButton({
  label,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="flex h-9 w-9 items-center justify-center text-(--foreground)/65 hover:bg-(--surface-alt) hover:text-(--foreground) focus-visible:outline-2 focus-visible:outline-(--accent) disabled:opacity-30"
      {...props}
    >
      {children}
    </button>
  );
}

function SceneMenu({
  scene,
  index,
  changes,
}: {
  scene: Scene;
  index: number;
  changes: SceneChanges;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <SceneButton label={`More for scene ${index + 1}`}>
            <MoreHorizontal className="h-4 w-4" />
          </SceneButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => changes.addAfter(scene.id)}>
            <Plus className="mr-2 h-4 w-4" />
            Add scene below
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => inputRef.current?.click()}>
            <ImagePlus className="mr-2 h-4 w-4" />
            {scene.frameId ? "Change picture" : "Add picture"}
          </DropdownMenuItem>
          {scene.frameId && (
            <DropdownMenuItem onSelect={() => changes.change(scene.id, { frameId: undefined })}>
              <ImagePlus className="mr-2 h-4 w-4" />
              Take out picture
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            className="text-[#dc2626] focus:text-[#dc2626]"
            onSelect={() => changes.remove(scene.id)}
          >
            <Trash2 className="mr-2 h-4 w-4" />
            Delete scene
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        aria-label={`Picture for scene ${index + 1}`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void changes.addPicture(scene.id, file);
        }}
      />
    </>
  );
}

function PictureSlot({
  scene,
  index,
  url,
  compact,
  busy,
  onPick,
}: {
  scene: Scene;
  index: number;
  url: string | undefined;
  compact: boolean;
  busy: boolean;
  onPick: (file: File) => Promise<void>;
}) {
  const [over, setOver] = useState(false);
  const pick = (file: File | undefined) => {
    if (file && !busy) void onPick(file);
  };
  return (
    <label
      onDragOver={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setOver(false);
        pick(event.dataTransfer.files[0]);
      }}
      className={cn(
        "group relative flex cursor-pointer items-center justify-center overflow-hidden border-(--border-subtle)! bg-(--surface-alt) focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-(--accent)",
        compact ? "max-md:aspect-video max-md:border-b-2 md:border-r-2" : "aspect-video border-b-2",
        over && "bg-(--accent-light)/35",
      )}
    >
      {url && (
        <img
          src={url}
          alt={scene.picture || `Picture for scene ${index + 1}`}
          className={"h-full w-full object-contain"}
        />
      )}
      <span
        className={cn(
          "flex items-center gap-2 text-sm font-bold",
          url
            ? "absolute right-2 bottom-2 border-2 border-(--border)! bg-(--surface) px-3 py-1.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
            : "flex-col",
          busy && "opacity-100",
        )}
      >
        <ImagePlus className={url ? "h-4 w-4" : "h-6 w-6"} aria-hidden="true" />
        {busy ? "Adding…" : url ? "Change" : "Add picture"}
      </span>
      <input
        type="file"
        accept="image/*"
        className="sr-only"
        aria-label={`Picture for scene ${index + 1}`}
        disabled={busy}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          pick(file);
        }}
      />
    </label>
  );
}
