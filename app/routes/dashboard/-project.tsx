import { useCallback, useEffect, useMemo, useState } from "react";
import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { FolderOpen, FolderPlus, Grid3X3, LayoutList } from "lucide-react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { DashboardHeader } from "@/components/DashboardHeader";
import { DashboardSortControl } from "@/components/DashboardSortControl";
import { SegmentedControl } from "@/components/SegmentedControl";
import { ShareDialog } from "@/components/ShareDialog";
import { MoveProjectDialog } from "@/components/projects/MoveProjectDialog";
import { ProjectCard } from "@/components/projects/ProjectCard";
import { ProjectScripts } from "@/components/scripts/ProjectScripts";
import { Button } from "@/components/ui/button";
import { useErrorToast } from "@/components/useErrorToast";
import { DropZone } from "@/components/upload/DropZone";
import { UploadButton } from "@/components/upload/UploadButton";
import { MoveVideoDialog, type MoveVideoTarget } from "@/components/videos/MoveVideoDialog";
import { VideoSelectionBar } from "@/components/videos/VideoSelectionBar";
import type { VideoWorkflowStatus } from "@/components/videos/VideoWorkflowStatusControl";
import { useRegisterPaletteCommands, type PaletteCommand } from "@/lib/commandPalette";
import { sortDashboardItems } from "@/lib/dashboardSort";
import { useDashboardUploadContext } from "@/lib/dashboardUploadContext";
import type { DragPayload } from "@/lib/dnd/payload";
import { getErrorMessage } from "@/lib/errorMessage";
import { useMoveActions } from "@/lib/dnd/useMoveActions";
import { triggerDownload } from "@/lib/download";
import { projectAssetsPath, projectPath, teamHomePath, videoPath } from "@/lib/routes";
import { useBulkVideoActions } from "@/lib/useBulkVideoActions";
import { useDashboardSort } from "@/lib/useDashboardSort";
import { useRoutePrewarmIntent } from "@/lib/useRoutePrewarmIntent";
import { cn } from "@/lib/utils";
import { useVideoSelection } from "@/lib/videoSelection";
import { CreateFolderDialog } from "./-createFolderDialog";
import { useProjectData, type ProjectVideo } from "./-project.data";
import { useProjectPresenceViewport } from "./-projectPresence";
import { ShareToast, useProjectSharing } from "./-projectSharing";
import { ProjectVideoRow, ProjectVideoTile } from "./-projectVideoItem";
import { prewarmTeam } from "./-team.data";

const viewModeOptions = [
  { value: "grid", label: "Grid view", Icon: Grid3X3 },
  { value: "list", label: "List view", Icon: LayoutList },
] as const;
type ViewMode = (typeof viewModeOptions)[number]["value"];

export default function ProjectPage({
  teamSlug,
  projectId,
}: {
  teamSlug: string;
  projectId: Id<"projects">;
}) {
  const navigate = useNavigate({});
  const pathname = useLocation().pathname;
  const convex = useConvex();
  const [sort, setSort] = useDashboardSort();
  const [viewMode, setViewMode] = useState<ViewMode>("grid");

  const {
    context,
    resolvedProjectId,
    resolvedTeamSlug,
    project,
    videos,
    videosStatus,
    videosSortPending,
    loadMoreVideos,
    childFolders,
    breadcrumb,
  } = useProjectData({ teamSlug, projectId, sort });
  const presenceCandidateVideoIds = useMemo(() => videos.map((video) => video._id), [videos]);
  const presenceLayoutKey = useMemo(
    () => `${viewMode}:${sort}:${presenceCandidateVideoIds.join(",")}`,
    [presenceCandidateVideoIds, sort, viewMode],
  );
  const { presenceRootRef, getVideoPresenceRef, presenceVideoIds } = useProjectPresenceViewport(
    resolvedProjectId,
    presenceCandidateVideoIds,
    presenceLayoutKey,
  );
  const presenceVideoIdSet = useMemo(() => new Set(presenceVideoIds), [presenceVideoIds]);
  const projectPresenceCounts = useQuery(
    api.videoPresence.listProjectOnlineCounts,
    resolvedProjectId && presenceVideoIds.length > 0
      ? { projectId: resolvedProjectId, videoIds: presenceVideoIds }
      : "skip",
  );
  const { requestUpload } = useDashboardUploadContext();
  const deleteVideo = useMutation(api.videos.removeStack);
  const updateVideoWorkflowStatus = useMutation(api.videos.updateWorkflowStatus);
  const getDownloadUrl = useAction(api.videoActions.getDownloadUrl);
  const deleteFolder = useMutation(api.projects.remove);

  const teamId = context?.team?._id;
  const { moveFromDrop } = useMoveActions();

  const [createFolderOpen, setCreateFolderOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState<{
    _id: Id<"projects">;
    name: string;
  } | null>(null);
  const [moveVideoTargets, setMoveVideoTargets] = useState<MoveVideoTarget[]>([]);
  const selection = useVideoSelection(presenceCandidateVideoIds, resolvedProjectId);
  const { shareVideo, sharePending, shareToast, dismissShareToast, shareDialog } =
    useProjectSharing({
      teamSlug: resolvedTeamSlug,
      projectId,
      canManageSharing: project != null && project.role !== "viewer",
    });
  const { deleteVideos, setWorkflowStatus } = useBulkVideoActions();
  const { showError, errorToast } = useErrorToast();
  const sortedChildFolders = useMemo(
    () => sortDashboardItems(childFolders ?? [], sort),
    [childFolders, sort],
  );

  const handleDropMove = (payload: DragPayload, destProjectId?: Id<"projects">) => {
    void moveFromDrop(payload, destProjectId).then((result) => {
      showError(result.error ?? null);
    });
  };

  const shouldCanonicalize =
    !!context && !context.isCanonical && pathname !== context.canonicalPath;
  const prewarmTeamIntentHandlers = useRoutePrewarmIntent(() =>
    prewarmTeam(convex, { teamSlug: resolvedTeamSlug }),
  );

  useEffect(() => {
    if (shouldCanonicalize && context) {
      navigate({ to: context.canonicalPath, replace: true });
    }
  }, [shouldCanonicalize, context, navigate]);

  const isLoadingData =
    context === undefined ||
    project === undefined ||
    childFolders === undefined ||
    breadcrumb === undefined ||
    shouldCanonicalize;

  const handleFilesSelected = useCallback(
    (files: File[]) => {
      if (!resolvedProjectId) return;
      requestUpload(files, resolvedProjectId);
    },
    [requestUpload, resolvedProjectId],
  );

  const handleDeleteVideo = async (videoId: Id<"videos">) => {
    if (
      !confirm(
        "Delete this video and all its versions? Its comments and share links will be deleted. This can't be undone.",
      )
    )
      return;
    try {
      await deleteVideo({ videoId });
    } catch (error) {
      showError(getErrorMessage(error, "Couldn't delete the video. Try again."));
    }
  };

  const handleDeleteFolder = async (childId: Id<"projects">) => {
    if (
      !confirm(
        "Delete this folder and everything inside it (sub-folders and videos)? This can't be undone.",
      )
    )
      return;
    try {
      await deleteFolder({ projectId: childId });
    } catch (error) {
      showError(getErrorMessage(error, "Couldn't delete the folder. Try again."));
    }
  };

  const handleDownloadVideo = async (video: ProjectVideo) => {
    try {
      const result = await getDownloadUrl({ videoId: video._id });
      if (result?.url) {
        triggerDownload(result.url, result.filename ?? `${video.title}.mp4`);
      }
    } catch (error) {
      showError(getErrorMessage(error, "Couldn't download the video. Try again."));
    }
  };

  const handleUpdateWorkflowStatus = async (
    videoId: Id<"videos">,
    workflowStatus: VideoWorkflowStatus,
  ) => {
    try {
      await updateVideoWorkflowStatus({ videoId, workflowStatus });
    } catch (error) {
      showError(getErrorMessage(error, "Couldn't change the status. Try again."));
    }
  };

  const selectedVideos = videos.filter((video) => selection.selectedIds.has(video._id));
  const selectedVideoIds = selectedVideos.map((video) => video._id);

  const moveVideos = (videosToMove: ProjectVideo[]) =>
    setMoveVideoTargets(
      videosToMove.map(({ _id, title, projectId, versionNumber }) => ({
        _id,
        title,
        projectId,
        versionNumber,
      })),
    );

  const handleBulkStatus = async (workflowStatus: VideoWorkflowStatus) => {
    if (selectedVideoIds.length === 0) return;
    const result = await setWorkflowStatus(selectedVideoIds, workflowStatus);
    if (!result.ok) showError(result.error);
  };

  const handleBulkDelete = async () => {
    const count = selectedVideoIds.length;
    if (count === 0) return;
    if (
      !confirm(
        `Delete ${count} ${count === 1 ? "video" : "videos"} and all their versions? Their comments and share links will be deleted. This can't be undone.`,
      )
    )
      return;
    const result = await deleteVideos(selectedVideoIds);
    if (result.ok) selection.clear();
    else showError(result.error);
  };

  const paletteCanCreateFolder = Boolean(project) && project?.role !== "viewer";
  const paletteCommands = useMemo<PaletteCommand[]>(
    () =>
      paletteCanCreateFolder
        ? [
            {
              id: "new-folder",
              label: "New folder",
              keywords: ["project", "create"],
              icon: FolderPlus,
              run: () => setCreateFolderOpen(true),
            },
          ]
        : [],
    [paletteCanCreateFolder],
  );
  useRegisterPaletteCommands(paletteCommands);

  // Not found state
  if (context === null || project === null) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-[#888]">Project not found</div>
      </div>
    );
  }

  const canUpload = project?.role !== "viewer";
  const canDeleteVideo = project?.role === "owner" || project?.role === "admin";
  // Every bulk action needs at least member access; viewers get no selection UI.
  const selectionActive = canUpload && selection.selectedIds.size > 0;
  const activeProjectId = project?._id ?? resolvedProjectId ?? projectId;
  const hasChildFolders = (childFolders?.length ?? 0) > 0;
  const hasVideos = videos.length > 0;
  const showEmptyDropzone = !isLoadingData && !videosSortPending && !hasVideos && !hasChildFolders;
  const breadcrumbSegments =
    breadcrumb ??
    (project ? [{ _id: activeProjectId, name: project.name }] : [{ _id: projectId, name: " " }]);

  // Videos only load once the team is known.
  const videoItems = !teamId
    ? []
    : videos.map((video, index) => ({
        key: video._id,
        video,
        index,
        teamSlug: resolvedTeamSlug,
        projectId: activeProjectId,
        presenceRef: getVideoPresenceRef(video._id),
        watchingCount: presenceVideoIdSet.has(video._id)
          ? projectPresenceCounts?.counts?.[video._id]
          : undefined,
        dragDisabled: !canUpload,
        dragPayload: {
          kind: "video" as const,
          videoId: video._id,
          sourceProjectId: video.projectId,
          teamId,
          title: video.title,
        },
        canEdit: canUpload,
        canDelete: canDeleteVideo,
        sharePending,
        isSelected: selection.selectedIds.has(video._id),
        selectionActive,
        onOpen: () => navigate({ to: videoPath(resolvedTeamSlug, activeProjectId, video._id) }),
        onToggleSelected: (extendRange: boolean) => selection.toggle(video._id, extendRange),
        onDownload: () => void handleDownloadVideo(video),
        onShare: () => void shareVideo(video),
        onMove: () => moveVideos([video]),
        onDelete: () => void handleDeleteVideo(video._id),
        onChangeStatus: (status: VideoWorkflowStatus) =>
          void handleUpdateWorkflowStatus(video._id, status),
      }));

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <DashboardHeader
        paths={[
          {
            label: resolvedTeamSlug,
            href: teamHomePath(resolvedTeamSlug),
            prewarmIntentHandlers: prewarmTeamIntentHandlers,
            // Drop a folder here to move it to the top level (videos can't go
            // to top level — canDrop rejects them).
            drop: teamId
              ? {
                  teamId,
                  targetProjectId: undefined,
                  disabled: !canUpload,
                  onDropMove: (payload) => handleDropMove(payload, undefined),
                }
              : undefined,
          },
          ...breadcrumbSegments.map((segment, index) =>
            index === breadcrumbSegments.length - 1
              ? { label: segment.name }
              : {
                  label: segment.name,
                  href: projectPath(resolvedTeamSlug, segment._id),
                  // Drop an item onto an ancestor crumb to move it "up" into
                  // that folder.
                  drop: teamId
                    ? {
                        teamId,
                        targetProjectId: segment._id,
                        disabled: !canUpload,
                        onDropMove: (payload: DragPayload) => handleDropMove(payload, segment._id),
                      }
                    : undefined,
                },
          ),
        ]}
      >
        <div
          className={cn(
            "flex flex-shrink-0 items-center gap-2 transition-opacity duration-300",
            isLoadingData ? "opacity-0" : "opacity-100",
          )}
        >
          <DashboardSortControl value={sort} onChange={setSort} />
          {/* Phones get the grid only, so Upload fits on screen. */}
          <div className="hidden sm:block">
            <SegmentedControl
              label="Layout"
              options={viewModeOptions}
              value={viewMode}
              onChange={setViewMode}
            />
          </div>
          {canUpload && (
            <button
              type="button"
              aria-label="New folder"
              title="New folder"
              onClick={() => setCreateFolderOpen(true)}
              className="flex h-10 w-10 items-center justify-center border-2 border-(--border-subtle) text-[#888] transition-colors hover:border-(--border)! hover:text-[#1a1a1a]"
            >
              <FolderPlus className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          {project && (
            <Link
              to={projectAssetsPath(resolvedTeamSlug, activeProjectId)}
              aria-label="Assets"
              title="Assets"
              className="flex h-10 items-center gap-2 border-2 border-[#1a1a1a] px-3 text-sm font-bold tracking-wider text-[#1a1a1a] uppercase transition-colors hover:bg-[#1a1a1a] hover:text-[#f0f0e8] sm:px-4"
            >
              <FolderOpen className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Assets</span>
            </Link>
          )}
          {canUpload && (
            <UploadButton variant="flat" onFilesSelected={handleFilesSelected}>
              <span className="sm:hidden">Upload</span>
              <span className="hidden sm:inline">Upload review video</span>
            </UploadButton>
          )}
        </div>
      </DashboardHeader>

      {/* Content */}
      <div ref={presenceRootRef} className="relative flex-1 overflow-auto">
        {videosSortPending && (
          <div
            className="pointer-events-none sticky top-2 z-20 mr-3 ml-auto h-0 w-fit"
            role="status"
          >
            <span className="block bg-[#f0f0e8] px-2 py-1 text-xs font-bold text-[#888]">
              Sorting videos…
            </span>
          </div>
        )}
        {resolvedProjectId && project && (
          <ProjectScripts
            teamSlug={resolvedTeamSlug}
            projectId={resolvedProjectId}
            canWrite={canUpload}
            onError={showError}
          />
        )}
        {hasChildFolders && (
          <div
            className={cn(
              "p-6 transition-opacity duration-300",
              hasVideos ? "pb-0" : "",
              isLoadingData ? "opacity-0" : "opacity-100",
            )}
          >
            <h2 className="mb-3 text-xs font-black tracking-wider text-[#888] uppercase">
              Folders
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {sortedChildFolders.map((child) => (
                <ProjectCard
                  key={child._id}
                  teamSlug={resolvedTeamSlug}
                  project={child}
                  onOpen={() => navigate({ to: projectPath(resolvedTeamSlug, child._id) })}
                  onDelete={canUpload ? handleDeleteFolder : undefined}
                  onMove={canUpload ? (p) => setMoveTarget(p) : undefined}
                  dnd={
                    teamId
                      ? {
                          teamId,
                          currentParentId: resolvedProjectId,
                          disabled: !canUpload,
                          onDropMove: handleDropMove,
                        }
                      : undefined
                  }
                />
              ))}
            </div>
          </div>
        )}
        {showEmptyDropzone ? (
          <div className="animate-in fade-in flex h-full items-center justify-center p-6 duration-300">
            <DropZone
              onFilesSelected={handleFilesSelected}
              disabled={!canUpload}
              className="w-full max-w-xl"
            />
          </div>
        ) : viewMode === "grid" ? (
          /* Grid View - Responsive tiles */
          <div
            className={cn(
              "p-6 transition-opacity duration-300",
              isLoadingData ? "opacity-0" : "opacity-100",
            )}
          >
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
              {videoItems.map(({ key, ...item }) => (
                <ProjectVideoTile key={key} {...item} />
              ))}
            </div>
          </div>
        ) : (
          /* List View - Horizontal rows */
          <div
            className={cn(
              "divide-y-2 divide-[#1a1a1a] transition-opacity duration-300",
              isLoadingData ? "opacity-0" : "opacity-100",
            )}
          >
            {videoItems.map(({ key, ...item }) => (
              <ProjectVideoRow key={key} {...item} />
            ))}
          </div>
        )}
        {(videosStatus === "CanLoadMore" || videosStatus === "LoadingMore") && (
          <div className="flex justify-center px-6 pb-6">
            <Button
              variant="primary"
              disabled={videosStatus === "LoadingMore"}
              onClick={loadMoreVideos}
            >
              {videosStatus === "LoadingMore" ? "Loading..." : "Load more videos"}
            </Button>
          </div>
        )}
      </div>

      {shareToast ? <ShareToast toast={shareToast} onDismiss={dismissShareToast} /> : null}

      {errorToast}

      {shareDialog && <ShareDialog {...shareDialog} />}

      <CreateFolderDialog
        teamId={teamId}
        parentId={resolvedProjectId}
        parentName={project?.name ?? "this folder"}
        open={createFolderOpen}
        onOpenChange={setCreateFolderOpen}
      />

      {teamId && (
        <MoveProjectDialog
          teamId={teamId}
          project={moveTarget}
          open={moveTarget !== null}
          onOpenChange={(open) => {
            if (!open) setMoveTarget(null);
          }}
        />
      )}

      {teamId && (
        <MoveVideoDialog
          teamId={teamId}
          videos={moveVideoTargets}
          open={moveVideoTargets.length > 0}
          onOpenChange={(open) => {
            if (!open) setMoveVideoTargets([]);
          }}
        />
      )}

      {selectionActive && (
        <VideoSelectionBar
          count={selection.selectedIds.size}
          onMove={canUpload ? () => moveVideos(selectedVideos) : undefined}
          onSetStatus={canUpload ? (status) => void handleBulkStatus(status) : undefined}
          onDelete={canDeleteVideo ? () => void handleBulkDelete() : undefined}
          onClear={selection.clear}
        />
      )}
    </div>
  );
}
