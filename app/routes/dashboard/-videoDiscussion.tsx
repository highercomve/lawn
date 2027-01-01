import type { ReactNode } from "react";
import type { FunctionReturnType } from "convex/server";
import { Download, X } from "lucide-react";
import type { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { CommentList } from "@/components/comments/CommentList";
import { TimedCommentInput } from "@/components/comments/TimedCommentInput";
import type { CommentDraft } from "@/components/comments/useCommentDraft";
import type { FrameDrawing } from "@/components/drawing/useFrameDrawing";
import { Button } from "@/components/ui/button";
import { buildCommentsCsv, buildCommentsCsvFilename } from "@/lib/commentCsv";
import { triggerTextDownload } from "@/lib/download";
import type { PlaybackClock } from "@/lib/playbackClock";
import { cn } from "@/lib/utils";

type DiscussionProps = {
  videoId: Id<"videos">;
  videoTitle: string;
  commentCount: number;
  commentsThreaded: FunctionReturnType<typeof api.comments.getThreaded> | undefined;
  highlightedCommentId: Id<"comments"> | undefined;
  canEdit: boolean;
  clock: PlaybackClock;
  onTimestampClick: (comment: { timestampSeconds: number; drawingId?: string }) => void;
  onStartComment: () => void;
  drawing: FrameDrawing["composer"];
  draft: CommentDraft;
  approval: ReactNode;
};

function ExportCommentsButton({
  className,
  videoTitle,
  commentsThreaded,
}: Pick<DiscussionProps, "videoTitle" | "commentsThreaded"> & { className: string }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn("px-2 text-[10px]", className)}
      onClick={() => {
        if (!commentsThreaded?.length) return;
        triggerTextDownload(
          buildCommentsCsv(commentsThreaded),
          buildCommentsCsvFilename(videoTitle),
        );
      }}
      disabled={!commentsThreaded?.length}
    >
      <Download className="h-3.5 w-3.5" />
      Export CSV
    </Button>
  );
}

export function DiscussionSidebar({
  videoId,
  videoTitle,
  commentCount,
  commentsThreaded,
  highlightedCommentId,
  canEdit,
  clock,
  onTimestampClick,
  onStartComment,
  drawing,
  draft,
  approval,
  collapsed,
}: DiscussionProps & { collapsed: boolean }) {
  return (
    <aside
      id="dashboard-discussion-sidebar"
      className={cn(
        "hidden w-80 flex-col border-l-2 border-[#1a1a1a] bg-[#f0f0e8] transition-[margin] duration-300 motion-reduce:transition-none lg:flex xl:w-96",
        collapsed && "pointer-events-none -mr-80 xl:-mr-96",
      )}
      aria-hidden={collapsed}
      inert={collapsed}
    >
      <div className="flex flex-shrink-0 items-center justify-between border-b border-[#1a1a1a]/10 px-5 py-4 dark:border-white/10">
        <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight text-[#1a1a1a] dark:text-[#f0f0e8]">
          Discussion
        </h2>
        <div className="flex items-center gap-2">
          {commentCount > 0 && (
            <span className="rounded-full bg-[#1a1a1a]/5 px-2 py-0.5 text-[11px] font-medium text-[#888] dark:bg-white/5">
              {commentCount} {commentCount === 1 ? "comment" : "comments"}
            </span>
          )}
          <ExportCommentsButton
            className="h-7"
            videoTitle={videoTitle}
            commentsThreaded={commentsThreaded}
          />
        </div>
      </div>
      {approval}
      <div className="flex-1 overflow-hidden">
        <CommentList
          videoId={videoId}
          comments={commentsThreaded}
          onTimestampClick={onTimestampClick}
          highlightedCommentId={highlightedCommentId}
          canResolve={canEdit}
        />
      </div>
      <div className="flex-shrink-0 border-t-2 border-[#1a1a1a] bg-[#f0f0e8]">
        <TimedCommentInput
          videoId={videoId}
          clock={clock}
          onStart={onStartComment}
          drawing={drawing}
          draft={draft}
        />
      </div>
    </aside>
  );
}

/** Covers the page on small screens, where there is no sidebar. */
export function DiscussionOverlay({
  videoId,
  videoTitle,
  commentCount,
  commentsThreaded,
  highlightedCommentId,
  canEdit,
  clock,
  onTimestampClick,
  onStartComment,
  drawing,
  draft,
  approval,
  onClose,
}: DiscussionProps & { onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#f0f0e8] lg:hidden">
      <div className="flex flex-shrink-0 items-center justify-between border-b-2 border-[#1a1a1a] px-5 py-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight text-[#1a1a1a]">
          Discussion
          {commentCount > 0 && (
            <span className="rounded-full bg-[#1a1a1a]/5 px-2 py-0.5 text-[11px] font-medium text-[#888]">
              {commentCount}
            </span>
          )}
        </h2>
        <div className="flex items-center gap-1">
          <ExportCommentsButton
            className="h-8"
            videoTitle={videoTitle}
            commentsThreaded={commentsThreaded}
          />
          <Button variant="ghost" size="icon" className="h-8 w-8" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>
      {approval}
      <div className="flex-1 overflow-hidden">
        <CommentList
          videoId={videoId}
          comments={commentsThreaded}
          onTimestampClick={(comment) => {
            onTimestampClick(comment);
            onClose();
          }}
          highlightedCommentId={highlightedCommentId}
          canResolve={canEdit}
        />
      </div>
      <div className="flex-shrink-0 border-t-2 border-[#1a1a1a] bg-[#f0f0e8]">
        <TimedCommentInput
          videoId={videoId}
          clock={clock}
          onStart={onStartComment}
          draft={draft}
          // The video is behind this: go to it, and go on with the comment there.
          drawing={{
            ...drawing,
            start: () => {
              drawing.start();
              onClose();
            },
          }}
        />
      </div>
    </div>
  );
}
