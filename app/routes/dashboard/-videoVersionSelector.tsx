import { useEffect, useRef, useState } from "react";
import { useConvex } from "convex/react";
import { Columns2, Layers3, Loader2, Trash2 } from "lucide-react";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useRoutePrewarmIntent } from "@/lib/useRoutePrewarmIntent";
import { cn } from "@/lib/utils";
import { prewarmVideo } from "./-video.data";

export type VideoVersion = {
  _id: Id<"videos">;
  projectId: Id<"projects">;
  versionNumber: number;
  status: string;
  isLatestVersion: boolean;
};

function versionStatusLabel(status: string) {
  switch (status) {
    case "uploading":
      return "Uploading";
    case "processing":
      return "Processing";
    case "failed":
      return "Failed";
    default:
      return "Ready";
  }
}

function focusNearestSurvivingVersion(deleteItem: HTMLElement) {
  const deletingRow = deleteItem.closest<HTMLElement>("[data-version-row]");
  const rowContainer = deletingRow?.parentElement;
  if (!deletingRow || !rowContainer) return;

  const versionRows = Array.from(rowContainer.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.dataset.versionRow !== undefined,
  );
  const deletingIndex = versionRows.indexOf(deletingRow);
  if (deletingIndex === -1) return;

  const nearestRow = versionRows[deletingIndex + 1] ?? versionRows[deletingIndex - 1];
  nearestRow?.querySelector<HTMLElement>("[data-version-radio-item]")?.focus();
}

function VersionSelectorOption({
  version,
  teamSlug,
  currentVideoId,
  onSelect,
  canDelete,
  deletingVideoId,
  onDelete,
}: {
  version: VideoVersion;
  teamSlug: string;
  currentVideoId: Id<"videos">;
  onSelect: (videoId: Id<"videos">) => void;
  canDelete: boolean;
  deletingVideoId: Id<"videos"> | null;
  onDelete: (version: VideoVersion, beforeDelete: () => void) => void;
}) {
  const convex = useConvex();
  const isDeleting = deletingVideoId === version._id;
  const deletionPending = deletingVideoId !== null;
  const selectionDisabled = isDeleting || deletingVideoId === currentVideoId;
  const prewarmIntentHandlers = useRoutePrewarmIntent(() =>
    prewarmVideo(convex, {
      teamSlug,
      projectId: version.projectId,
      videoId: version._id,
    }),
  );

  return (
    <div
      role="presentation"
      data-version-row
      className={cn(
        "grid max-h-12 grid-cols-[minmax(0,1fr)_auto] overflow-hidden opacity-100 transition-[max-height,opacity,transform] duration-[180ms] motion-reduce:transition-none",
        isDeleting && "max-h-0 -translate-x-4 opacity-0",
      )}
    >
      <DropdownMenuRadioItem
        value={version._id}
        disabled={selectionDisabled}
        data-version-radio-item
        className="min-w-0"
        onSelect={() => onSelect(version._id)}
        {...prewarmIntentHandlers}
      >
        <span className="font-bold">v{version.versionNumber}</span>
        <span className="ml-2 truncate text-xs text-[#888]">
          {version._id === currentVideoId
            ? `${version.isLatestVersion ? "Viewing latest" : "Viewing"} · ${versionStatusLabel(version.status)}`
            : version.isLatestVersion
              ? `Latest · ${versionStatusLabel(version.status)}`
              : versionStatusLabel(version.status)}
        </span>
      </DropdownMenuRadioItem>
      {canDelete && (
        <DropdownMenuItem
          disabled={deletionPending}
          aria-label={`Delete version v${version.versionNumber}`}
          className="h-10 w-10 justify-center p-0 text-[#dc2626] focus:text-[#dc2626]"
          onSelect={(event) => {
            event.preventDefault();
            const deleteItem = event.currentTarget;
            onDelete(version, () => {
              if (deleteItem instanceof HTMLElement) {
                focusNearestSurvivingVersion(deleteItem);
              }
            });
          }}
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="sr-only">Delete version v{version.versionNumber}</span>
        </DropdownMenuItem>
      )}
    </div>
  );
}

export function VersionSelector({
  versions,
  currentVideoId,
  currentVersionNumber,
  teamSlug,
  onSelect,
  canDelete,
  deletingVideoId,
  onDelete,
  onCompare,
  compact = false,
}: {
  versions: Array<VideoVersion> | undefined;
  currentVideoId: Id<"videos">;
  currentVersionNumber: number;
  teamSlug: string;
  onSelect: (videoId: Id<"videos">) => void;
  canDelete: boolean;
  deletingVideoId: Id<"videos"> | null;
  onDelete: (version: VideoVersion, beforeDelete: () => void) => void;
  /** Left out while there are no two versions to compare. */
  onCompare?: () => void;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const lastSettledVersionsRef = useRef(versions);
  useEffect(() => {
    if (!deletingVideoId) {
      lastSettledVersionsRef.current = versions;
    }
  }, [deletingVideoId, versions]);
  const displayedVersions = deletingVideoId ? lastSettledVersionsRef.current : versions;
  const deletingVersionNumber = displayedVersions?.find(
    (version) => version._id === deletingVideoId,
  )?.versionNumber;
  const deletionPending = deletingVideoId !== null;
  const triggerLabel = deletionPending
    ? deletingVersionNumber
      ? `Deleting version v${deletingVersionNumber}`
      : "Deleting video version"
    : `Select video version, currently v${currentVersionNumber}`;

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size={compact ? "icon" : "default"}
            className={compact ? "h-8 w-8" : undefined}
            aria-label={triggerLabel}
            aria-busy={deletionPending}
          >
            {deletionPending || displayedVersions === undefined ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Layers3 className="h-4 w-4" aria-hidden="true" />
            )}
            {!compact && <span>v{currentVersionNumber}</span>}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-52" aria-busy={deletionPending}>
          <DropdownMenuLabel>Video versions</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {displayedVersions === undefined ? (
            <DropdownMenuItem disabled>Loading versions…</DropdownMenuItem>
          ) : displayedVersions.length === 0 ? (
            <DropdownMenuItem disabled>No versions available</DropdownMenuItem>
          ) : (
            <DropdownMenuRadioGroup value={currentVideoId}>
              {displayedVersions.map((version) => (
                <VersionSelectorOption
                  key={version._id}
                  version={version}
                  teamSlug={teamSlug}
                  currentVideoId={currentVideoId}
                  onSelect={onSelect}
                  canDelete={canDelete}
                  deletingVideoId={deletingVideoId}
                  onDelete={onDelete}
                />
              ))}
            </DropdownMenuRadioGroup>
          )}
          {onCompare && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onCompare}>
                <Columns2 className="mr-2 h-4 w-4" aria-hidden="true" />
                Compare versions
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {deletionPending && (
        <span className="sr-only" role="status" aria-live="polite">
          {triggerLabel}
        </span>
      )}
    </>
  );
}
