import { useCallback, type ReactNode, type RefCallback } from "react";
import { useConvex } from "convex/react";
import {
  Check,
  Download,
  Eye,
  FolderInput,
  Link as LinkIcon,
  MessageSquare,
  MoreVertical,
  Play,
  Trash2,
} from "lucide-react";
import type { Id } from "@convex/_generated/dataModel";
import { ExpandableTitle } from "@/components/ExpandableTitle";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  VideoWorkflowStatusControl,
  type VideoWorkflowStatus,
} from "@/components/videos/VideoWorkflowStatusControl";
import type { DragPayload } from "@/lib/dnd/payload";
import { useDraggableCard } from "@/lib/dnd/useDraggableCard";
import { prefetchHlsRuntime, prefetchMuxPlaybackManifest } from "@/lib/muxPlayback";
import { useRoutePrewarmIntent } from "@/lib/useRoutePrewarmIntent";
import { cn, formatDuration, formatRelativeTime } from "@/lib/utils";
import type { ProjectVideo } from "./-project.data";
import { prewarmVideo } from "./-video.data";

const PROJECT_THUMBNAIL_WIDTH_PX = 640;
const EAGER_THUMBNAIL_COUNT = 5;

export function getProjectThumbnailUrl(thumbnailUrl?: string) {
  if (!thumbnailUrl?.startsWith("http")) return undefined;

  try {
    const url = new URL(thumbnailUrl);
    if (url.hostname !== "image.mux.com") return thumbnailUrl;
    if (url.searchParams.has("token")) return thumbnailUrl;

    url.searchParams.set("width", String(PROJECT_THUMBNAIL_WIDTH_PX));
    return url.toString();
  } catch {
    return undefined;
  }
}

type VideoIntentTargetProps = {
  className: string;
  teamSlug: string;
  projectId: Id<"projects">;
  videoId: Id<"videos">;
  muxPlaybackId?: string;
  onOpen: () => void;
  /** Shift-click selects instead of opening when provided. */
  onShiftSelect?: () => void;
  children: ReactNode;
  dragPayload: DragPayload;
  dragDisabled?: boolean;
  presenceRef?: RefCallback<HTMLDivElement>;
};

function VideoIntentTarget({
  className,
  teamSlug,
  projectId,
  videoId,
  muxPlaybackId,
  onOpen,
  onShiftSelect,
  children,
  dragPayload,
  dragDisabled,
  presenceRef,
}: VideoIntentTargetProps) {
  const convex = useConvex();
  const prewarmIntentHandlers = useRoutePrewarmIntent(() => {
    prewarmVideo(convex, {
      teamSlug,
      projectId,
      videoId,
    });
    if (muxPlaybackId) {
      prefetchHlsRuntime();
      prefetchMuxPlaybackManifest(muxPlaybackId);
    }
  });
  const { ref: dragRef, isDragging } = useDraggableCard<HTMLDivElement>({
    payload: dragPayload,
    disabled: dragDisabled,
  });
  const targetRef = useCallback(
    (node: HTMLDivElement | null) => {
      dragRef.current = node;
      presenceRef?.(node);
    },
    [dragRef, presenceRef],
  );

  return (
    <div
      ref={targetRef}
      className={cn("relative", className, isDragging && "opacity-50")}
      onClick={(event) => (event.shiftKey && onShiftSelect ? onShiftSelect() : onOpen())}
      onMouseDown={(event) => {
        // Keep shift-click selection from also selecting page text.
        if (event.shiftKey && onShiftSelect) event.preventDefault();
      }}
      {...prewarmIntentHandlers}
    >
      <button
        type="button"
        className="pointer-events-none absolute inset-0 z-20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2d5a2d]"
        aria-label={dragPayload.kind === "video" ? `Open video ${dragPayload.title}` : "Open video"}
        onClick={(event) => {
          event.stopPropagation();
          if (event.shiftKey && onShiftSelect) onShiftSelect();
          else onOpen();
        }}
      />
      {children}
    </div>
  );
}

function SelectionCheckbox({
  checked,
  visible,
  label,
  onToggle,
  className,
}: {
  checked: boolean;
  /** Always shown (selection mode); otherwise revealed on hover/focus. */
  visible: boolean;
  label: string;
  onToggle: (extendRange: boolean) => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      data-no-drag
      className={cn(
        "z-30 inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center border-2 transition-opacity",
        checked
          ? "border-[#2d5a2d] bg-[#2d5a2d] text-[#f0f0e8]"
          : "border-white bg-black/40 text-transparent hover:bg-black/60",
        visible || checked
          ? "opacity-100"
          : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100",
        className,
      )}
      onMouseDown={(event) => {
        if (event.shiftKey) event.preventDefault();
      }}
      onClick={(event) => {
        event.stopPropagation();
        onToggle(event.shiftKey);
      }}
    >
      <Check className="h-4 w-4" strokeWidth={3} aria-hidden="true" />
    </button>
  );
}

export type ProjectVideoItemProps = {
  video: ProjectVideo;
  /** Position in the list: the first thumbnails load eagerly. */
  index: number;
  teamSlug: string;
  projectId: Id<"projects">;
  dragPayload: DragPayload;
  dragDisabled: boolean;
  presenceRef: RefCallback<HTMLDivElement>;
  watchingCount: number | undefined;
  canEdit: boolean;
  canDelete: boolean;
  sharePending: boolean;
  isSelected: boolean;
  selectionActive: boolean;
  onOpen: () => void;
  onToggleSelected: (extendRange: boolean) => void;
  onDownload: () => void;
  onShare: () => void;
  onMove: () => void;
  onDelete: () => void;
  onChangeStatus: (status: VideoWorkflowStatus) => void;
};

function VideoThumbnail({
  video,
  index,
  canEdit,
  isSelected,
  selectionActive,
  onToggleSelected,
  compact = false,
  children,
}: Pick<
  ProjectVideoItemProps,
  "video" | "index" | "canEdit" | "isSelected" | "selectionActive" | "onToggleSelected"
> & { compact?: boolean; children?: ReactNode }) {
  const thumbnailSrc = getProjectThumbnailUrl(video.thumbnailUrl);
  const isVersionStack = video.versionNumber > 1;

  return (
    <div
      className={cn(
        "relative aspect-video overflow-hidden border-2 border-[#1a1a1a] bg-[#e8e8e0] transition-all group-hover:translate-x-[2px] group-hover:translate-y-[2px]",
        compact && "w-44 shrink-0",
        isSelected && "outline-3 outline-offset-2 outline-[color:var(--accent)]",
        isVersionStack
          ? "shadow-[3px_3px_0px_0px_#c8c8c0,6px_6px_0px_0px_var(--shadow-color)] group-hover:shadow-[2px_2px_0px_0px_#c8c8c0,4px_4px_0px_0px_var(--shadow-color)]"
          : "shadow-[4px_4px_0px_0px_var(--shadow-color)] group-hover:shadow-[2px_2px_0px_0px_var(--shadow-color)]",
      )}
    >
      {thumbnailSrc ? (
        <img
          src={thumbnailSrc}
          alt={video.title}
          draggable={false}
          loading={index < EAGER_THUMBNAIL_COUNT ? "eager" : "lazy"}
          decoding="async"
          fetchPriority={index === 0 ? "high" : "auto"}
          className="h-full w-full object-cover"
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center">
          <Play className={cn("text-[#888]", compact ? "h-6 w-6" : "h-10 w-10")} />
        </div>
      )}
      {video.status === "ready" && video.duration && (
        <div
          className={cn(
            "absolute bg-black/70 py-0.5 font-mono text-white",
            compact ? "right-1 bottom-1 px-1 text-[10px]" : "right-2 bottom-2 px-1.5 text-[11px]",
          )}
        >
          {formatDuration(video.duration)}
        </div>
      )}
      {isVersionStack && (
        <Badge
          variant="default"
          className={cn(
            "absolute z-10 py-0 text-[#f0f0e8]",
            compact ? "top-1 left-1 px-1 text-[9px]" : "top-2 left-2 px-1.5 text-[10px]",
          )}
        >
          Version {video.versionNumber}
        </Badge>
      )}
      {video.status !== "ready" && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/60">
          <span
            className={cn(
              "font-bold tracking-wider text-white uppercase",
              compact ? "text-[10px]" : "text-xs",
            )}
          >
            {video.status === "uploading" && "Uploading..."}
            {video.status === "processing" && "Processing..."}
            {video.status === "failed" && "Failed"}
          </span>
        </div>
      )}
      {canEdit && (
        <SelectionCheckbox
          checked={isSelected}
          visible={selectionActive}
          label={`Select ${video.title}`}
          onToggle={onToggleSelected}
          className={cn("absolute", compact ? "bottom-1 left-1" : "bottom-2 left-2")}
        />
      )}
      {children}
    </div>
  );
}

function VideoActionsMenu({
  video,
  canEdit,
  canDelete,
  sharePending,
  onDownload,
  onShare,
  onMove,
  onDelete,
  triggerClassName,
}: Pick<
  ProjectVideoItemProps,
  | "video"
  | "canEdit"
  | "canDelete"
  | "sharePending"
  | "onDownload"
  | "onShare"
  | "onMove"
  | "onDelete"
> & { triggerClassName: string }) {
  const canDownload =
    Boolean(video.s3Key) && video.status !== "failed" && video.status !== "uploading";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className={cn(
            "inline-flex h-8 w-8 cursor-pointer items-center justify-center",
            triggerClassName,
          )}
          aria-label={`Open actions for ${video.title}`}
        >
          <MoreVertical className="h-4 w-4" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      {/* The menu sits inside the card, which opens the video when clicked. */}
      <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
        {canDownload && (
          <DropdownMenuItem onClick={onDownload}>
            <Download className="mr-2 h-4 w-4" />
            Download
          </DropdownMenuItem>
        )}
        <DropdownMenuItem disabled={sharePending} onClick={onShare}>
          <LinkIcon className="mr-2 h-4 w-4" />
          Share
        </DropdownMenuItem>
        {canEdit && (
          <DropdownMenuItem onClick={onMove}>
            <FolderInput className="mr-2 h-4 w-4" />
            Move all versions
          </DropdownMenuItem>
        )}
        {canDelete && (
          <DropdownMenuItem className="text-[#dc2626] focus:text-[#dc2626]" onClick={onDelete}>
            <Trash2 className="mr-2 h-4 w-4" />
            Delete video
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function VideoCounts({
  video,
  watchingCount,
  compact = false,
}: Pick<ProjectVideoItemProps, "video" | "watchingCount"> & { compact?: boolean }) {
  const countClassName = cn("inline-flex items-center gap-1", compact ? "text-xs" : "text-[11px]");
  const iconClassName = compact ? "h-3.5 w-3.5" : "h-3 w-3";

  return (
    <>
      {video.commentCount > 0 && (
        <span className={cn(countClassName, "text-[#888]")}>
          <MessageSquare className={iconClassName} />
          {video.commentCount}
          {video.commentCountIsCapped ? "+" : ""}
        </span>
      )}
      {watchingCount !== undefined && watchingCount > 0 && (
        <span className={cn(countClassName, "text-[#1a1a1a]")}>
          <Eye className={iconClassName} />
          {watchingCount}
        </span>
      )}
    </>
  );
}

function VideoItemTarget({
  className,
  children,
  ...item
}: ProjectVideoItemProps & { className: string; children: ReactNode }) {
  return (
    <VideoIntentTarget
      className={className}
      teamSlug={item.teamSlug}
      projectId={item.projectId}
      videoId={item.video._id}
      muxPlaybackId={item.video.muxPlaybackId}
      presenceRef={item.presenceRef}
      dragDisabled={item.dragDisabled}
      dragPayload={item.dragPayload}
      onOpen={item.onOpen}
      onShiftSelect={item.canEdit ? () => item.onToggleSelected(true) : undefined}
    >
      {children}
    </VideoIntentTarget>
  );
}

/** A video as a tile of the grid view. */
export function ProjectVideoTile(props: ProjectVideoItemProps) {
  const { video, canEdit, watchingCount, onChangeStatus } = props;

  return (
    <VideoItemTarget {...props} className="group flex cursor-pointer flex-col">
      <VideoThumbnail {...props}>
        <div className="absolute top-2 right-2">
          <VideoActionsMenu
            {...props}
            triggerClassName="bg-black/60 text-white hover:bg-black/80"
          />
        </div>
      </VideoThumbnail>
      <div className="mt-2.5">
        <ExpandableTitle
          title={video.title}
          className="text-[15px] leading-tight font-black text-[#1a1a1a]"
        />
        <div className="mt-1.5 flex items-center gap-3">
          <VideoWorkflowStatusControl
            status={video.workflowStatus}
            stopPropagation
            disabled={!canEdit}
            onChange={onChangeStatus}
          />
          <VideoCounts video={video} watchingCount={watchingCount} />
          <span className="ml-auto font-mono text-[11px] text-[#888]">
            {formatRelativeTime(video._creationTime)}
          </span>
        </div>
      </div>
    </VideoItemTarget>
  );
}

/** A video as a row of the list view. */
export function ProjectVideoRow(props: ProjectVideoItemProps) {
  const { video, canEdit, watchingCount, onChangeStatus } = props;

  return (
    <VideoItemTarget
      {...props}
      className="group flex cursor-pointer items-center gap-5 px-6 py-3 transition-colors hover:bg-[#e8e8e0]"
    >
      <VideoThumbnail {...props} compact />

      <div className="min-w-0 flex-1">
        <ExpandableTitle title={video.title} className="font-black text-[#1a1a1a]" />
        <div className="mt-1 flex items-center gap-3">
          <VideoWorkflowStatusControl
            status={video.workflowStatus}
            stopPropagation
            disabled={!canEdit}
            onChange={onChangeStatus}
          />
          <VideoCounts video={video} watchingCount={watchingCount} compact />
          <span className="font-mono text-xs text-[#888]">
            {formatRelativeTime(video._creationTime)}
          </span>
          {video.uploaderName && <span className="text-xs text-[#888]">{video.uploaderName}</span>}
        </div>
      </div>

      <div>
        <VideoActionsMenu {...props} triggerClassName="text-[#888] hover:text-[#1a1a1a]" />
      </div>
    </VideoItemTarget>
  );
}
