import { useAction, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { Link } from "@tanstack/react-router";
import { useState, type DragEvent, type ReactNode } from "react";
import {
  Download,
  File as FileIcon,
  Folder,
  FolderDown,
  FolderPlus,
  FolderUp,
  MoreVertical,
  Upload,
  X,
} from "lucide-react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { DashboardHeader } from "@/components/DashboardHeader";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { filesFromDrop, filesFromInput, isFileDrag } from "@/lib/assets/collectFiles";
import {
  canDownloadFolders,
  useAssetTransfers,
  type Transfer,
} from "@/lib/assets/useAssetTransfers";
import { triggerDownload } from "@/lib/download";
import { AssetPreviewDialog } from "@/components/assets/AssetPreviewDialog";
import { projectAssetsPath, projectPath, teamHomePath } from "@/lib/routes";
import { cn, formatBytes, formatRelativeTime } from "@/lib/utils";

type FolderId = Id<"projectAssetFolders">;
type AssetId = Id<"projectAssets">;
type Item =
  { kind: "folder"; id: FolderId; name: string } | { kind: "file"; id: AssetId; name: string };

type AssetsLink = { to: string };

const MOVE_TYPE = "application/x-cutroom-asset";
const PAGE = 100;

export default function AssetsPage({
  teamSlug,
  projectId,
  folderId,
}: {
  teamSlug: string;
  projectId: Id<"projects">;
  folderId: FolderId | undefined;
}) {
  const project = useQuery(api.projects.get, { projectId });
  const breadcrumb = useQuery(api.projects.breadcrumb, { projectId });
  const folder = useQuery(api.projectAssets.getFolder, { projectId, folderId });
  const files = usePaginatedQuery(
    api.projectAssets.list,
    { projectId, folderId },
    { initialNumItems: PAGE },
  );
  const createFolder = useMutation(api.projectAssets.createFolder);
  const renameFolder = useMutation(api.projectAssets.renameFolder);
  const renameFile = useMutation(api.projectAssets.rename);
  const moveFolder = useMutation(api.projectAssets.moveFolder);
  const moveFile = useMutation(api.projectAssets.move);
  const deleteFolder = useMutation(api.projectAssets.deleteFolder);
  const deleteFile = useMutation(api.projectAssets.remove);
  const download = useAction(api.projectAssetActions.download);
  const { transfers, upload, downloadFolder, clearFinished } = useAssetTransfers(projectId);

  const [naming, setNaming] = useState<{ mode: "create" } | { mode: "rename"; item: Item } | null>(
    null,
  );
  const [deleting, setDeleting] = useState<Item | null>(null);
  const [previewing, setPreviewing] = useState<{
    id: Id<"projectAssets">;
    filename: string;
  } | null>(null);
  const [error, setError] = useState("");
  const [fileDragDepth, setFileDragDepth] = useState(0);

  const role = project?.role;
  const canEdit = role !== undefined && role !== "viewer";
  const canDelete = role === "owner" || role === "admin";
  const folderDownloads = canDownloadFolders();
  const projectCrumbs = breadcrumb ?? (project ? [{ _id: projectId, name: project.name }] : []);
  const path = folder?.path ?? [];
  const folders = folder?.folders ?? [];
  const sortedFolders = [...folders].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
  const loading = folder === undefined || files.status === "LoadingFirstPage";
  const empty = !loading && folders.length === 0 && files.results.length === 0;

  async function attempt(work: () => Promise<unknown>, fallback: string) {
    setError("");
    try {
      await work();
    } catch (failure) {
      const data = (failure as { data?: unknown }).data;
      setError(typeof data === "string" ? data : fallback);
    }
  }

  function moveInto(target: FolderId | undefined, event: DragEvent) {
    const raw = event.dataTransfer.getData(MOVE_TYPE);
    if (!raw) return;
    const item = JSON.parse(raw) as Item;
    if (item.kind === "folder" && item.id === target) return;
    void attempt(
      () =>
        item.kind === "folder"
          ? moveFolder({ folderId: item.id, parentId: target })
          : moveFile({ assetId: item.id, folderId: target }),
      `Could not move ${item.name}.`,
    );
  }

  const dropTarget = (target: FolderId | undefined) =>
    canEdit
      ? {
          onDragOver: (event: DragEvent) => {
            if (Array.from(event.dataTransfer.types).includes(MOVE_TYPE)) {
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
            }
          },
          onDrop: (event: DragEvent) => {
            if (!Array.from(event.dataTransfer.types).includes(MOVE_TYPE)) return;
            event.preventDefault();
            event.stopPropagation();
            moveInto(target, event);
          },
        }
      : {};

  const draggable = (item: Item) =>
    canEdit
      ? {
          draggable: true,
          onDragStart: (event: DragEvent) => {
            event.dataTransfer.setData(MOVE_TYPE, JSON.stringify(item));
            event.dataTransfer.effectAllowed = "move";
          },
        }
      : {};

  const assetsLink = (target: FolderId | undefined): AssetsLink => ({
    to: projectAssetsPath(teamSlug, projectId, target),
  });

  return (
    <div
      className="relative flex h-full flex-col"
      onDragEnter={(event) => {
        if (canEdit && isFileDrag(event)) setFileDragDepth((depth) => depth + 1);
      }}
      onDragLeave={(event) => {
        if (canEdit && isFileDrag(event)) setFileDragDepth((depth) => Math.max(0, depth - 1));
      }}
      onDragOver={(event) => {
        if (canEdit && isFileDrag(event)) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!canEdit || !isFileDrag(event)) return;
        event.preventDefault();
        setFileDragDepth(0);
        const data = event.dataTransfer;
        void filesFromDrop(data).then((picked) => upload(picked, folderId));
      }}
    >
      <DashboardHeader
        paths={[
          { label: teamSlug, href: teamHomePath(teamSlug) },
          ...projectCrumbs.map((segment) => ({
            label: segment.name,
            href: projectPath(teamSlug, segment._id),
          })),
          { label: "Assets" },
        ]}
      >
        {canEdit && (
          <div className="flex flex-shrink-0 items-center gap-2">
            <HeaderButton label="New folder" onClick={() => setNaming({ mode: "create" })}>
              <FolderPlus className="h-4 w-4" aria-hidden="true" />
            </HeaderButton>
            <PickerButton label="Upload folder" directory onPick={(p) => upload(p, folderId)}>
              <FolderUp className="h-4 w-4" aria-hidden="true" />
            </PickerButton>
            <PickerButton label="Upload files" primary onPick={(p) => upload(p, folderId)}>
              <Upload className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Upload files</span>
            </PickerButton>
          </div>
        )}
      </DashboardHeader>

      {/* Location bar: the folder path, each segment a drop target. */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-[#1a1a1a] px-4 py-3 sm:px-6">
        <nav
          aria-label="Folder"
          className="flex min-w-0 flex-wrap items-center gap-1 font-mono text-sm"
        >
          <Crumb
            link={assetsLink(undefined)}
            current={path.length === 0}
            drop={dropTarget(undefined)}
          >
            All assets
          </Crumb>
          {path.map((segment, index) => (
            <span key={segment._id} className="flex min-w-0 items-center gap-1">
              <span className="text-[#888]" aria-hidden="true">
                /
              </span>
              <Crumb
                link={assetsLink(segment._id)}
                current={index === path.length - 1}
                drop={dropTarget(segment._id)}
              >
                {segment.name}
              </Crumb>
            </span>
          ))}
        </nav>
        <div className="flex items-center gap-3">
          {!loading && (
            <span className="font-mono text-xs text-[#888]">
              {folders.length} {folders.length === 1 ? "folder" : "folders"} ·{" "}
              {files.results.length}
              {files.status === "CanLoadMore" ? "+" : ""}{" "}
              {files.results.length === 1 ? "file" : "files"}
            </span>
          )}
          {folderDownloads && !empty && !loading && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                void attempt(() => downloadFolder(folderId), "Could not download this folder.")
              }
            >
              <FolderDown aria-hidden="true" /> Download folder
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 border-b-2 border-[#1a1a1a] bg-[#dc2626] px-4 py-2 text-sm font-bold text-white sm:px-6"
        >
          <span>{error}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setError("")}>
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      <div className="flex-1 overflow-auto">
        {folder === null ? (
          <div className="p-6 sm:p-10">
            <p className="text-2xl font-black tracking-tight">This folder no longer exists.</p>
            <Link {...assetsLink(undefined)} className="mt-3 inline-block underline">
              Back to all assets
            </Link>
          </div>
        ) : empty ? (
          <EmptyState canEdit={canEdit} onPick={(picked) => upload(picked, folderId)} />
        ) : (
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b-2 border-[#1a1a1a] text-left text-xs font-black tracking-wider text-[#888] uppercase">
                <th className="px-4 py-2 sm:px-6">Name</th>
                <th className="hidden w-28 px-3 py-2 text-right sm:table-cell">Size</th>
                <th className="hidden w-36 px-3 py-2 md:table-cell">Added</th>
                <th className="w-24 px-4 py-2 sm:px-6">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {loading && (
                <tr>
                  <td colSpan={4} className="px-4 py-6 font-mono text-[#888] sm:px-6" role="status">
                    Loading assets…
                  </td>
                </tr>
              )}
              {sortedFolders.map((child) => {
                const item: Item = { kind: "folder", id: child._id, name: child.name };
                return (
                  <tr
                    key={child._id}
                    className="border-b border-[#ccc] hover:bg-(--surface-alt)"
                    {...draggable(item)}
                    {...dropTarget(child._id)}
                  >
                    <td className="px-4 py-2 sm:px-6">
                      <Link
                        {...assetsLink(child._id)}
                        className="flex min-w-0 items-center gap-3 font-bold"
                      >
                        <Folder
                          className="h-5 w-5 flex-shrink-0 text-[#2d5a2d]"
                          aria-hidden="true"
                        />
                        <span className="truncate" title={child.name}>
                          {child.name}
                        </span>
                      </Link>
                    </td>
                    <td className="hidden px-3 py-2 text-right font-mono text-[#888] sm:table-cell">
                      —
                    </td>
                    <td className="hidden px-3 py-2 font-mono text-xs text-[#888] md:table-cell">
                      {formatRelativeTime(child._creationTime)}
                    </td>
                    <td className="px-4 py-2 text-right sm:px-6">
                      <RowMenu
                        name={child.name}
                        items={[
                          folderDownloads && {
                            label: "Download folder",
                            onSelect: () =>
                              void attempt(
                                () => downloadFolder(child._id),
                                `Could not download ${child.name}.`,
                              ),
                          },
                          canEdit && {
                            label: "Rename",
                            onSelect: () => setNaming({ mode: "rename", item }),
                          },
                          canDelete && {
                            label: "Delete",
                            danger: true,
                            onSelect: () => setDeleting(item),
                          },
                        ]}
                      />
                    </td>
                  </tr>
                );
              })}
              {files.results.map((file) => {
                const item: Item = { kind: "file", id: file._id, name: file.filename };
                const save = () =>
                  void attempt(async () => {
                    const result = await download({ assetId: file._id });
                    triggerDownload(result.url, result.filename);
                  }, `Could not download ${file.filename}.`);
                return (
                  <tr
                    key={file._id}
                    className="border-b border-[#ccc] hover:bg-(--surface-alt)"
                    {...draggable(item)}
                  >
                    <td className="px-4 py-2 sm:px-6">
                      <div className="flex min-w-0 items-center gap-3">
                        <FileIcon
                          className="h-5 w-5 flex-shrink-0 text-[#888]"
                          aria-hidden="true"
                        />
                        <button
                          type="button"
                          className="truncate text-left underline-offset-4 hover:underline"
                          title={`Preview ${file.filename}`}
                          onClick={() => setPreviewing({ id: file._id, filename: file.filename })}
                        >
                          {file.filename}
                        </button>
                      </div>
                    </td>
                    <td className="hidden px-3 py-2 text-right font-mono whitespace-nowrap text-[#888] sm:table-cell">
                      {formatBytes(file.size)}
                    </td>
                    <td className="hidden px-3 py-2 font-mono text-xs text-[#888] md:table-cell">
                      {formatRelativeTime(file._creationTime)}
                    </td>
                    <td className="px-4 py-2 sm:px-6">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          aria-label={`Download ${file.filename}`}
                          title="Download"
                          onClick={save}
                          className="flex h-8 w-8 items-center justify-center border-2 border-transparent hover:border-[#1a1a1a]"
                        >
                          <Download className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <RowMenu
                          name={file.filename}
                          items={[
                            canEdit && {
                              label: "Rename",
                              onSelect: () => setNaming({ mode: "rename", item }),
                            },
                            canDelete && {
                              label: "Delete",
                              danger: true,
                              onSelect: () => setDeleting(item),
                            },
                          ]}
                        />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {files.status === "CanLoadMore" && (
          <div className="p-4 sm:px-6">
            <Button type="button" variant="outline" onClick={() => files.loadMore(PAGE)}>
              Load more files
            </Button>
          </div>
        )}
      </div>

      {fileDragDepth > 0 && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center border-4 border-dashed border-[#2d5a2d] bg-[#f0f0e8]/90">
          <p className="text-3xl font-black tracking-tighter uppercase">
            Drop to upload into {path.at(-1)?.name ?? "All assets"}
          </p>
        </div>
      )}

      <TransfersPanel transfers={transfers} onClear={clearFinished} />

      <NameDialog
        key={naming ? (naming.mode === "rename" ? naming.item.id : "create") : "closed"}
        open={naming !== null}
        title={
          naming?.mode === "rename"
            ? `Rename ${naming.item.kind === "folder" ? "folder" : "file"}`
            : "New folder"
        }
        initial={naming?.mode === "rename" ? naming.item.name : ""}
        confirm={naming?.mode === "rename" ? "Rename" : "Create"}
        onClose={() => setNaming(null)}
        onSubmit={async (name) => {
          if (!naming) return;
          if (naming.mode === "create") {
            await createFolder({ projectId, parentId: folderId, name });
          } else if (naming.item.kind === "folder") {
            await renameFolder({ folderId: naming.item.id, name });
          } else {
            await renameFile({ assetId: naming.item.id, filename: name });
          }
          setNaming(null);
        }}
      />

      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {deleting?.kind === "folder" ? "folder" : "file"}?</DialogTitle>
            <DialogDescription>
              {deleting?.kind === "folder"
                ? `"${deleting.name}" and everything inside it will be deleted for the whole team. This can't be undone.`
                : `"${deleting?.name}" will be deleted for the whole team. This can't be undone.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                const item = deleting;
                setDeleting(null);
                if (!item) return;
                void attempt(
                  () =>
                    item.kind === "folder"
                      ? deleteFolder({ folderId: item.id })
                      : deleteFile({ assetId: item.id }),
                  `Could not delete ${item.name}.`,
                );
              }}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AssetPreviewDialog
        asset={previewing}
        onClose={() => setPreviewing(null)}
        onDownload={(asset) =>
          void attempt(async () => {
            const result = await download({ assetId: asset.id });
            triggerDownload(result.url, result.filename);
          }, `Could not download ${asset.filename}.`)
        }
      />
    </div>
  );
}

function HeaderButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="flex h-10 w-10 items-center justify-center border-2 border-(--border-subtle) text-[#888] transition-colors hover:border-(--border)! hover:text-[#1a1a1a]"
    >
      {children}
    </button>
  );
}

// A button that opens the file (or folder) picker.
function PickerButton({
  label,
  directory,
  primary,
  onPick,
  children,
}: {
  label: string;
  directory?: boolean;
  primary?: boolean;
  onPick: (picked: ReturnType<typeof filesFromInput>) => void;
  children: ReactNode;
}) {
  return (
    <label
      title={label}
      className={cn(
        "flex h-10 cursor-pointer items-center justify-center gap-2 border-2 text-sm font-bold tracking-wider uppercase transition-colors focus-within:ring-2 focus-within:ring-(--ring)",
        primary
          ? "border-[#1a1a1a] bg-(--foreground) px-4 text-(--foreground-inverse) hover:border-(--accent)! hover:bg-(--accent)"
          : "w-10 border-(--border-subtle) text-[#888] hover:border-(--border)! hover:text-[#1a1a1a]",
      )}
    >
      <span className="sr-only">{label}</span>
      {children}
      <input
        type="file"
        multiple
        className="sr-only"
        {...(directory ? { webkitdirectory: "", directory: "" } : {})}
        onChange={(event) => {
          const picked = filesFromInput(event.currentTarget.files);
          event.currentTarget.value = "";
          if (picked.length) onPick(picked);
        }}
      />
    </label>
  );
}

function Crumb({
  link,
  current,
  drop,
  children,
}: {
  link: AssetsLink;
  current: boolean;
  drop: object;
  children: ReactNode;
}) {
  if (current) {
    return (
      <span className="truncate px-1 font-bold" aria-current="page" {...drop}>
        {children}
      </span>
    );
  }
  return (
    <Link
      {...link}
      className="truncate px-1 text-[#888] underline-offset-4 hover:text-[#1a1a1a] hover:underline"
      {...drop}
    >
      {children}
    </Link>
  );
}

function RowMenu({
  name,
  items,
}: {
  name: string;
  items: (false | { label: string; danger?: boolean; onSelect: () => void })[];
}) {
  const visible = items.filter((item): item is Exclude<typeof item, false> => Boolean(item));
  if (visible.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`More actions for ${name}`}
          className="inline-flex h-8 w-8 items-center justify-center border-2 border-transparent hover:border-[#1a1a1a]"
        >
          <MoreVertical className="h-4 w-4" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {visible.map((item) => (
          <DropdownMenuItem
            key={item.label}
            onSelect={item.onSelect}
            className={item.danger ? "text-[#dc2626]" : undefined}
          >
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function EmptyState({
  canEdit,
  onPick,
}: {
  canEdit: boolean;
  onPick: (picked: ReturnType<typeof filesFromInput>) => void;
}) {
  return (
    <div className="p-4 sm:p-6">
      <div className="flex flex-col items-center justify-center gap-4 border-2 border-dashed border-[#1a1a1a] px-6 py-20 text-center">
        <p className="text-4xl font-black tracking-tighter uppercase md:text-5xl">Empty folder.</p>
        <p className="max-w-md text-[#888]">
          {canEdit
            ? "Drop raw footage, audio, graphics or project files here, or whole folders. They're stored as-is and download byte for byte."
            : "Nothing has been uploaded here yet."}
        </p>
        {canEdit && (
          <div className="flex flex-wrap justify-center gap-3">
            <PickerButton label="Upload files" primary onPick={onPick}>
              <Upload className="h-4 w-4" aria-hidden="true" /> Upload files
            </PickerButton>
            <PickerButton label="Upload folder" directory onPick={onPick}>
              <FolderUp className="h-4 w-4" aria-hidden="true" />
            </PickerButton>
          </div>
        )}
      </div>
    </div>
  );
}

function TransfersPanel({ transfers, onClear }: { transfers: Transfer[]; onClear: () => void }) {
  if (transfers.length === 0) return null;
  const active = transfers.filter((t) => t.status === "queued" || t.status === "active").length;
  const failed = transfers.filter((t) => t.status === "failed").length;
  return (
    <section
      aria-label="Transfers"
      className="fixed right-4 bottom-4 z-40 w-[min(26rem,calc(100vw-2rem))] border-2 border-[#1a1a1a] bg-[#f0f0e8] shadow-[8px_8px_0px_0px_var(--shadow-color)]"
    >
      <header className="flex items-center justify-between border-b-2 border-[#1a1a1a] px-4 py-2">
        <p className="text-sm font-black tracking-wider uppercase" role="status">
          {active > 0
            ? `${active} transfer${active === 1 ? "" : "s"} in progress`
            : failed > 0
              ? `${failed} failed`
              : "All transfers done"}
        </p>
        {active === 0 && (
          <button type="button" className="text-xs font-bold underline" onClick={onClear}>
            Close
          </button>
        )}
      </header>
      <ul className="max-h-72 divide-y divide-[#ccc] overflow-y-auto">
        {transfers.map((t) => (
          <li key={t.id} className="px-4 py-2">
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="truncate font-mono" title={t.label}>
                {t.kind === "download" ? "↓ " : "↑ "}
                {t.label}
              </span>
              <span className="flex-shrink-0 font-mono text-[#888]">
                {t.status === "done"
                  ? "Done"
                  : t.status === "failed"
                    ? "Failed"
                    : t.status === "queued"
                      ? "Waiting"
                      : `${Math.floor((t.loaded / Math.max(1, t.total)) * 100)}%`}
              </span>
            </div>
            <div className="mt-1 h-1.5 bg-(--surface-alt)">
              <div
                className={cn("h-full", t.status === "failed" ? "bg-[#dc2626]" : "bg-[#2d5a2d]")}
                style={{
                  width: `${t.status === "failed" ? 100 : (t.loaded / Math.max(1, t.total)) * 100}%`,
                }}
              />
            </div>
            {t.error && <p className="mt-1 text-xs text-[#dc2626]">{t.error}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function NameDialog({
  open,
  title,
  initial,
  confirm,
  onClose,
  onSubmit,
}: {
  open: boolean;
  title: string;
  initial: string;
  confirm: string;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            setError("");
            try {
              await onSubmit(name);
            } catch (failure) {
              const data = (failure as { data?: unknown }).data;
              setError(typeof data === "string" ? data : "That didn't work. Try again.");
            } finally {
              setBusy(false);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <Input
            autoFocus
            aria-label="Name"
            value={name}
            maxLength={255}
            onChange={(event) => setName(event.target.value)}
          />
          {error && (
            <p className="text-sm text-[#dc2626]" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              {confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
