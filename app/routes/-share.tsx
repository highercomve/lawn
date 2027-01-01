import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { Link, useParams } from "@tanstack/react-router";
import { useUser } from "@clerk/tanstack-react-start";
import { useEffect, useMemo, useRef, useState } from "react";
import { VideoPlayer, type VideoPlayerHandle } from "@/components/video-player/VideoPlayer";
import { ConvexError } from "convex/values";
import { useCommentDraft } from "@/components/comments/useCommentDraft";
import { ComposerDrawing } from "@/components/drawing/ComposerDrawing";
import { useFrameDrawing } from "@/components/drawing/useFrameDrawing";
import { DecisionBar } from "@/components/scripts/DecisionBar";
import { DecisionDialog, type Outcome } from "@/components/scripts/DecisionDialog";
import { ExpiredLink } from "@/components/scripts/LinkStates";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/form-error";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { triggerDownload } from "@/lib/download";
import { getErrorMessage } from "@/lib/errorMessage";
import { cn, formatDuration } from "@/lib/utils";
import { SAMPLE_REVIEW_TOKEN } from "@/lib/sampleReview";
import { TRIAL_DAYS } from "@/lib/plans";
import { useVideoPresence } from "@/lib/useVideoPresence";
import { VideoWatchers } from "@/components/presence/VideoWatchers";
import { PublicCommentList } from "@/components/comments/PublicCommentList";
import { Lock, Video, AlertCircle, MessageSquare, Clock, Download } from "lucide-react";
import { getReviewPlaybackId } from "@/lib/muxPlayback";
import { getCommentMarkers } from "@/lib/commentMarkers";
import { usePlaybackClock } from "@/lib/playbackClock";
import { usePlaybackSession } from "@/lib/usePlaybackSession";
import { PlaybackNotice, PlaybackPlaceholder } from "@/components/video-player/PlaybackStatus";
import { PlaybackTimestamp } from "@/components/video-player/PlaybackTimestamp";
import { LINK_ENDED_MESSAGE, useShareGrant } from "./-useShareGrant";
import { Logo } from "@/components/Logo";

const GUEST_NAME_KEY = "cutroom:guest-name";

type ShareComment = NonNullable<ReturnType<typeof useShareGrant>["comments"]>[number];

export default function SharePage() {
  const params = useParams({ strict: false });
  const token = params.token as string;
  const { user, isLoaded: isUserLoaded } = useUser();

  const createComment = useMutation(api.comments.createForShareGrant);
  const decide = useMutation(api.videoReviews.decide);
  const renew = useMutation(api.videoReviews.renew);
  const getPlaybackSession = useAction(api.videoActions.getSharedPlaybackSession);
  const getDownloadUrl = useAction(api.videoActions.getSharedDownloadUrl);

  const {
    shareInfo,
    videoData,
    comments,
    grantToken,
    isOpening,
    isRequesting: isRequestingGrant,
    grantError,
    passwordError,
    acquireGrant,
    getWorkingGrant,
  } = useShareGrant(token);
  // Set on a link that was emailed to one person, who can approve with it.
  const answerable = useQuery(api.videoReviews.forGrant, grantToken ? { grantToken } : "skip");
  // Kept when a grant ends and a new one loads: an answer being written doesn't
  // disappear, and a personal link is never taken for an ordinary one.
  const [lastPersonal, setLastPersonal] = useState<{
    token: string;
    personal: NonNullable<typeof answerable>;
  } | null>(null);
  if (answerable && lastPersonal?.personal !== answerable) {
    setLastPersonal({ token, personal: answerable });
  }
  const personal =
    answerable || (lastPersonal?.token === token ? lastPersonal.personal : answerable);
  const [deciding, setDeciding] = useState<Outcome | null>(null);
  const [answerNeedsNote, setAnswerNeedsNote] = useState(false);
  const [passwordInput, setPasswordInput] = useState("");
  const clock = usePlaybackClock(token);
  const draft = useCommentDraft(token);
  const { text: commentText, error: commentError, sending: isSubmittingComment } = draft;
  const [guestName, setGuestName] = useState("");
  const isSample = token === SAMPLE_REVIEW_TOKEN;
  // Notes left on the sample review stay on this screen (see sampleReview.ts).
  const [sampleNotes, setSampleNotes] = useState<ShareComment[]>([]);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const playerRef = useRef<VideoPlayerHandle | null>(null);
  /** Where to go on after the password was asked for again. */
  const [resumeTime, setResumeTime] = useState(0);

  useEffect(() => {
    setIsDownloading(false);
    setDownloadError(null);
    setPasswordInput("");
    setResumeTime(0);
  }, [token]);

  // Remember a guest reviewer's name on this device so they type it once.
  useEffect(() => {
    try {
      setGuestName(window.localStorage.getItem(GUEST_NAME_KEY) ?? "");
    } catch {
      // Storage can be unavailable (private mode); the field just starts empty.
    }
  }, []);

  const playback = usePlaybackSession({
    // The link, not the grant: a new grant doesn't interrupt what is playing.
    scopeKey: grantToken && token,
    playbackId: getReviewPlaybackId(videoData?.video),
    loadSession: async () => {
      const workingGrant = await getWorkingGrant();
      if (!workingGrant) throw new Error(LINK_ENDED_MESSAGE);
      return await getPlaybackSession({ grantToken: workingGrant });
    },
  });
  const { watchers } = useVideoPresence({
    grantToken: grantToken ?? undefined,
    enabled: Boolean(playback.source && videoData?.video),
  });

  const shownComments = useMemo((): ShareComment[] | undefined => {
    if (comments === undefined) return undefined;
    if (!sampleNotes.length) return comments;
    return [...comments, ...sampleNotes].sort((a, b) => a.timestampSeconds - b.timestampSeconds);
  }, [comments, sampleNotes]);

  const drawing = useFrameDrawing(playerRef, clock, token, grantToken ? { grantToken } : null);
  const hasUnsentNote = commentText.trim() !== "" || drawing.composer.unsent;
  const commentMarkers = useMemo(() => getCommentMarkers(shownComments), [shownComments]);

  const handleTimeUpdate = (time: number) => {
    clock.set(time);
    playback.reportTime(time);
    drawing.onTime(time);
  };

  // Writing a note pauses the video, so the note keeps the frame the person
  // was looking at when they started, not where playback reached by the time
  // they finish typing.
  const pausePlayer = () => playerRef.current?.pause();

  const handleSubmitComment = async (event: React.FormEvent) => {
    event.preventDefault();
    const name = guestName.trim();
    if (!grantToken || !commentText.trim() || isSubmittingComment) return;
    if (!user && !personal && !name) {
      draft.update({ error: "Add your name so the team knows who left the note." });
      return;
    }

    if (isSample) {
      setSampleNotes((notes) => [
        ...notes,
        {
          _id: `sample-${notes.length}`,
          _creationTime: Date.now(),
          userName: user ? (user.fullName ?? "You") : name,
          text: commentText.trim(),
          timestampSeconds: clock.get(),
          resolved: false,
          replies: [],
          parentId: "",
          userAvatarUrl: "",
          drawingId: undefined,
        },
      ]);
      draft.update({ text: "", error: null });
      return;
    }

    // Read now: a new grant may have to be asked for first.
    const { timestampSeconds = clock.get(), drawing: strokes } = drawing.composer.result();
    draft.update({ sending: true, error: null });
    drawing.composer.setLocked(true);
    try {
      const workingGrant = await getWorkingGrant();
      if (!workingGrant) {
        draft.update({ error: LINK_ENDED_MESSAGE });
        return;
      }
      await createComment({
        grantToken: workingGrant,
        text: commentText.trim(),
        timestampSeconds,
        drawing: strokes,
        ...(user || personal ? {} : { guestName: name }),
      });
      draft.update({ text: "" });
      setAnswerNeedsNote(false);
      drawing.composer.stop();
      if (!user && !personal) {
        try {
          window.localStorage.setItem(GUEST_NAME_KEY, name);
        } catch {
          // Not remembering the name is fine.
        }
      }
    } catch (error) {
      draft.update({ error: getErrorMessage(error, "Couldn't post your comment. Try again.") });
    } finally {
      draft.update({ sending: false });
      drawing.composer.setLocked(false);
    }
  };

  const handleDownload = async () => {
    if (!grantToken || isDownloading) return;

    setDownloadError(null);
    setIsDownloading(true);
    try {
      const workingGrant = await getWorkingGrant();
      if (!workingGrant) {
        setDownloadError(LINK_ENDED_MESSAGE);
        return;
      }
      const result = await getDownloadUrl({ grantToken: workingGrant });
      triggerDownload(result.url, result.filename);
    } catch (error) {
      console.error("Failed to prepare shared download:", error);
      setDownloadError(getErrorMessage(error, "Unable to prepare this download right now."));
    } finally {
      setIsDownloading(false);
    }
  };

  const isBootstrappingShare =
    shareInfo === undefined || isOpening || (grantToken !== null && videoData === undefined);

  if (isBootstrappingShare) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8]">
        <div className="text-[#888]">Opening shared video...</div>
      </div>
    );
  }

  if (shareInfo.status === "expired" && shareInfo.renewTo) {
    return <ExpiredLink email={shareInfo.renewTo} onRenew={() => renew({ token })} />;
  }

  if (shareInfo.status === "missing" || shareInfo.status === "expired") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8] p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center border-2 border-[#dc2626] bg-[#dc2626]/10">
              <AlertCircle className="h-6 w-6 text-[#dc2626]" />
            </div>
            <CardTitle>Link expired or invalid</CardTitle>
            <CardDescription>
              This share link is no longer valid. Please ask the video owner for a new link.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Link to="/" preload="intent" className="block">
              <Button variant="outline" className="w-full">
                Go to cutroom
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (shareInfo.status === "requiresPassword" && !grantToken) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8] p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center border-2 border-[#1a1a1a] bg-[#e8e8e0]">
              <Lock className="h-6 w-6 text-[#888]" />
            </div>
            <CardTitle>Password required</CardTitle>
            <CardDescription>
              This video is password protected. Enter the password to view.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={async (event) => {
                event.preventDefault();
                setResumeTime(clock.get());
                await acquireGrant(passwordInput);
              }}
              className="space-y-4"
            >
              <Input
                type="password"
                placeholder="Enter password"
                value={passwordInput}
                onChange={(event) => setPasswordInput(event.target.value)}
                autoFocus
              />
              {passwordError && <p className="text-sm text-[#dc2626]">Incorrect password</p>}
              <Button
                type="submit"
                className="w-full"
                disabled={!passwordInput || isRequestingGrant}
              >
                {isRequestingGrant ? "Verifying..." : "View video"}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (shareInfo.status === "ok" && !grantToken && grantError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8] p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center border-2 border-[#dc2626] bg-[#dc2626]/10">
              <AlertCircle className="h-6 w-6 text-[#dc2626]" />
            </div>
            <CardTitle>Couldn&apos;t open shared video</CardTitle>
            <CardDescription>{grantError}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              className="w-full"
              disabled={isRequestingGrant}
              onClick={() => void acquireGrant()}
            >
              {isRequestingGrant ? "Retrying..." : "Try again"}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!videoData?.video) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8] p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center border-2 border-[#1a1a1a] bg-[#e8e8e0]">
              <Video className="h-6 w-6 text-[#888]" />
            </div>
            <CardTitle>Video not available</CardTitle>
            <CardDescription>This video is not available or is still processing.</CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  const video = videoData.video;

  return (
    <div className="min-h-screen bg-[#f0f0e8]">
      <header className="border-b-2 border-[#1a1a1a] bg-[#f0f0e8] px-6 py-4">
        <div className="mx-auto flex max-w-6xl items-center justify-between">
          <Link preload="intent" to="/" aria-label="cutroom home" className="text-[#1a1a1a]">
            <Logo size="sm" />
          </Link>
          {personal ? (
            <p className="text-sm text-(--foreground)/65">
              Reviewing as <span className="break-all">{personal.email}</span>
            </p>
          ) : null}
          {videoData.allowDownload ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleDownload()}
              disabled={!grantToken || isDownloading}
            >
              <Download className="h-4 w-4" />
              {isDownloading ? "Preparing..." : "Download"}
            </Button>
          ) : null}
        </div>
      </header>

      {isSample ? (
        <div className="border-b-2 border-[#1a1a1a] bg-[#1a1a1a] px-6 py-4 text-[#f0f0e8]">
          <div className="mx-auto flex max-w-6xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm leading-relaxed md:text-base">
              <strong className="font-black text-[#7cb87c]">Sample review.</strong> You&apos;re the
              client: pick a moment and leave a note. No account needed.
            </p>
            <Link
              to="/sign-up"
              className="inline-flex shrink-0 items-center justify-center border-2 border-[#f0f0e8] bg-[#2d5a2d] px-4 py-2.5 text-xs font-black tracking-wider whitespace-nowrap text-[#f0f0e8] uppercase hover:bg-[#3a6a3a]"
            >
              Start {TRIAL_DAYS}-day free trial →
            </Link>
          </div>
        </div>
      ) : null}

      <main className="mx-auto max-w-6xl space-y-6 p-6">
        {downloadError ? (
          <div
            role="alert"
            className="border-2 border-[#dc2626] bg-[#dc2626]/10 px-4 py-3 text-sm text-[#7f1d1d]"
          >
            {downloadError}
          </div>
        ) : null}

        <div>
          <h1 className="text-2xl font-black text-[#1a1a1a]">{video.title}</h1>
          {video.description && <p className="mt-1 text-[#888]">{video.description}</p>}
          {personal?.message ? (
            <p className="mt-3 max-w-2xl border-l-4 border-(--accent)! pl-4 leading-relaxed break-words whitespace-pre-wrap">
              {personal.message}
            </p>
          ) : null}
          <div className="mt-2 flex items-center gap-4 text-sm text-[#888]">
            {video.duration && <span className="font-mono">{formatDuration(video.duration)}</span>}
            {shownComments && (
              <span>
                {shownComments.length} {shownComments.length === 1 ? "comment" : "comments"}
              </span>
            )}
            <VideoWatchers watchers={watchers} className="ml-auto" />
          </div>
        </div>

        <div className="overflow-hidden border-2 border-[#1a1a1a]">
          {playback.source ? (
            <>
              <PlaybackNotice playback={playback} />
              <VideoPlayer
                ref={playerRef}
                src={playback.source.url}
                sourceRevision={playback.source.revision}
                poster={playback.source.posterUrl}
                comments={commentMarkers}
                initialTime={resumeTime}
                onTimeUpdate={handleTimeUpdate}
                onPlaybackIssue={playback.reportIssue}
                overlay={drawing.overlay}
                allowDownload={false}
              />
            </>
          ) : (
            <div className="relative aspect-video overflow-hidden bg-black">
              {video.thumbnailUrl?.startsWith("http") ? (
                <img
                  src={video.thumbnailUrl}
                  alt={`${video.title} thumbnail`}
                  className="h-full w-full object-cover blur-[4px]"
                />
              ) : null}
              <div className="absolute inset-0 bg-black/45" />
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-white">
                <PlaybackPlaceholder playback={playback} />
              </div>
            </div>
          )}
        </div>

        <section className="space-y-4 border-2 border-[#1a1a1a] bg-[#e8e8e0] p-4">
          <div className="flex items-center justify-between">
            <h2 className="font-black text-[#1a1a1a]">Comments</h2>
            <span className="font-mono text-xs text-[#888]">
              <PlaybackTimestamp clock={clock} />
            </span>
          </div>

          {isUserLoaded ? (
            <form onSubmit={handleSubmitComment} className="space-y-2">
              <div className="flex items-center gap-2 text-xs text-[#666]">
                <Clock className="h-3.5 w-3.5" />
                <span id="share-comment-time">
                  Comment at <PlaybackTimestamp clock={clock} />
                </span>
              </div>
              {!user && !personal ? (
                <Input
                  value={guestName}
                  onChange={(event) => setGuestName(event.target.value)}
                  onFocus={pausePlayer}
                  placeholder="Your name"
                  aria-label="Your name"
                  autoComplete="name"
                  maxLength={60}
                />
              ) : null}
              <Textarea
                value={commentText}
                readOnly={isSubmittingComment}
                onChange={(event) => draft.update({ text: event.target.value })}
                onFocus={pausePlayer}
                placeholder="Leave a comment..."
                aria-labelledby="share-comment-time"
                className="min-h-[90px]"
              />
              {isSample ? null : <ComposerDrawing drawing={drawing.composer} />}
              <FormError message={commentError} className="text-xs" />
              {isSample && sampleNotes.length > 0 ? (
                <p className="text-xs text-[#2d5a2d]">
                  This is a sample, so your note stays on your screen. On a real review, the team
                  sees it right away, on this exact frame.
                </p>
              ) : null}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Button type="submit" disabled={!commentText.trim() || isSubmittingComment}>
                  <MessageSquare className="mr-1.5 h-4 w-4" />
                  {isSubmittingComment ? "Posting..." : "Post comment"}
                </Button>
                {/* Only once it is known to be an ordinary link: this would pass a personal one on. */}
                {!user && personal === null ? (
                  <a
                    href={`/sign-in?redirect_url=${encodeURIComponent(`/share/${token}`)}`}
                    className="text-xs text-[#666] underline underline-offset-2 hover:text-[#1a1a1a]"
                  >
                    No account needed. Have one? Sign in
                  </a>
                ) : null}
              </div>
            </form>
          ) : null}

          <PublicCommentList
            comments={shownComments}
            onSeek={(note) => drawing.showNote(note, { play: true })}
            showAge={!isSample}
          />
        </section>
      </main>

      {isSample ? null : (
        <section
          aria-labelledby="share-cta-title"
          className="mt-8 border-t-2 border-[#1a1a1a] bg-[#1a1a1a] px-6 py-8 text-[#f0f0e8]"
        >
          <div className="mx-auto flex max-w-6xl flex-col gap-5 md:flex-row md:items-center md:justify-between">
            <div className="max-w-2xl">
              <h2 id="share-cta-title" className="text-2xl font-black tracking-tight md:text-3xl">
                Send your own clients a link like this.
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-[#f0f0e8]/80 md:text-base">
                They comment on the exact frame, with no account to create. Try cutroom free for{" "}
                {TRIAL_DAYS} days, no card needed.
              </p>
            </div>
            <div className="flex shrink-0 flex-col gap-3 sm:flex-row">
              <Link
                to="/sign-up"
                className="inline-flex items-center justify-center border-2 border-[#f0f0e8] bg-[#2d5a2d] px-5 py-3 text-xs font-black tracking-wider whitespace-nowrap text-[#f0f0e8] uppercase hover:bg-[#3a6a3a]"
              >
                Start free trial →
              </Link>
              <Link
                to="/"
                hash="tour"
                className="inline-flex items-center justify-center border-2 border-[#f0f0e8] px-5 py-3 text-xs font-black tracking-wider whitespace-nowrap text-[#f0f0e8] uppercase hover:bg-[#f0f0e8] hover:text-[#1a1a1a]"
              >
                Watch the 37s tour
              </Link>
            </div>
          </div>
        </section>
      )}

      <footer
        className={cn("border-t-2 border-[#1a1a1a] px-6 py-4", isSample ? "mt-8" : "border-t-0")}
      >
        <div className="mx-auto max-w-6xl text-center text-sm text-[#888]">
          Shared via{" "}
          <Link to="/" preload="intent" className="font-bold text-[#1a1a1a] hover:text-[#2d5a2d]">
            cutroom
          </Link>
          , a{" "}
          <a href="https://devcrowd.it/" className="font-bold text-[#1a1a1a] hover:text-[#2d5a2d]">
            DevCrowdIT
          </a>{" "}
          product
        </div>
      </footer>

      {personal ? (
        <DecisionBar
          versionNumber={personal.versionNumber}
          decision={personal.decision}
          closed={
            personal.isNewest
              ? null
              : "There is a newer version of this video, so this one can't be answered any more."
          }
          hint={
            answerNeedsNote && hasUnsentNote
              ? {
                  text: "Post the comment you started, or clear it, before you answer.",
                  urgent: true,
                }
              : { text: "Watch it, leave comments, then answer.", urgent: false }
          }
          onAnswer={(outcome) => {
            // An answer is final, so a comment or drawing still being made goes first.
            setAnswerNeedsNote(hasUnsentNote);
            if (!hasUnsentNote) setDeciding(outcome);
          }}
        />
      ) : null}
      {deciding && personal ? (
        <DecisionDialog
          kind="video"
          outcome={deciding}
          title={video.title}
          versionNumber={personal.versionNumber}
          noteCount={personal.noteCount}
          onClose={() => setDeciding(null)}
          onConfirm={async (note) => {
            const workingGrant = await getWorkingGrant();
            if (!workingGrant) throw new ConvexError(LINK_ENDED_MESSAGE);
            await decide({ grantToken: workingGrant, outcome: deciding, note });
          }}
        />
      ) : null}
    </div>
  );
}
