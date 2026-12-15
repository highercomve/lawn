import { useAction, useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import { Link, useParams } from "@tanstack/react-router";
import { useUser } from "@clerk/tanstack-react-start";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { VideoPlayer, type VideoPlayerHandle } from "@/components/video-player/VideoPlayer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { triggerDownload } from "@/lib/download";
import { cn, formatDuration, formatTimestamp, formatRelativeTime } from "@/lib/utils";
import { SAMPLE_REVIEW_TOKEN } from "@/lib/sampleReview";
import { TRIAL_DAYS } from "@/lib/plans";
import { useVideoPresence } from "@/lib/useVideoPresence";
import { VideoWatchers } from "@/components/presence/VideoWatchers";
import { CommentText } from "@/components/comments/CommentText";
import { Lock, Video, AlertCircle, MessageSquare, Clock, Download } from "lucide-react";
import {
  prefetchHlsRuntime,
  selectMuxPlaybackSource,
  type MuxPlaybackRecovery,
} from "@/lib/muxPlayback";
import { useShareData } from "./-share.data";
import { Logo } from "@/components/Logo";

type PlaybackRecoveryRequest = {
  scopeKey: string;
  playbackId: string;
  revision: number;
};

type PlaybackRecoveryError = PlaybackRecoveryRequest & {
  message: string;
};

type GrantRequest = {
  shareToken: string;
  requestId: number;
};

const GUEST_NAME_KEY = "cutroom:guest-name";

type ShareComment = NonNullable<ReturnType<typeof useShareData>["comments"]>[number];

export default function SharePage() {
  const params = useParams({ strict: false });
  const token = params.token as string;
  const { user, isLoaded: isUserLoaded } = useUser();

  const issueAccessGrant = useMutation(api.shareLinks.issueAccessGrant);
  const createComment = useMutation(api.comments.createForShareGrant);
  const getPlaybackSession = useAction(api.videoActions.getSharedPlaybackSession);
  const getDownloadUrl = useAction(api.videoActions.getSharedDownloadUrl);

  const [accessGrant, setAccessGrant] = useState<{
    shareToken: string;
    grantToken: string;
  } | null>(null);
  const grantToken =
    accessGrant != null && accessGrant.shareToken === token ? accessGrant.grantToken : null;
  const [hasAttemptedAutoGrant, setHasAttemptedAutoGrant] = useState(false);
  const [grantError, setGrantError] = useState<{
    shareToken: string;
    message: string;
  } | null>(null);
  const activeGrantError =
    grantError != null && grantError.shareToken === token ? grantError.message : null;
  const [passwordInput, setPasswordInput] = useState("");
  const [passwordError, setPasswordError] = useState(false);
  const [grantRequest, setGrantRequest] = useState<GrantRequest | null>(null);
  const [playbackRecovery, setPlaybackRecovery] = useState<MuxPlaybackRecovery | null>(null);
  const [playbackRequest, setPlaybackRequest] = useState<PlaybackRecoveryRequest | null>(null);
  const [playbackRecoveryError, setPlaybackRecoveryError] = useState<PlaybackRecoveryError | null>(
    null,
  );
  const [currentTime, setCurrentTime] = useState(0);
  const [commentText, setCommentText] = useState("");
  const [guestName, setGuestName] = useState("");
  const isSample = token === SAMPLE_REVIEW_TOKEN;
  // Notes left on the sample review stay on this screen (see sampleReview.ts).
  const [sampleNotes, setSampleNotes] = useState<ShareComment[]>([]);
  const [isSubmittingComment, setIsSubmittingComment] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const playerRef = useRef<VideoPlayerHandle | null>(null);
  const grantRequestIdRef = useRef(0);
  const activeGrantRequestRef = useRef<GrantRequest | null>(null);
  const isRequestingGrant = grantRequest != null && grantRequest.shareToken === token;

  useEffect(() => {
    setIsDownloading(false);
    setDownloadError(null);
  }, [token]);

  // Remember a guest reviewer's name on this device so they type it once.
  useEffect(() => {
    try {
      setGuestName(window.localStorage.getItem(GUEST_NAME_KEY) ?? "");
    } catch {
      // Storage can be unavailable (private mode); the field just starts empty.
    }
  }, []);

  const { shareInfo, videoData, comments } = useShareData({ token, grantToken });
  const bucketPlaybackId =
    grantToken && videoData?.video?.bucketPlayback
      ? "bucket:" + videoData.video.bucketPlayback.prefix
      : null;
  const muxPlaybackId =
    bucketPlaybackId ?? (grantToken ? videoData?.video?.muxPlaybackId : null) ?? null;
  const playbackSource = selectMuxPlaybackSource({
    scopeKey: token,
    playbackId: muxPlaybackId,
    recovery: playbackRecovery,
  });
  const activePlaybackRequest =
    playbackRequest != null &&
    playbackRequest.scopeKey === token &&
    playbackRequest.playbackId === muxPlaybackId
      ? playbackRequest
      : null;
  const activePlaybackError =
    playbackRecoveryError != null &&
    playbackRecoveryError.scopeKey === token &&
    playbackRecoveryError.playbackId === muxPlaybackId
      ? playbackRecoveryError.message
      : null;
  const isLoadingPlayback = activePlaybackRequest !== null;
  const canTrackPresence = Boolean(playbackSource && videoData?.video?._id);
  const { watchers } = useVideoPresence({
    videoId: videoData?.video?._id,
    enabled: canTrackPresence,
    shareToken: token,
  });

  useEffect(() => {
    if (!muxPlaybackId) return;
    prefetchHlsRuntime();
  }, [muxPlaybackId]);

  useEffect(() => {
    grantRequestIdRef.current += 1;
    activeGrantRequestRef.current = null;
    setGrantRequest(null);
    setAccessGrant(null);
    setHasAttemptedAutoGrant(false);
    setGrantError(null);
    setPasswordInput("");
    setPasswordError(false);
  }, [token]);

  const acquireGrant = useCallback(
    (password?: string) => {
      if (activeGrantRequestRef.current?.shareToken === token) return null;

      const request = {
        shareToken: token,
        requestId: ++grantRequestIdRef.current,
      };
      activeGrantRequestRef.current = request;
      setGrantRequest(request);
      setGrantError(null);
      setPasswordError(false);

      const isCurrentRequest = () =>
        activeGrantRequestRef.current?.requestId === request.requestId &&
        activeGrantRequestRef.current.shareToken === request.shareToken;

      return issueAccessGrant({ token, password })
        .then((result) => {
          if (!isCurrentRequest()) return false;
          if (result.ok && result.grantToken) {
            setAccessGrant({ shareToken: token, grantToken: result.grantToken });
            return true;
          }

          if (password) {
            setPasswordError(true);
          } else {
            setGrantError({
              shareToken: token,
              message: "Unable to open this shared video. Please try again.",
            });
          }
          return false;
        })
        .catch(() => {
          if (isCurrentRequest()) {
            if (password) {
              setPasswordError(true);
            } else {
              setGrantError({
                shareToken: token,
                message: "Unable to open this shared video. Please try again.",
              });
            }
          }
          return false;
        })
        .finally(() => {
          if (!isCurrentRequest()) return;
          activeGrantRequestRef.current = null;
          setGrantRequest(null);
        });
    },
    [issueAccessGrant, token],
  );

  useEffect(() => {
    if (!shareInfo || grantToken) return;
    if (shareInfo.status !== "ok" || hasAttemptedAutoGrant) return;

    const request = acquireGrant();
    if (!request) return;
    setHasAttemptedAutoGrant(true);
    void request;
  }, [acquireGrant, grantToken, hasAttemptedAutoGrant, shareInfo]);

  const requestPlaybackRecovery = useCallback(() => {
    if (!grantToken || !muxPlaybackId) return;
    setPlaybackRecoveryError(null);
    setPlaybackRequest((request) => {
      if (request != null && request.scopeKey === token && request.playbackId === muxPlaybackId) {
        return request;
      }
      return {
        scopeKey: token,
        playbackId: muxPlaybackId,
        revision: (playbackSource?.revision ?? 0) + 1,
      };
    });
  }, [grantToken, muxPlaybackId, playbackSource?.revision, token]);

  useEffect(() => {
    if (!bucketPlaybackId) return;
    setPlaybackRequest({ scopeKey: token, playbackId: bucketPlaybackId, revision: 1 });
  }, [token, bucketPlaybackId]);

  const handlePlaybackIssue = useCallback(() => {
    if (!muxPlaybackId || !playbackSource || activePlaybackRequest) return;
    if (playbackSource.revision > 0) {
      setPlaybackRecoveryError({
        scopeKey: token,
        playbackId: muxPlaybackId,
        revision: playbackSource.revision,
        message: "Unable to load the stream.",
      });
      return;
    }
    requestPlaybackRecovery();
  }, [activePlaybackRequest, muxPlaybackId, playbackSource, requestPlaybackRecovery, token]);

  useEffect(() => {
    if (!grantToken || !activePlaybackRequest) return;

    let cancelled = false;
    const request = activePlaybackRequest;

    void getPlaybackSession({ grantToken })
      .then((session) => {
        if (cancelled) return;
        setPlaybackRecovery({
          ...request,
          ...session,
        });
        setPlaybackRecoveryError(null);
      })
      .catch(() => {
        if (cancelled) return;
        setPlaybackRecoveryError({
          ...request,
          message: "Unable to load playback session.",
        });
      })
      .finally(() => {
        if (cancelled) return;
        setPlaybackRequest((current) =>
          current != null &&
          current.scopeKey === request.scopeKey &&
          current.playbackId === request.playbackId &&
          current.revision === request.revision
            ? null
            : current,
        );
      });

    return () => {
      cancelled = true;
    };
  }, [activePlaybackRequest, getPlaybackSession, grantToken]);

  const shownComments = useMemo((): ShareComment[] | undefined => {
    if (comments === undefined) return undefined;
    if (!sampleNotes.length) return comments;
    return [...comments, ...sampleNotes].sort((a, b) => a.timestampSeconds - b.timestampSeconds);
  }, [comments, sampleNotes]);

  const flattenedComments = useMemo(() => {
    if (!shownComments)
      return [] as Array<{ _id: string; timestampSeconds: number; resolved: boolean }>;

    const markers: Array<{ _id: string; timestampSeconds: number; resolved: boolean }> = [];
    for (const comment of shownComments) {
      markers.push({
        _id: comment._id,
        timestampSeconds: comment.timestampSeconds,
        resolved: comment.resolved,
      });
      for (const reply of comment.replies) {
        markers.push({
          _id: reply._id,
          timestampSeconds: reply.timestampSeconds,
          resolved: reply.resolved,
        });
      }
    }
    return markers;
  }, [shownComments]);

  // Writing a note pauses the video, so the note keeps the frame the person
  // was looking at when they started, not where playback reached by the time
  // they finish typing.
  const pausePlayer = () => playerRef.current?.pause();

  const handleSubmitComment = async (event: React.FormEvent) => {
    event.preventDefault();
    const name = guestName.trim();
    if (!grantToken || !commentText.trim() || isSubmittingComment) return;
    if (!user && !name) {
      setCommentError("Add your name so the team knows who left the note.");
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
          timestampSeconds: currentTime,
          resolved: false,
          replies: [],
          parentId: "",
          userAvatarUrl: "",
        },
      ]);
      setCommentText("");
      setCommentError(null);
      return;
    }

    setIsSubmittingComment(true);
    setCommentError(null);
    try {
      await createComment({
        grantToken,
        text: commentText.trim(),
        timestampSeconds: currentTime,
        ...(user ? {} : { guestName: name }),
      });
      setCommentText("");
      if (!user) {
        try {
          window.localStorage.setItem(GUEST_NAME_KEY, name);
        } catch {
          // Not remembering the name is fine.
        }
      }
    } catch {
      setCommentError("Couldn't post your comment. Try again.");
    } finally {
      setIsSubmittingComment(false);
    }
  };

  const handleDownload = useCallback(async () => {
    if (!grantToken || isDownloading) return;

    setDownloadError(null);
    setIsDownloading(true);
    try {
      const result = await getDownloadUrl({ grantToken });
      triggerDownload(result.url, result.filename);
    } catch (error) {
      console.error("Failed to prepare shared download:", error);
      setDownloadError(
        error instanceof Error ? error.message : "Unable to prepare this download right now.",
      );
    } finally {
      setIsDownloading(false);
    }
  }, [getDownloadUrl, grantToken, isDownloading]);

  const isBootstrappingShare =
    shareInfo === undefined ||
    (shareInfo?.status === "ok" &&
      ((!grantToken && (!hasAttemptedAutoGrant || isRequestingGrant)) ||
        (Boolean(grantToken) && videoData === undefined)));

  if (isBootstrappingShare) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8]">
        <div className="text-[#888]">Opening shared video...</div>
      </div>
    );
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

  if (shareInfo.status === "ok" && !grantToken && activeGrantError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8] p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center border-2 border-[#dc2626] bg-[#dc2626]/10">
              <AlertCircle className="h-6 w-6 text-[#dc2626]" />
            </div>
            <CardTitle>Couldn&apos;t open shared video</CardTitle>
            <CardDescription>{activeGrantError}</CardDescription>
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
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleDownload()}
            disabled={!grantToken || isDownloading}
          >
            <Download className="h-4 w-4" />
            {isDownloading ? "Preparing..." : "Download"}
          </Button>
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
          {playbackSource ? (
            <>
              {isLoadingPlayback || activePlaybackError ? (
                <div
                  className="flex items-center justify-between gap-3 bg-[#2a2114] px-4 py-2 text-sm text-[#fff1d5]"
                  role="status"
                  aria-live="polite"
                >
                  <span>{isLoadingPlayback ? "Repairing playback…" : activePlaybackError}</span>
                  {activePlaybackError && !isLoadingPlayback ? (
                    <Button variant="outline" size="sm" onClick={requestPlaybackRecovery}>
                      Retry
                    </Button>
                  ) : null}
                </div>
              ) : null}
              <VideoPlayer
                ref={playerRef}
                src={playbackSource.url}
                sourceRevision={playbackSource.revision}
                poster={playbackSource.posterUrl}
                comments={flattenedComments}
                onTimeUpdate={setCurrentTime}
                onPlaybackIssue={handlePlaybackIssue}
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
                <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/20 border-t-white/80" />
                <p className="text-sm font-medium text-white/85">
                  {activePlaybackError ??
                    (isLoadingPlayback ? "Loading stream..." : "Preparing stream...")}
                </p>
              </div>
            </div>
          )}
        </div>

        <section className="space-y-4 border-2 border-[#1a1a1a] bg-[#e8e8e0] p-4">
          <div className="flex items-center justify-between">
            <h2 className="font-black text-[#1a1a1a]">Comments</h2>
            <span className="font-mono text-xs text-[#888]">{formatTimestamp(currentTime)}</span>
          </div>

          {isUserLoaded ? (
            <form onSubmit={handleSubmitComment} className="space-y-2">
              <div className="flex items-center gap-2 text-xs text-[#666]">
                <Clock className="h-3.5 w-3.5" />
                Comment at {formatTimestamp(currentTime)}
              </div>
              {!user ? (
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
                onChange={(event) => setCommentText(event.target.value)}
                onFocus={pausePlayer}
                placeholder="Leave a comment..."
                aria-label={`Comment at ${formatTimestamp(currentTime)}`}
                className="min-h-[90px]"
              />
              {commentError ? <p className="text-xs text-[#dc2626]">{commentError}</p> : null}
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
                {!user ? (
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

          {shownComments === undefined ? (
            <p className="text-sm text-[#888]">Loading comments...</p>
          ) : shownComments.length === 0 ? (
            <p className="text-sm text-[#888]">No comments yet.</p>
          ) : (
            <div className="space-y-3">
              {shownComments.map((comment) => (
                <article key={comment._id} className="border-2 border-[#1a1a1a] bg-[#f0f0e8] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-sm font-bold text-[#1a1a1a]">{comment.userName}</div>
                    <button
                      type="button"
                      className="font-mono text-xs text-[#2d5a2d] hover:text-[#1a1a1a]"
                      onClick={() =>
                        playerRef.current?.seekTo(comment.timestampSeconds, { play: true })
                      }
                    >
                      {formatTimestamp(comment.timestampSeconds)}
                    </button>
                  </div>
                  <p className="mt-1 text-sm break-words whitespace-pre-wrap text-[#1a1a1a]">
                    <CommentText text={comment.text} />
                  </p>
                  {isSample ? null : (
                    <p className="mt-1 text-[11px] text-[#888]">
                      {formatRelativeTime(comment._creationTime)}
                    </p>
                  )}

                  {comment.replies.length > 0 ? (
                    <div className="mt-3 ml-4 space-y-2 border-l-2 border-[#1a1a1a] pl-3">
                      {comment.replies.map((reply) => (
                        <div key={reply._id} className="text-sm">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-[#1a1a1a]">{reply.userName}</span>
                            <button
                              type="button"
                              className="font-mono text-xs text-[#2d5a2d] hover:text-[#1a1a1a]"
                              onClick={() =>
                                playerRef.current?.seekTo(reply.timestampSeconds, { play: true })
                              }
                            >
                              {formatTimestamp(reply.timestampSeconds)}
                            </button>
                          </div>
                          <p className="break-words whitespace-pre-wrap text-[#1a1a1a]">
                            <CommentText text={reply.text} />
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </article>
              ))}
            </div>
          )}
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
    </div>
  );
}
