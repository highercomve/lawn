import { useAction, useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useUser } from "@clerk/tanstack-react-start";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { VideoPlayer, type VideoPlayerHandle } from "@/components/video-player/VideoPlayer";
import { useFrameDrawing } from "@/components/drawing/useFrameDrawing";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/form-error";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PublicCommentList } from "@/components/comments/PublicCommentList";
import { triggerDownload } from "@/lib/download";
import { getErrorMessage } from "@/lib/errorMessage";
import { watchPath } from "@/lib/routes";
import { cn, formatDuration } from "@/lib/utils";
import {
  AlertCircle,
  Layers3,
  MessageSquare,
  Clock,
  Download,
  PanelRightClose,
  PanelRightOpen,
  X,
} from "lucide-react";
import { useSidebarCollapsed } from "@/lib/useSidebarCollapsed";
import { getReviewPlaybackId } from "@/lib/muxPlayback";
import { getCommentMarkers } from "@/lib/commentMarkers";
import { usePlaybackClock } from "@/lib/playbackClock";
import { usePlaybackSession } from "@/lib/usePlaybackSession";
import { PlaybackNotice, PlaybackPlaceholder } from "@/components/video-player/PlaybackStatus";
import { PlaybackTimestamp } from "@/components/video-player/PlaybackTimestamp";
import { useWatchData } from "./-watch.data";
import { Logo } from "@/components/Logo";

export default function WatchPage() {
  const params = useParams({ strict: false });
  const publicId = params.publicId as string;
  const navigate = useNavigate();
  const { user, isLoaded: isUserLoaded } = useUser();

  const createComment = useMutation(api.comments.createForPublic);
  const getPlaybackSession = useAction(api.videoActions.getPublicPlaybackSession);
  const getDownloadUrl = useAction(api.videoActions.getPublicDownloadUrl);

  const { videoData, versions, comments } = useWatchData({ publicId });
  const clock = usePlaybackClock(publicId);
  const [commentText, setCommentText] = useState("");
  const [isSubmittingComment, setIsSubmittingComment] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [mobileCommentsOpen, setMobileCommentsOpen] = useState(false);
  const [sidebarCollapsed, toggleSidebarCollapsed] = useSidebarCollapsed();
  const playerRef = useRef<VideoPlayerHandle | null>(null);
  const playback = usePlaybackSession({
    scopeKey: publicId,
    playbackId: getReviewPlaybackId(videoData?.video),
    loadSession: (scopeKey) => getPlaybackSession({ publicId: scopeKey }),
  });

  useEffect(() => {
    setIsDownloading(false);
    setDownloadError(null);
  }, [publicId]);

  const drawing = useFrameDrawing(playerRef, clock, publicId, { publicId });
  const commentMarkers = useMemo(() => getCommentMarkers(comments), [comments]);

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
    if (!commentText.trim() || isSubmittingComment) return;

    setIsSubmittingComment(true);
    setCommentError(null);
    try {
      await createComment({
        publicId,
        text: commentText.trim(),
        timestampSeconds: clock.get(),
      });
      setCommentText("");
    } catch (error) {
      setCommentError(getErrorMessage(error, "Couldn't post your comment. Try again."));
    } finally {
      setIsSubmittingComment(false);
    }
  };

  const handleDownload = useCallback(async () => {
    if (isDownloading) return;

    setDownloadError(null);
    setIsDownloading(true);
    try {
      const result = await getDownloadUrl({ publicId });
      triggerDownload(result.url, result.filename);
    } catch (error) {
      console.error("Failed to prepare public download:", error);
      setDownloadError(getErrorMessage(error, "Unable to prepare this download right now."));
    } finally {
      setIsDownloading(false);
    }
  }, [getDownloadUrl, isDownloading, publicId]);

  if (videoData === undefined) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8]">
        <div className="text-[#888]">Loading...</div>
      </div>
    );
  }

  if (videoData?.processing) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8] p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center border-2 border-[#1a1a1a]">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-[#1a1a1a]/20 border-t-[#1a1a1a]" />
            </div>
            <CardTitle>Processing video</CardTitle>
            <CardDescription>
              {videoData.title ? `“${videoData.title}” is` : "This video is"} still processing and
              will be ready to watch shortly. This page updates automatically.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  if (!videoData?.video) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8] p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center border-2 border-[#dc2626] bg-[#dc2626]/10">
              <AlertCircle className="h-6 w-6 text-[#dc2626]" />
            </div>
            <CardTitle>Video unavailable</CardTitle>
            <CardDescription>
              This video is private, invalid, or no longer available.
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

  const video = videoData.video;
  // Shown in the sidebar and in the mobile overlay.
  const commentComposer =
    isUserLoaded && user ? (
      <form onSubmit={handleSubmitComment} className="space-y-2">
        <div className="flex items-center gap-2 text-xs text-[#666]">
          <Clock className="h-3.5 w-3.5" />
          Comment at <PlaybackTimestamp clock={clock} />
        </div>
        <Textarea
          value={commentText}
          readOnly={isSubmittingComment}
          onChange={(event) => setCommentText(event.target.value)}
          onFocus={pausePlayer}
          placeholder="Leave a comment..."
          className="min-h-[90px] text-sm"
        />
        <FormError message={commentError} className="text-xs" />
        <Button
          type="submit"
          size="sm"
          disabled={!commentText.trim() || isSubmittingComment}
          className="w-full"
        >
          <MessageSquare className="mr-1.5 h-4 w-4" />
          {isSubmittingComment ? "Posting..." : "Post comment"}
        </Button>
      </form>
    ) : (
      <a
        href={`/sign-in?redirect_url=${encodeURIComponent(`/watch/${publicId}`)}`}
        className="block"
      >
        <Button className="w-full">
          <MessageSquare className="mr-1.5 h-4 w-4" />
          Sign in to comment
        </Button>
      </a>
    );

  return (
    <div className="flex h-[100dvh] flex-col bg-[#f0f0e8]">
      {/* Header */}
      <header className="flex flex-shrink-0 items-center justify-between border-b-2 border-[#1a1a1a] bg-[#f0f0e8] px-5 py-3">
        <div className="flex items-center gap-4 md:min-w-0">
          <Link preload="intent" to="/" aria-label="cutroom home" className="text-[#1a1a1a]">
            <Logo size="sm" />
          </Link>
          <div className="h-4 w-[2px] bg-[#1a1a1a]/20" />
          <h1 className="max-w-[150px] truncate text-base font-black sm:max-w-[300px]">
            {video.title}
          </h1>
        </div>
        <div className="flex items-center gap-3 text-xs text-[#888]">
          {video.duration && (
            <>
              <span className="hidden text-[#ccc] sm:inline">·</span>
              <span className="hidden font-mono sm:inline">{formatDuration(video.duration)}</span>
            </>
          )}
          {versions && versions.length > 1 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8"
                  aria-label={`Select version, currently v${video.versionNumber}`}
                >
                  <Layers3 className="h-4 w-4" />
                  <span className="hidden font-mono sm:inline">v{video.versionNumber}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-44">
                <DropdownMenuLabel>Versions</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuRadioGroup value={video.publicId}>
                  {versions.map((version) => (
                    <DropdownMenuRadioItem
                      key={version.publicId}
                      value={version.publicId}
                      onSelect={() => {
                        if (version.publicId !== video.publicId) {
                          void navigate({ to: watchPath(version.publicId) });
                        }
                      }}
                    >
                      <span className="font-mono font-bold">v{version.versionNumber}</span>
                      {version.isLatest && <span className="ml-2 text-xs text-[#888]">Latest</span>}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Link
            to="/sign-up"
            className="hidden font-bold whitespace-nowrap text-[#1a1a1a] underline hover:text-[#2d5a2d] md:inline"
          >
            Get review links like this
          </Link>
          <Button
            variant="outline"
            size="sm"
            className="h-8"
            onClick={() => void handleDownload()}
            disabled={isDownloading}
            aria-label={isDownloading ? "Preparing download" : "Download video"}
          >
            <Download className="h-4 w-4" />
            <span className="hidden sm:inline">{isDownloading ? "Preparing..." : "Download"}</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-8 lg:hidden"
            onClick={() => setMobileCommentsOpen(true)}
          >
            <MessageSquare className="h-4 w-4" />
            {comments && comments.length > 0 && (
              <span className="ml-1.5 text-xs">{comments.length}</span>
            )}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="hidden h-8 lg:inline-flex"
            onClick={toggleSidebarCollapsed}
            aria-label={sidebarCollapsed ? "Show discussion sidebar" : "Hide discussion sidebar"}
            aria-controls="public-discussion-sidebar"
            aria-expanded={!sidebarCollapsed}
          >
            {sidebarCollapsed ? (
              <PanelRightOpen className="h-4 w-4" aria-hidden="true" />
            ) : (
              <PanelRightClose className="h-4 w-4" aria-hidden="true" />
            )}
          </Button>
        </div>
      </header>

      {/* Main content - horizontal split */}
      <div className="flex flex-1 overflow-hidden">
        {/* Video player area */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-black">
          {downloadError ? (
            <div
              role="alert"
              aria-live="assertive"
              aria-atomic="true"
              className="border-b border-[#dc2626]/40 bg-[#f8d7d7] px-5 py-3 text-sm text-[#7f1d1d]"
            >
              {downloadError}
            </div>
          ) : null}

          {playback.source ? (
            <>
              <PlaybackNotice playback={playback} />
              <VideoPlayer
                ref={playerRef}
                src={playback.source.url}
                sourceRevision={playback.source.revision}
                poster={playback.source.posterUrl}
                comments={commentMarkers}
                initialTime={drawing.start?.time}
                initialPlay={drawing.start?.playing}
                onTimeUpdate={handleTimeUpdate}
                onPlaybackIssue={playback.reportIssue}
                overlay={drawing.overlay}
                allowDownload={false}
                controlsBelow
              />
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center">
              <div className="flex flex-col items-center gap-3 text-white">
                <PlaybackPlaceholder playback={playback} />
              </div>
            </div>
          )}
        </div>

        {/* Comments sidebar — desktop */}
        <aside
          id="public-discussion-sidebar"
          className={cn(
            "hidden w-80 flex-col border-l-2 border-[#1a1a1a] bg-[#f0f0e8] transition-[margin] duration-300 motion-reduce:transition-none lg:flex xl:w-96",
            sidebarCollapsed && "pointer-events-none -mr-80 xl:-mr-96",
          )}
          aria-hidden={sidebarCollapsed}
          inert={sidebarCollapsed}
        >
          <div className="flex flex-shrink-0 items-center justify-between border-b border-[#1a1a1a]/10 px-5 py-4">
            <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight text-[#1a1a1a]">
              Discussion
            </h2>
            {comments && comments.length > 0 && (
              <span className="rounded-full bg-[#1a1a1a]/5 px-2 py-0.5 text-[11px] font-medium text-[#888]">
                {comments.length} {comments.length === 1 ? "comment" : "comments"}
              </span>
            )}
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto p-4">
            <PublicCommentList
              comments={comments}
              onSeek={(note) => drawing.showNote(note, { play: true })}
            />
          </div>

          <div className="flex-shrink-0 border-t-2 border-[#1a1a1a] bg-[#f0f0e8] p-4">
            {commentComposer}
          </div>
        </aside>
      </div>

      {/* Comments overlay — mobile */}
      {mobileCommentsOpen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-[#f0f0e8] lg:hidden">
          <div className="flex flex-shrink-0 items-center justify-between border-b-2 border-[#1a1a1a] px-5 py-4">
            <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight text-[#1a1a1a]">
              Discussion
              {comments && comments.length > 0 && (
                <span className="rounded-full bg-[#1a1a1a]/5 px-2 py-0.5 text-[11px] font-medium text-[#888]">
                  {comments.length}
                </span>
              )}
            </h2>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              onClick={() => setMobileCommentsOpen(false)}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto p-4">
            <PublicCommentList
              comments={comments}
              onSeek={(note) => {
                drawing.showNote(note, { play: true });
                setMobileCommentsOpen(false);
              }}
            />
          </div>

          <div className="pb-safe flex-shrink-0 border-t-2 border-[#1a1a1a] bg-[#f0f0e8] p-4">
            {commentComposer}
          </div>
        </div>
      )}
    </div>
  );
}
