import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useNavigate } from "@tanstack/react-router";
import { History, MoreHorizontal, Trash2 } from "lucide-react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { DashboardHeader } from "@/components/DashboardHeader";
import { NoteThreads, type NoteActions, type ScriptNote } from "@/components/scripts/NoteThreads";
import { openNotes, quiet, scrollToScene, StatusBadge } from "@/components/scripts/parts";
import { ReviewSummary } from "@/components/scripts/ReviewSummary";
import { SceneEditor } from "@/components/scripts/SceneEditor";
import { SceneReader, type ScriptView } from "@/components/scripts/SceneReader";
import { ScriptCuts } from "@/components/scripts/ScriptCuts";
import { ScriptTools } from "@/components/scripts/ScriptTools";
import { SendDialog } from "@/components/scripts/SendDialog";
import { useReplies } from "@/components/scripts/useReplies";
import { useSceneChanges } from "@/components/scripts/useSceneChanges";
import { useScriptDraft } from "@/components/scripts/useScriptDraft";
import { useUnsentNotes } from "@/components/scripts/useUnsentNotes";
import { ViewToggle } from "@/components/scripts/ViewToggle";
import { useErrorToast } from "@/components/useErrorToast";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { SaveState } from "@/lib/draftSaver";
import { getErrorMessage } from "@/lib/errorMessage";
import { projectPath, teamHomePath } from "@/lib/routes";
import { scriptSize } from "@/lib/scriptScenes";
import { cn } from "@/lib/utils";
import { useScriptData, type ScriptData } from "./-script.data";

export default function ScriptPage({
  teamSlug,
  scriptId,
}: {
  teamSlug: string;
  scriptId: Id<"scripts">;
}) {
  const { script, notes } = useScriptData({ scriptId });
  if (script === undefined) {
    return (
      <div className="flex h-full flex-col">
        <DashboardHeader paths={[{ label: teamSlug, href: teamHomePath(teamSlug) }]} />
      </div>
    );
  }
  if (script === null) {
    return (
      <div className="flex h-full flex-col">
        <DashboardHeader paths={[{ label: teamSlug, href: teamHomePath(teamSlug) }]} />
        <p className="p-8 text-sm">This script was deleted, or the link is wrong.</p>
      </div>
    );
  }
  return <LoadedScript teamSlug={teamSlug} script={script} notes={notes ?? []} />;
}

function LoadedScript({
  teamSlug,
  script,
  notes,
}: {
  teamSlug: string;
  script: ScriptData;
  notes: ScriptNote[];
}) {
  const navigate = useNavigate();
  const canEdit = script.role !== "viewer";
  const { showError, errorToast } = useErrorToast();
  const writing = useScriptDraft(script._id, script, canEdit);
  const { draft } = writing;
  const { changes, addedFrames, uploading, undoRemove } = useSceneChanges(
    script._id,
    writing,
    showError,
  );
  const [view, setView] = useState<ScriptView>("script");
  const [oldVersion, setOldVersion] = useState<number | null>(null);
  // What was on screen when they chose to send. If it changes behind the dialog,
  // the server refuses, rather than sending something they haven't seen.
  const [sending, setSending] = useState<{
    draftRevision: number;
    latestVersion: number;
    previous: NonNullable<ScriptData["versions"][number]>["reviewers"];
  } | null>(null);
  const removeScript = useMutation(api.scripts.remove);
  const send = useMutation(api.scriptSending.send);
  const resend = useMutation(api.scriptSending.resend);
  const removeReviewer = useMutation(api.scriptSending.removeReviewer);
  const addNote = useMutation(api.scriptNotes.add);
  const setResolved = useMutation(api.scriptNotes.setResolved);

  const latest = script.versions[0];
  const nextNumber = script.latestVersion + 1;
  const sceneIds = new Set(draft.scenes.map(({ id }) => id));
  const open = openNotes(notes);

  const { onUnsent, afterNotes } = useUnsentNotes(() =>
    showError("Add the note you're writing, or cancel it, before you go on."),
  );
  const showVersion = (number: number | null) => afterNotes(() => setOldVersion(number));

  const replies = useReplies();
  const noteActions: NoteActions = canEdit
    ? {
        onUnsent,
        replies,
        add: latest
          ? (text, place, drawing) =>
              addNote({
                scriptId: script._id,
                versionNumber: oldVersion ?? latest.number,
                sceneId: place.sceneId,
                parentId: place.parentId as Id<"scriptNotes"> | undefined,
                text,
                drawing,
              })
          : undefined,
        resolve: (noteId, resolved) =>
          setResolved({ noteId: noteId as Id<"scriptNotes">, resolved }),
      }
    : {};
  // Notes start from what someone read. On the draft, the team only answers them.
  const draftNotes = (own: ScriptNote[]) =>
    own.length ? (
      <NoteThreads
        notes={own}
        versionNumber={latest?.number ?? 0}
        actions={noteActions}
        canStart={false}
        knownScenes={sceneIds}
      />
    ) : null;
  const elsewhere = notes.filter(
    (note) => !note.parentId && (!note.sceneId || !sceneIds.has(note.sceneId)),
  );
  const elsewhereIds = new Set(elsewhere.map(({ _id }) => _id));

  const oldVersionRef = useRef(oldVersion);
  oldVersionRef.current = oldVersion;
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [oldVersion]);

  const nextNoteRef = useRef(0);
  const goToNextNote = () => {
    const note = open[nextNoteRef.current++ % open.length];
    if (note?.sceneId && sceneIds.has(note.sceneId)) scrollToScene(note.sceneId);
    else document.getElementById("script-notes")?.scrollIntoView({ behavior: "smooth" });
  };

  const openSend = async () => {
    // What is frozen has to be what is on screen.
    if (!(await writing.flush())) return;
    // They may have opened an old version while it was saving.
    if (oldVersionRef.current !== null) return;
    setSending({
      draftRevision: writing.savedRevision(),
      latestVersion: script.latestVersion,
      previous: (latest?.reviewers ?? []).filter(({ removed }) => !removed),
    });
  };
  const deleteScript = async () => {
    if (
      !confirm(
        `Delete "${script.title}"? Its versions, notes and review links are deleted too. This can't be undone.`,
      )
    )
      return;
    try {
      await removeScript({ scriptId: script._id });
      await navigate({ to: projectPath(teamSlug, script.projectId) });
    } catch (error) {
      showError(getErrorMessage(error, "Couldn't delete the script. Try again."));
    }
  };

  return (
    <div className="flex h-full flex-col">
      <DashboardHeader
        paths={[
          { label: teamSlug, href: teamHomePath(teamSlug) },
          { label: script.projectName, href: projectPath(teamSlug, script.projectId) },
          { label: draft.title || "Untitled script" },
        ]}
      >
        {canEdit && <SaveLabel state={writing.state} />}
        <ScriptMenu
          versions={script.versions}
          current={oldVersion}
          onShow={showVersion}
          onDelete={script.role === "owner" || script.role === "admin" ? deleteScript : undefined}
        />
        {/* Sending takes the draft, so only while the draft is what they see. */}
        {canEdit && oldVersion === null && (
          <Button
            // Nothing new to send yet: keep it at hand, but quiet.
            variant={latest && !script.editedSinceSent ? "outline" : "primary"}
            className="h-10 shadow-none"
            disabled={writing.state.kind === "conflict" || uploading.length > 0}
            onClick={() => void openSend()}
          >
            {nextNumber === 1 ? "Send for review" : `Send version ${nextNumber}`}
          </Button>
        )}
      </DashboardHeader>

      <div ref={scrollRef} className="flex-1 overflow-auto">
        <div
          className={cn(
            "mx-auto space-y-6 px-4 py-8 sm:px-8",
            view === "storyboard" ? "max-w-7xl" : "max-w-5xl",
          )}
        >
          {writing.state.kind === "conflict" && (
            <ConflictNotice
              by={writing.state.by}
              onKeep={writing.keepMine}
              onLoad={writing.loadServer}
            />
          )}
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="min-w-0 flex-1 basis-80">
              {oldVersion === null ? (
                <input
                  aria-label="Script title"
                  value={draft.title}
                  readOnly={!canEdit}
                  maxLength={120}
                  placeholder="Untitled script"
                  onChange={(event) => {
                    const title = event.target.value;
                    writing.edit((current) => ({ ...current, title }));
                  }}
                  className="w-full truncate border-b-2 border-transparent! bg-transparent text-3xl font-black tracking-tighter placeholder:text-(--foreground)/45 hover:border-(--border-subtle)! focus:border-(--accent)! focus:outline-none sm:text-4xl"
                />
              ) : (
                <h1 className="truncate text-3xl font-black tracking-tighter sm:text-4xl">
                  {script.versions.find(({ number }) => number === oldVersion)?.title}
                </h1>
              )}
              {oldVersion === null && (
                <p className={cn("mt-2 text-sm", quiet)}>{scriptSize(draft.scenes)}</p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {oldVersion === null && (
                <ScriptTools
                  title={draft.title || "Untitled script"}
                  note={latest && !script.editedSinceSent ? `Version ${latest.number}.` : "Draft."}
                  scenes={draft.scenes}
                  frames={{ ...script.frames, ...addedFrames }}
                />
              )}
              <ViewToggle value={view} onChange={setView} />
            </div>
          </div>

          {oldVersion !== null ? (
            <OldVersion
              scriptId={script._id}
              number={oldVersion}
              view={view}
              notes={notes}
              actions={noteActions}
              onBack={() => showVersion(null)}
            />
          ) : (
            <>
              {latest && (
                <ReviewSummary
                  version={latest}
                  earlier={earlierReaders(script.versions)}
                  edited={script.editedSinceSent}
                  openNoteCount={open.length}
                  onNextNote={goToNextNote}
                  onResend={
                    canEdit ? (id) => resend({ requestId: id as Id<"scriptRequests"> }) : undefined
                  }
                  onRemove={
                    canEdit
                      ? (id) => removeReviewer({ reviewerId: id as Id<"scriptReviewers"> })
                      : undefined
                  }
                />
              )}
              {latest && (
                <ScriptCuts
                  teamSlug={teamSlug}
                  projectId={script.projectId}
                  scriptId={script._id}
                  latestVersion={latest.number}
                  canEdit={canEdit}
                  onError={showError}
                />
              )}
              {elsewhere.length > 0 && (
                <section id="script-notes" aria-label="Notes on the whole script">
                  <h2 className="mb-3 font-black tracking-tight">Notes on the whole script</h2>
                  {draftNotes(
                    notes.filter(
                      (note) =>
                        elsewhereIds.has(note._id) ||
                        (note.parentId !== null && elsewhereIds.has(note.parentId)),
                    ),
                  )}
                </section>
              )}
              {canEdit ? (
                <SceneEditor
                  scenes={draft.scenes}
                  frames={{ ...script.frames, ...addedFrames }}
                  view={view}
                  changes={changes}
                  uploading={uploading}
                  renderNotes={(scene) =>
                    draftNotes(notes.filter(({ sceneId }) => sceneId === scene.id))
                  }
                />
              ) : (
                <SceneReader
                  scenes={draft.scenes}
                  base={null}
                  frames={script.frames}
                  view={view}
                  notes={notes}
                  versionNumber={latest?.number ?? 0}
                  actions={{}}
                />
              )}
            </>
          )}
        </div>
      </div>

      {undoRemove && (
        <div
          role="status"
          className="fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-4 border-2 border-(--border)! bg-(--foreground) px-5 py-3 text-sm text-(--foreground-inverse)"
        >
          Scene deleted
          <button
            type="button"
            onClick={undoRemove}
            className="font-bold underline underline-offset-4"
          >
            Undo
          </button>
        </div>
      )}
      {sending && (
        <SendDialog
          versionNumber={sending.latestVersion + 1}
          previous={sending.previous}
          onClose={() => setSending(null)}
          onSend={async (reviewers, message) => {
            try {
              await send({
                scriptId: script._id,
                draftRevision: sending.draftRevision,
                expectedLatestVersion: sending.latestVersion,
                reviewers,
                message,
              });
            } catch (error) {
              // They have been told it changed: sending again means the script as it is now.
              setSending({
                ...sending,
                draftRevision: writing.savedRevision(),
                latestVersion: script.latestVersion,
              });
              throw error;
            }
          }}
        />
      )}
      {errorToast}
    </div>
  );
}

/** People who can still open an older version but weren't sent the last one. */
function earlierReaders(versions: ScriptData["versions"]) {
  const seen = new Set(versions[0]?.reviewers.map(({ reviewerId }) => reviewerId));
  return versions.slice(1).flatMap(({ number, reviewers }) =>
    reviewers.flatMap((reviewer) => {
      if (reviewer.removed || seen.has(reviewer.reviewerId)) return [];
      seen.add(reviewer.reviewerId);
      return [{ ...reviewer, version: number }];
    }),
  );
}

function SaveLabel({ state }: { state: SaveState }) {
  const text =
    state.kind === "saved"
      ? "Saved"
      : state.kind === "saving"
        ? "Saving…"
        : state.kind === "failed"
          ? state.message
          : "Not saved";
  return (
    <span
      role="status"
      className={cn(
        "max-w-64 truncate text-sm",
        state.kind === "saved" || state.kind === "saving"
          ? quiet
          : "font-bold text-(--destructive)",
      )}
      title={text}
    >
      {text}
    </span>
  );
}

function ConflictNotice({
  by,
  onKeep,
  onLoad,
}: {
  by: string;
  onKeep: () => void;
  onLoad: () => void;
}) {
  return (
    <div role="alert" className="border-2 border-(--warning)! bg-(--warning-subtle) p-4">
      <p className="font-bold">{by} changed this script while you were writing.</p>
      <p className="mt-1 text-sm">Your text is still here, but it isn&apos;t saved yet.</p>
      <div className="mt-3 flex flex-wrap gap-3">
        <Button size="sm" onClick={onKeep}>
          Keep mine
        </Button>
        <Button size="sm" variant="outline" onClick={onLoad}>
          Load theirs
        </Button>
      </div>
    </div>
  );
}

function ScriptMenu({
  versions,
  current,
  onShow,
  onDelete,
}: {
  versions: ScriptData["versions"];
  current: number | null;
  onShow: (number: number | null) => void;
  onDelete?: () => Promise<void>;
}) {
  if (versions.length === 0 && !onDelete) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Versions and more"
          title="Versions and more"
          className="flex h-10 items-center gap-2 border-2 border-(--border-subtle)! px-3 text-sm font-bold hover:border-(--border)!"
        >
          {versions.length > 0 ? (
            <>
              <History className="h-4 w-4" aria-hidden="true" />
              {current === null ? "Draft" : `Version ${current}`}
            </>
          ) : (
            <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-96 overflow-y-auto">
        {versions.length > 0 && (
          <DropdownMenuItem onSelect={() => onShow(null)}>
            Draft you&apos;re writing
          </DropdownMenuItem>
        )}
        {versions.map((version) => (
          <DropdownMenuItem
            key={version.number}
            onSelect={() => onShow(version.number)}
            className="justify-between gap-6"
          >
            Version {version.number}
            <StatusBadge status={version.status} />
          </DropdownMenuItem>
        ))}
        {onDelete && (
          <>
            {versions.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem
              className="text-[#dc2626] focus:text-[#dc2626]"
              onSelect={() => void onDelete()}
            >
              <Trash2 className="mr-2 h-4 w-4" />
              Delete script
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A version as it was sent, with what changed since the one before. */
function OldVersion({
  scriptId,
  number,
  view,
  notes,
  actions,
  onBack,
}: {
  scriptId: Id<"scripts">;
  number: number;
  view: ScriptView;
  notes: ScriptNote[];
  actions: NoteActions;
  onBack: () => void;
}) {
  const version = useQuery(api.scripts.getVersion, { scriptId, number });
  const before = useQuery(
    api.scripts.getVersion,
    number > 1 ? { scriptId, number: number - 1 } : "skip",
  );
  const own = useMemo(
    () => notes.filter(({ versionNumber }) => versionNumber === number),
    [notes, number],
  );
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-2 border-(--border)! bg-(--surface-alt) px-4 py-3">
        <p className="text-sm">
          <strong>Version {number}, as it was sent.</strong>
          {number > 1 && ` Changes since version ${number - 1} are marked.`}
        </p>
        <Button size="sm" variant="outline" onClick={onBack}>
          Back to draft
        </Button>
      </div>
      {version && (number === 1 || before !== undefined) && (
        <>
          <NoteThreads
            notes={own.filter(({ sceneId }) => !sceneId)}
            versionNumber={number}
            actions={actions}
            addLabel="Add a note on the whole script"
          />
          <SceneReader
            scenes={version.scenes}
            base={before?.scenes ?? null}
            frames={{ ...before?.frames, ...version.frames }}
            view={view}
            notes={own}
            versionNumber={number}
            actions={actions}
          />
        </>
      )}
    </div>
  );
}
