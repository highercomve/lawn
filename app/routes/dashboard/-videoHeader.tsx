import { useState } from "react";
import { useConvex, useMutation } from "convex/react";
import { useNavigate } from "@tanstack/react-router";
import {
  Check,
  Edit2,
  Link as LinkIcon,
  MessageSquare,
  MoreVertical,
  PanelRightClose,
  PanelRightOpen,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { DashboardHeader } from "@/components/DashboardHeader";
import { ExpandableTitle } from "@/components/ExpandableTitle";
import { VideoWatchers } from "@/components/presence/VideoWatchers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { CutScriptLink } from "@/components/scripts/CutScriptLink";
import { UploadButton } from "@/components/upload/UploadButton";
import {
  VideoWorkflowStatusControl,
  type VideoWorkflowStatus,
} from "@/components/videos/VideoWorkflowStatusControl";
import { useDashboardUploadContext } from "@/lib/dashboardUploadContext";
import { getErrorMessage } from "@/lib/errorMessage";
import { projectPath, teamHomePath, videoPath } from "@/lib/routes";
import { useRoutePrewarmIntent } from "@/lib/useRoutePrewarmIntent";
import type { VideoWatcher } from "@/lib/useVideoPresence";
import { cn, formatDuration } from "@/lib/utils";
import { prewarmProject } from "./-project.data";
import { prewarmTeam } from "./-team.data";
import type { useVersionDeletion } from "./-useVersionDeletion";
import type { VideoDetails } from "./-video.data";
import { VersionSelector, type VideoVersion } from "./-videoVersionSelector";

function VideoTitle({
  video,
  canEdit,
  onError,
}: {
  video: VideoDetails;
  canEdit: boolean;
  onError: (message: string) => void;
}) {
  const updateVideo = useMutation(api.videos.update);
  const [editedTitle, setEditedTitle] = useState<string | null>(null);

  const saveTitle = async () => {
    const title = editedTitle?.trim();
    if (!title) return;
    try {
      await updateVideo({ videoId: video._id, title });
      setEditedTitle(null);
    } catch (error) {
      onError(getErrorMessage(error, "Couldn't rename the video. Try again."));
    }
  };

  if (editedTitle !== null) {
    return (
      <div className="flex items-center gap-2">
        <Input
          value={editedTitle}
          onChange={(e) => setEditedTitle(e.target.value)}
          className="h-8 w-40 font-mono text-base font-black tracking-tighter uppercase sm:w-64"
          autoFocus
          onKeyDown={(e) => {
            if (e.key === "Enter") void saveTitle();
            if (e.key === "Escape") setEditedTitle(null);
          }}
        />
        <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => void saveTitle()}>
          <Check className="h-4 w-4" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="h-8 w-8"
          onClick={() => setEditedTitle(null)}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 items-center gap-2">
      <ExpandableTitle title={video.title} className="max-w-[150px] sm:max-w-[300px]" />
      {canEdit && (
        <Button
          size="icon"
          variant="ghost"
          className="h-6 w-6"
          onClick={() => setEditedTitle(video.title)}
        >
          <Edit2 className="h-3 w-3" />
        </Button>
      )}
      {video.status !== "ready" && (
        <Badge variant={video.status === "failed" ? "destructive" : "secondary"}>
          {video.status === "uploading" && "Uploading"}
          {video.status === "processing" && "Processing"}
          {video.status === "failed" && "Failed"}
        </Badge>
      )}
    </div>
  );
}

export function VideoHeader({
  teamSlug,
  projectId,
  projectName,
  video,
  versions,
  watchers,
  commentCount,
  canEdit,
  canDelete,
  deletion,
  sidebarCollapsed,
  onToggleSidebar,
  onShare,
  onOpenComments,
  onCompare,
  onError,
}: {
  teamSlug: string;
  projectId: Id<"projects">;
  projectName: string;
  video: VideoDetails;
  versions: VideoVersion[] | undefined;
  watchers: VideoWatcher[];
  commentCount: number;
  canEdit: boolean;
  canDelete: boolean;
  deletion: ReturnType<typeof useVersionDeletion>;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onShare: () => void;
  onOpenComments: () => void;
  onCompare?: () => void;
  onError: (message: string) => void;
}) {
  const convex = useConvex();
  const navigate = useNavigate({});
  const updateWorkflowStatus = useMutation(api.videos.updateWorkflowStatus);
  const { requestVersionUpload } = useDashboardUploadContext();
  const { deleteVersion, deletingVideoId } = deletion;
  const showVersionSelector = (versions?.length ?? 0) > 1;
  const prewarmTeamIntentHandlers = useRoutePrewarmIntent(() => prewarmTeam(convex, { teamSlug }));
  const prewarmProjectIntentHandlers = useRoutePrewarmIntent(() =>
    prewarmProject(convex, { teamSlug, projectId }),
  );

  const handleVersionSelected = (selectedVideoId: Id<"videos">) => {
    if (selectedVideoId === video._id) return;
    navigate({ to: videoPath(teamSlug, projectId, selectedVideoId) });
  };

  const handleNewVersionSelected = ([file]: File[]) => {
    if (!file) return;
    requestVersionUpload(video._id, video.versionStackId ?? video._id, projectId, file);
  };

  const handleWorkflowStatus = async (workflowStatus: VideoWorkflowStatus) => {
    try {
      await updateWorkflowStatus({ videoId: video._id, workflowStatus });
    } catch (error) {
      onError(getErrorMessage(error, "Couldn't change the status. Try again."));
    }
  };

  // The same controls appear twice: spelled out on large screens, compact below.
  const renderVersionSelector = (compact: boolean) =>
    showVersionSelector && (
      <VersionSelector
        versions={versions}
        currentVideoId={video._id}
        currentVersionNumber={video.versionNumber}
        teamSlug={teamSlug}
        onSelect={handleVersionSelected}
        canDelete={canDelete}
        deletingVideoId={deletingVideoId}
        onDelete={(version, beforeDelete) => void deleteVersion(version, true, beforeDelete)}
        compact={compact}
        onCompare={onCompare}
      />
    );

  const workflowStatusControl = (
    <VideoWorkflowStatusControl
      status={video.workflowStatus}
      size="lg"
      disabled={!canEdit}
      onChange={(workflowStatus) => void handleWorkflowStatus(workflowStatus)}
    />
  );

  const renderActionsMenu = (compact: boolean) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          className={cn(compact && "h-8 w-8")}
          aria-label="More video actions"
        >
          <MoreVertical className="h-4 w-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onShare}>
          <LinkIcon className="mr-2 h-4 w-4" />
          Share
        </DropdownMenuItem>
        <DropdownMenuItem className={cn(!compact && "xl:hidden")} onSelect={onOpenComments}>
          <MessageSquare className="mr-2 h-4 w-4" />
          Comments{commentCount > 0 ? ` (${commentCount})` : ""}
        </DropdownMenuItem>
        {canDelete && !showVersionSelector && (
          <DropdownMenuItem
            className="text-[#dc2626] focus:text-[#dc2626]"
            disabled={deletingVideoId !== null}
            onSelect={() => void deleteVersion(video, false)}
          >
            <Trash2 className="mr-2 h-4 w-4" />
            {`Delete ${video.isLatestVersion ? "latest" : "current"} version (v${video.versionNumber})`}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <DashboardHeader
      paths={[
        {
          label: teamSlug,
          href: teamHomePath(teamSlug),
          prewarmIntentHandlers: prewarmTeamIntentHandlers,
        },
        {
          label: projectName,
          href: projectPath(teamSlug, projectId),
          prewarmIntentHandlers: prewarmProjectIntentHandlers,
        },
        { label: <VideoTitle key={video._id} video={video} canEdit={canEdit} onError={onError} /> },
      ]}
    >
      {/* Desktop: inline actions */}
      <div className="hidden items-center gap-3 text-xs text-[#888] 2xl:flex">
        <span className="max-w-[100px] truncate">{video.uploaderName}</span>
        {video.duration && (
          <>
            <span className="text-[#ccc]">·</span>
            <span className="font-mono">{formatDuration(video.duration)}</span>
          </>
        )}
        <VideoWatchers watchers={watchers} />
      </div>
      <div className="ml-1 hidden flex-shrink-0 items-center gap-3 border-l-2 border-[#1a1a1a]/20 pl-3 lg:flex">
        <CutScriptLink teamSlug={teamSlug} projectId={projectId} videoId={video._id} />
        {renderVersionSelector(false)}
        {canEdit && (
          <UploadButton
            multiple={false}
            variant="outline"
            className="px-3 2xl:px-5"
            onFilesSelected={handleNewVersionSelected}
          >
            <Upload className="h-4 w-4" />
            <span className="sr-only 2xl:not-sr-only">New version</span>
          </UploadButton>
        )}
        {workflowStatusControl}
        {renderActionsMenu(false)}
        <Button
          variant="outline"
          size="icon"
          onClick={onToggleSidebar}
          aria-label={sidebarCollapsed ? "Show discussion sidebar" : "Hide discussion sidebar"}
          aria-controls="dashboard-discussion-sidebar"
          aria-expanded={!sidebarCollapsed}
        >
          {sidebarCollapsed ? (
            <PanelRightOpen className="h-4 w-4" aria-hidden="true" />
          ) : (
            <PanelRightClose className="h-4 w-4" aria-hidden="true" />
          )}
        </Button>
      </div>

      {/* Compact: workflow status + consolidated menu until large screens */}
      <div className="flex items-center gap-2 lg:hidden">
        <CutScriptLink teamSlug={teamSlug} projectId={projectId} videoId={video._id} />
        {renderVersionSelector(true)}
        {workflowStatusControl}
        {canEdit && (
          <UploadButton
            multiple={false}
            variant="outline"
            size="icon"
            className="h-8 w-8"
            onFilesSelected={handleNewVersionSelected}
          >
            <Upload className="h-4 w-4" />
            <span className="sr-only">Upload new version</span>
          </UploadButton>
        )}
        {renderActionsMenu(true)}
      </div>
    </DashboardHeader>
  );
}
