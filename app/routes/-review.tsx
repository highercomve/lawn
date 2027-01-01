import { useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Logo } from "@/components/Logo";
import { DecisionBar } from "@/components/scripts/DecisionBar";
import { DecisionDialog, type Outcome } from "@/components/scripts/DecisionDialog";
import { Centered, DeadLink, ExpiredLink } from "@/components/scripts/LinkStates";
import { NoteThreads, type NoteActions } from "@/components/scripts/NoteThreads";
import { quiet } from "@/components/scripts/parts";
import { SceneReader, type ScriptView } from "@/components/scripts/SceneReader";
import { useUnsentNotes } from "@/components/scripts/useUnsentNotes";
import { ScriptTools } from "@/components/scripts/ScriptTools";
import { ViewToggle } from "@/components/scripts/ViewToggle";
import { scriptSize } from "@/lib/scriptScenes";
import { cn } from "@/lib/utils";

type Review = Extract<
  NonNullable<ReturnType<typeof useQuery<typeof api.scriptReview.open>>>,
  { status: "ok" }
>;

/** What a client sees: the script they were sent, notes, and two answers. */
export default function ReviewPage({ token }: { token: string }) {
  // Opens on the newest version they were asked about, then stays on it: a version
  // that arrives while they write must not change the page under them.
  const [version, setVersion] = useState<number | undefined>();
  const review = useQuery(api.scriptReview.open, { token, version });
  if (version === undefined && review?.status === "ok") setVersion(review.number);
  // Keeps the page in place while another version loads.
  const [shown, setShown] = useState(review);
  if (review && review !== shown) setShown(review);

  const renew = useMutation(api.scriptReview.renew);
  const markOpened = useMutation(api.scriptReview.markOpened);
  const isOpen = review?.status === "ok";
  useEffect(() => {
    if (isOpen) void markOpened({ token }).catch(() => undefined);
  }, [isOpen, markOpened, token]);

  if (!shown) {
    return (
      <Centered>
        <p role="status" className={cn("text-sm", quiet)}>
          Opening the script…
        </p>
      </Centered>
    );
  }
  if (shown.status === "missing") return <DeadLink />;
  if (shown.status === "expired")
    return <ExpiredLink email={shown.email} onRenew={() => renew({ token })} />;
  return (
    // Still while another version loads: a note started now would land on that one.
    <div inert={review === undefined} aria-busy={review === undefined}>
      <OpenReview
        token={token}
        review={shown}
        onVersion={(number) => {
          setVersion(number);
          window.scrollTo({ top: 0 });
        }}
      />
    </div>
  );
}

function OpenReview({
  token,
  review,
  onVersion,
}: {
  token: string;
  review: Review;
  onVersion: (number: number) => void;
}) {
  const [view, setView] = useState<ScriptView>(() =>
    // Pictures first when it is a storyboard: every scene has one.
    review.scenes.every(({ frameId }) => frameId) ? "storyboard" : "script",
  );
  const [showChanges, setShowChanges] = useState(true);
  const [deciding, setDeciding] = useState<Outcome | null>(null);
  const addNote = useMutation(api.scriptReview.addNote);
  const decide = useMutation(api.scriptReview.decide);

  const newest = review.versions[0];
  // An answer is final, and another version has other scenes: both wait for a note
  // that is still being written.
  const { onUnsent, afterNotes, warned } = useUnsentNotes();

  const actions: NoteActions = {
    onUnsent,
    reviewToken: token,
    add: (text, place, drawing) =>
      addNote({
        token,
        versionNumber: review.number,
        sceneId: place.sceneId,
        parentId: place.parentId as Id<"scriptNotes"> | undefined,
        text,
        drawing,
      }),
  };
  const mine = review.notes.filter(
    (note) => note.isMine && note.versionNumber === review.number,
  ).length;
  const sceneIds = new Set(review.scenes.map(({ id }) => id));
  const general = review.notes.filter((note) => !note.sceneId || !sceneIds.has(note.sceneId));
  const canDecide = review.isLatest && !review.decision;

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-b-2 border-(--border)! px-4 py-4 sm:px-8">
        <Logo />
        <p className={cn("text-sm", quiet)}>
          Reviewing as <span className="break-all">{review.reviewer.email}</span>
        </p>
      </header>

      <main
        className={cn(
          "mx-auto w-full flex-1 space-y-8 px-4 py-8 sm:px-8 sm:py-12",
          view === "storyboard" ? "max-w-7xl" : "max-w-5xl",
        )}
      >
        <div>
          <h1
            id="review-title"
            className="text-4xl leading-none font-black tracking-tighter text-balance break-words sm:text-6xl"
          >
            {review.title}
          </h1>
          <p className={cn("mt-4 text-sm leading-relaxed", quiet)}>
            Version {review.number} from {review.sentByName}
            {review.sentByName !== review.teamName && ` at ${review.teamName}`}.{" "}
            {scriptSize(review.scenes)}.
          </p>
          {review.message && (
            <p className="mt-6 max-w-2xl border-l-4 border-(--accent)! pl-4 leading-relaxed break-words whitespace-pre-wrap">
              {review.message}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <ViewToggle value={view} onChange={setView} />
          <ScriptTools
            title={review.title}
            note={`Version ${review.number}.`}
            scenes={review.scenes}
            frames={review.frames}
          />
          {review.versions.length > 1 && (
            <label className="flex items-center gap-2 text-sm font-bold">
              Version
              <select
                value={review.number}
                onChange={(event) => {
                  const number = Number(event.target.value);
                  afterNotes(() => onVersion(number));
                }}
                className="h-10 border-2 border-(--border)! bg-(--background) px-2 text-base sm:text-sm"
              >
                {review.versions.map((number) => (
                  <option key={number} value={number}>
                    {number === newest ? `${number} (newest)` : number}
                  </option>
                ))}
              </select>
            </label>
          )}
          {review.base && (
            <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm font-bold">
              <input
                type="checkbox"
                checked={showChanges}
                onChange={(event) => setShowChanges(event.target.checked)}
                className="h-5 w-5 accent-(--accent)"
              />
              Show what changed since version {review.base.number}
            </label>
          )}
        </div>

        {!review.isLatest && review.number === newest && (
          <p className="border-2 border-(--border)! bg-(--surface-alt) px-4 py-3 text-sm leading-relaxed">
            There is a newer version that wasn&apos;t sent to you, so this one can&apos;t be
            answered any more.
          </p>
        )}

        <SceneReader
          scenes={review.scenes}
          base={review.base && showChanges ? review.base.scenes : null}
          frames={review.frames}
          view={view}
          notes={review.notes}
          versionNumber={review.number}
          actions={actions}
        />

        <section aria-labelledby="general-notes" className="border-t-2 border-(--border)! pt-6">
          <h2 id="general-notes" className="mb-3 text-xl font-black tracking-tight">
            About the whole script
          </h2>
          <NoteThreads
            key={review.number}
            notes={general}
            versionNumber={review.number}
            actions={actions}
            knownScenes={sceneIds}
            addLabel="Add a note on the whole script"
          />
        </section>
      </main>

      {(canDecide || review.decision || review.number !== newest || warned) && (
        <DecisionBar
          versionNumber={review.number}
          decision={review.number === newest ? review.decision : null}
          closed={canDecide || review.number !== newest ? null : ""}
          newer={
            review.number === newest
              ? undefined
              : { number: newest, onRead: () => afterNotes(() => onVersion(newest)) }
          }
          hint={
            warned
              ? {
                  text: "Add the note you're writing, or cancel it, before you go on.",
                  urgent: true,
                }
              : {
                  text:
                    mine === 0
                      ? "Add notes to any scene, then answer."
                      : mine === 1
                        ? "1 note from you on this version."
                        : `${mine} notes from you on this version.`,
                  urgent: false,
                }
          }
          onAnswer={(outcome) => afterNotes(() => setDeciding(outcome))}
        />
      )}
      {deciding && (
        <DecisionDialog
          outcome={deciding}
          title={review.title}
          versionNumber={review.number}
          noteCount={mine}
          onClose={() => setDeciding(null)}
          onConfirm={(note) =>
            decide({ token, versionNumber: review.number, outcome: deciding, note })
          }
        />
      )}
    </div>
  );
}
