import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "@tanstack/react-router";
import { X } from "lucide-react";
import type { Id } from "@convex/_generated/dataModel";
import { ShareDialog } from "@/components/ShareDialog";
import { useErrorToast } from "@/components/useErrorToast";
import { VideoEditorLayout } from "@/components/video-player/VideoEditorLayout";
import type { VideoPlayerHandle } from "@/components/video-player/VideoPlayer";
import { usePlaybackClock } from "@/lib/playbackClock";
import { useSidebarCollapsed } from "@/lib/useSidebarCollapsed";
import { useVideoPresence } from "@/lib/useVideoPresence";
import { cn } from "@/lib/utils";
import { useVersionDeletion } from "./-useVersionDeletion";
import { useVideoData } from "./-video.data";
import { DiscussionOverlay, DiscussionSidebar } from "./-videoDiscussion";
import { CompareVersions } from "@/components/compare/CompareVersions";
import { TimedCommentInput } from "@/components/comments/TimedCommentInput";
import { useCommentDraft } from "@/components/comments/useCommentDraft";
import { CutApproval } from "@/components/videos/CutApproval";
import { useFrameDrawing } from "@/components/drawing/useFrameDrawing";
import { VideoHeader } from "./-videoHeader";
import { VideoStage } from "./-videoStage";

const HIGHLIGHT_MS = 3_000;

/** The comment whose marker was clicked, for a few seconds. */
function useHighlightedComment() {
  // An object, so clicking the same marker again starts the time over.
  const [highlight, setHighlight] = useState<{ commentId: Id<"comments"> } | null>(null);

  useEffect(() => {
    if (!highlight) return;
    const timeout = window.setTimeout(() => setHighlight(null), HIGHLIGHT_MS);
    return () => window.clearTimeout(timeout);
  }, [highlight]);

  return [highlight?.commentId, setHighlight] as const;
}

export default function VideoPage() {
  const params = useParams({ strict: false });
  const navigate = useNavigate({});
  const pathname = useLocation().pathname;

  const {
    context,
    resolvedTeamSlug,
    resolvedProjectId,
    resolvedVideoId,
    video,
    versions,
    comments,
    commentsThreaded,
  } = useVideoData({
    teamSlug: typeof params.teamSlug === "string" ? params.teamSlug : "",
    projectId: params.projectId as Id<"projects">,
    videoId: params.videoId as Id<"videos">,
  });
  const { watchers } = useVideoPresence({ videoId: resolvedVideoId });
  const deletion = useVersionDeletion({
    teamSlug: resolvedTeamSlug,
    projectId: resolvedProjectId,
    currentVideoId: resolvedVideoId,
    versions,
  });
  const { deleteNotice, dismissDeleteNotice } = deletion;

  // One comment, in the sidebar, the phone's discussion and under the video.
  const draft = useCommentDraft(resolvedVideoId);
  // Back at a video with an unsent note: go on with it at its own time.
  const draftTime = draft.text.trim() ? draft.time : undefined;
  const clock = usePlaybackClock(resolvedVideoId, draftTime);
  const { showError, errorToast } = useErrorToast();
  const playerRef = useRef<VideoPlayerHandle | null>(null);
  const [highlightedCommentId, setHighlight] = useHighlightedComment();
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [mobileCommentsOpen, setMobileCommentsOpen] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [theaterMode, setTheaterMode] = useState(false);
  const [sidebarCollapsed, toggleSidebarCollapsed] = useSidebarCollapsed();
  const markers = useMemo(() => comments ?? [], [comments]);

  const shouldCanonicalize =
    !!context && !context.isCanonical && pathname !== context.canonicalPath;

  useEffect(() => {
    if (shouldCanonicalize && context) {
      navigate({ to: context.canonicalPath, replace: true });
    }
  }, [shouldCanonicalize, context, navigate]);

  // Writing a note pauses the video, so the note keeps the frame the person
  // was looking at when they started, not where playback reached by the time
  // they finish typing.
  const pausePlayer = useCallback(() => playerRef.current?.pause(), []);

  const drawing = useFrameDrawing(playerRef, clock, resolvedVideoId);
  const handleTimestampClick = (comment: { timestampSeconds: number; drawingId?: string }) => {
    drawing.showNote(comment);
    setHighlight(null);
  };

  if (context === undefined || video === undefined || shouldCanonicalize) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-[#888]">Loading...</div>
      </div>
    );
  }

  if (context === null || video === null || !resolvedProjectId || !resolvedVideoId) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-[#888]">Video not found</div>
      </div>
    );
  }

  const canEdit = video.role !== "viewer";
  const canDelete = video.role === "owner" || video.role === "admin";
  const commentCount = comments?.length ?? 0;
  const canCompare = (versions?.filter(({ status }) => status === "ready").length ?? 0) > 1;
  const discussion = {
    videoId: resolvedVideoId,
    videoTitle: video.title,
    commentCount,
    commentsThreaded,
    highlightedCommentId,
    canEdit,
    clock,
    onTimestampClick: handleTimestampClick,
    onStartComment: pausePlayer,
    drawing: drawing.composer,
    draft,
    approval: (
      <CutApproval
        videoId={resolvedVideoId}
        versionNumber={video.versionNumber}
        canEdit={canEdit}
      />
    ),
  };

  return (
    <VideoEditorLayout theaterMode={theaterMode}>
      <VideoHeader
        teamSlug={resolvedTeamSlug}
        projectId={resolvedProjectId}
        projectName={context.project?.name ?? "project"}
        video={video}
        versions={versions}
        watchers={watchers}
        commentCount={commentCount}
        canEdit={canEdit}
        canDelete={canDelete}
        deletion={deletion}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={toggleSidebarCollapsed}
        onShare={() => setShareDialogOpen(true)}
        onOpenComments={() => setMobileCommentsOpen(true)}
        onCompare={
          canCompare
            ? () => {
                pausePlayer();
                setComparing(true);
              }
            : undefined
        }
        onError={showError}
      />

      {/* Main content - horizontal split */}
      <div className="flex flex-1 overflow-hidden">
        <VideoStage
          // Playback state belongs to one video, and starts over when processing fails.
          key={`${resolvedVideoId}:${video.status === "failed"}`}
          video={video}
          comments={markers}
          clock={clock}
          playerRef={playerRef}
          canEdit={canEdit}
          hasOtherVersions={(versions?.length ?? 0) > 1}
          theaterMode={theaterMode}
          onToggleTheater={() => setTheaterMode((current) => !current)}
          onError={showError}
          drawing={drawing}
          startTime={drawing.start?.time ?? drawing.frameTime ?? draftTime}
          onMarkerClick={(comment) => {
            const marked = comments?.find(({ _id }) => _id === comment._id);
            if (!marked) return;
            setHighlight({ commentId: marked._id });
            if (marked.drawingId) drawing.showNote(marked);
          }}
        />
        <DiscussionSidebar {...discussion} collapsed={sidebarCollapsed} />
      </div>

      {drawing.composer.active && !mobileCommentsOpen && (
        <div className="shrink-0 border-t-2 border-(--border)! lg:hidden">
          <TimedCommentInput
            videoId={resolvedVideoId}
            clock={clock}
            onStart={pausePlayer}
            drawing={drawing.composer}
            draft={draft}
          />
        </div>
      )}
      {mobileCommentsOpen && (
        <DiscussionOverlay {...discussion} onClose={() => setMobileCommentsOpen(false)} />
      )}

      {comparing && versions ? (
        <CompareVersions
          versions={versions}
          currentId={resolvedVideoId}
          onClose={() => setComparing(false)}
        />
      ) : null}
      <ShareDialog
        videoId={resolvedVideoId}
        open={shareDialogOpen}
        onOpenChange={setShareDialogOpen}
      />
      {errorToast}
      {deleteNotice ? (
        <div
          className={cn(
            "fixed top-4 right-4 z-50 flex items-center gap-3 border-2 px-3 py-2 text-sm font-bold shadow-[4px_4px_0px_0px_var(--shadow-color)]",
            deleteNotice.tone === "error"
              ? "border-[#dc2626] bg-[#fef2f2] text-[#dc2626]"
              : "border-[#1a1a1a] bg-[#f0f0e8] text-[#1a1a1a]",
          )}
          role={deleteNotice.tone === "error" ? "alert" : "status"}
          aria-live={deleteNotice.tone === "error" ? "assertive" : "polite"}
          aria-atomic="true"
        >
          <span>{deleteNotice.message}</span>
          <button
            type="button"
            onClick={dismissDeleteNotice}
            className="inline-flex h-7 w-7 flex-shrink-0 items-center justify-center"
            aria-label="Dismiss deletion notice"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </VideoEditorLayout>
  );
}
