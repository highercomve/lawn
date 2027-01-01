import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { Check, CornerDownRight, MessageSquarePlus, PenLine, Undo2 } from "lucide-react";
import { useSketch } from "@/components/drawing/useSketch";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/form-error";
import { Textarea } from "@/components/ui/textarea";
import type { Stroke } from "@/lib/drawing";
import { getErrorMessage } from "@/lib/errorMessage";
import { cn, formatRelativeTime } from "@/lib/utils";
import { NoteDrawing, NoteSketch } from "./NoteDrawing";
import { quiet } from "./parts";

export type ScriptNote = {
  _id: string;
  createdAt: number;
  versionNumber: number;
  sceneId: string | null;
  parentId: string | null;
  authorName: string;
  isTeam: boolean;
  isMine: boolean;
  text: string;
  resolved: boolean;
  drawingId: string | null;
};

/** What the people on each side can do with notes. Leave one out to hide it. */
export type NoteActions = {
  add?: (
    text: string,
    place: { sceneId?: string; parentId?: string },
    drawing?: Stroke[],
  ) => Promise<unknown>;
  /** How someone without an account reads drawings. */
  reviewToken?: string;
  resolve?: (noteId: string, resolved: boolean) => Promise<unknown>;
  /** Told while a note is written but not added, by composer. */
  onUnsent?: (composer: string, unsent: boolean) => void;
};

/**
 * The conversation about one scene, or about the whole script when `sceneId` is
 * missing. Resolved threads fold away.
 */
export function NoteThreads({
  notes,
  sceneId,
  versionNumber,
  actions,
  addLabel = "Add a note",
  canStart = true,
  knownScenes,
  pictureUrl,
}: {
  notes: readonly ScriptNote[];
  sceneId?: string;
  /** Notes from another version say so. */
  versionNumber: number;
  actions: NoteActions;
  addLabel?: string;
  /** False where notes can only be answered. */
  canStart?: boolean;
  /** Notes on any other scene say that it was taken out. */
  knownScenes?: ReadonlySet<string>;
  /** The scene's picture, to draw on in a new note. */
  pictureUrl?: string;
}) {
  const [writing, setWriting] = useState(false);
  // Whoever wrote a note wants to see what became of it. The team, which settles
  // them, gets them out of the way.
  const [showResolved, setShowResolved] = useState(!actions.resolve);
  // Kept here: a thread with a reply being written stays, also once it is resolved.
  const [replying, setReplying] = useState<ReadonlySet<string>>(new Set());
  const threads = notes.filter((note) => !note.parentId);
  const resolved = threads.filter((note) => note.resolved);
  const shown = threads.filter((note) => showResolved || !note.resolved || replying.has(note._id));
  const canAdd = canStart && actions.add !== undefined;
  if (threads.length === 0 && !canAdd) return null;

  return (
    <div className="space-y-3 print:hidden">
      {shown.length > 0 && (
        <ul className="space-y-3">
          {shown.map((note) => (
            <Thread
              key={note._id}
              note={note}
              replies={notes.filter(({ parentId }) => parentId === note._id)}
              versionNumber={versionNumber}
              actions={actions}
              replying={replying.has(note._id)}
              onReplying={(open) =>
                setReplying((old) => {
                  const next = new Set(old);
                  if (open) next.add(note._id);
                  else next.delete(note._id);
                  return next;
                })
              }
              sceneGone={!!knownScenes && !!note.sceneId && !knownScenes.has(note.sceneId)}
            />
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {canAdd && !writing && (
          <button
            type="button"
            onClick={() => setWriting(true)}
            className="inline-flex min-h-9 items-center gap-2 text-sm font-bold underline-offset-4 hover:text-(--accent) hover:underline"
          >
            <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
            {addLabel}
          </button>
        )}
        {resolved.length > 0 && (
          <button
            type="button"
            onClick={() => setShowResolved(!showResolved)}
            aria-expanded={showResolved}
            className={cn("min-h-9 text-sm underline-offset-4 hover:underline", quiet)}
          >
            {showResolved ? "Hide" : "Show"} {resolved.length} resolved
          </button>
        )}
      </div>
      {canAdd && writing && (
        <Composer
          label={addLabel}
          placeholder="What should change, or what works?"
          submit="Add note"
          onUnsent={actions.onUnsent}
          onCancel={() => setWriting(false)}
          pictureUrl={pictureUrl}
          onSubmit={async (text, drawing) => {
            await actions.add?.(text, { sceneId }, drawing);
            setWriting(false);
          }}
        />
      )}
    </div>
  );
}

function Thread({
  note,
  replies,
  versionNumber,
  actions,
  replying,
  onReplying,
  sceneGone,
}: {
  note: ScriptNote;
  replies: ScriptNote[];
  versionNumber: number;
  actions: NoteActions;
  replying: boolean;
  onReplying: (open: boolean) => void;
  sceneGone: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  return (
    <li
      className={cn(
        "border-l-4 bg-(--surface-alt) px-4 py-3",
        note.resolved ? "border-(--border-subtle)!" : "border-(--accent)!",
      )}
    >
      <Entry
        note={note}
        versionNumber={versionNumber}
        sceneGone={sceneGone}
        reviewToken={actions.reviewToken}
      />
      {replies.map((reply) => (
        <div key={reply._id} className="mt-3 flex gap-2">
          <CornerDownRight className={cn("mt-1 h-4 w-4 shrink-0", quiet)} aria-hidden="true" />
          <Entry note={reply} versionNumber={versionNumber} />
        </div>
      ))}
      <FormError message={error} className="mt-2" />
      {replying ? (
        <div className="mt-3">
          <Composer
            label={`Reply to ${note.authorName}`}
            placeholder="Write a reply"
            submit="Reply"
            onUnsent={actions.onUnsent}
            onCancel={() => onReplying(false)}
            onSubmit={async (text) => {
              await actions.add?.(text, { parentId: note._id });
              onReplying(false);
            }}
          />
        </div>
      ) : (
        <div className="mt-2 flex gap-4">
          {actions.add && (
            <button
              type="button"
              onClick={() => onReplying(true)}
              className="min-h-8 text-sm font-bold underline-offset-4 hover:underline"
            >
              Reply
            </button>
          )}
          {actions.resolve && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                actions
                  .resolve?.(note._id, !note.resolved)
                  .catch((cause) =>
                    setError(getErrorMessage(cause, "That didn't work. Try again.")),
                  );
              }}
              className="inline-flex min-h-8 items-center gap-1.5 text-sm font-bold underline-offset-4 hover:underline"
            >
              {note.resolved ? (
                <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {note.resolved ? "Reopen" : "Resolve"}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function Entry({
  note,
  versionNumber,
  sceneGone = false,
  reviewToken,
}: {
  note: ScriptNote;
  versionNumber: number;
  sceneGone?: boolean;
  reviewToken?: string;
}) {
  return (
    <div className="min-w-0 flex-1">
      <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <strong>{note.isMine ? `${note.authorName} (you)` : note.authorName}</strong>
        <span className={cn("text-xs", quiet)}>
          {formatRelativeTime(note.createdAt)}
          {note.versionNumber !== versionNumber && ` · on version ${note.versionNumber}`}
          {sceneGone && " · on a scene that was taken out"}
          {note.resolved && " · resolved"}
        </span>
      </p>
      <p className="mt-1 text-sm leading-relaxed break-words whitespace-pre-wrap">{note.text}</p>
      {note.drawingId && <NoteDrawing drawingId={note.drawingId} reviewToken={reviewToken} />}
    </div>
  );
}

function Composer({
  label,
  placeholder,
  submit,
  onSubmit,
  onCancel,
  onUnsent,
  pictureUrl,
}: {
  label: string;
  placeholder: string;
  submit: string;
  onSubmit: (text: string, drawing?: Stroke[]) => Promise<void>;
  pictureUrl?: string;
  onCancel: () => void;
  onUnsent: NoteActions["onUnsent"];
}) {
  const id = useId();
  const sketch = useSketch();
  const [drawing, setDrawing] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const unsent = text.trim() !== "" || (drawing && sketch.strokes.length > 0);
  useEffect(() => {
    if (!unsent || !onUnsent) return;
    onUnsent(id, true);
    return () => onUnsent(id, false);
  }, [id, onUnsent, unsent]);

  const send = async () => {
    if (!text.trim() || sending) return;
    setSending(true);
    sketch.setLocked(true);
    setError(null);
    try {
      await onSubmit(text, drawing && sketch.strokes.length ? sketch.strokes : undefined);
    } catch (cause) {
      setError(getErrorMessage(cause, "Couldn't add your note. Try again."));
      setSending(false);
      sketch.setLocked(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void send();
    if (event.key === "Escape" && !text.trim()) onCancel();
  };

  return (
    <div id={id} className="scroll-mt-24 space-y-2">
      <Textarea
        autoFocus
        aria-label={label}
        placeholder={placeholder}
        value={text}
        readOnly={sending}
        maxLength={2000}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        // 16px on phones: smaller text makes iOS zoom the page.
        className="text-base sm:text-sm"
      />
      {pictureUrl && drawing && <NoteSketch pictureUrl={pictureUrl} sketch={sketch} />}
      <FormError message={error} />
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" disabled={!text.trim() || sending} onClick={() => void send()}>
          {sending ? "Sending…" : submit}
        </Button>
        <Button size="sm" variant="ghost" disabled={sending} onClick={onCancel}>
          Cancel
        </Button>
        {pictureUrl && (
          <button
            type="button"
            aria-pressed={drawing}
            disabled={sending}
            onClick={() => setDrawing(!drawing)}
            className="inline-flex min-h-8 items-center gap-2 text-sm font-bold underline-offset-4 hover:underline"
          >
            <PenLine className="h-4 w-4" aria-hidden="true" />
            {drawing ? "Don't draw" : "Draw on the picture"}
          </button>
        )}
      </div>
    </div>
  );
}
