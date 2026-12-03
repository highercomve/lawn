import { useAction, usePaginatedQuery } from "convex/react";
import { useState } from "react";
import { Download, FolderOpen } from "lucide-react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatBytes } from "@/lib/utils";
import { triggerDownload } from "@/lib/download";

export function ProjectAssets({
  projectId,
  canUpload,
}: {
  projectId: Id<"projects">;
  canUpload: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const { results, status, loadMore } = usePaginatedQuery(
    api.projectAssets.list,
    open ? { projectId } : "skip",
    { initialNumItems: 30 },
  );
  const begin = useAction(api.projectAssetActions.begin);
  const finish = useAction(api.projectAssetActions.finish);
  const download = useAction(api.projectAssetActions.download);

  async function upload(files: File[]) {
    const failed: string[] = [];
    setError("");
    for (const file of files) {
      setProgress(`Uploading ${file.name}…`);
      try {
        const { url, assetId } = await begin({ projectId, filename: file.name, size: file.size });
        const response = await fetch(url, {
          method: "PUT",
          body: file,
        });
        if (!response.ok) throw new Error(`Storage returned HTTP ${response.status}.`);
        await finish({ assetId });
      } catch (failure) {
        failed.push(
          `${file.name}: ${failure instanceof Error ? failure.message : "Upload failed."}`,
        );
      }
    }
    setProgress("");
    setError(failed.join("\n"));
  }

  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        <FolderOpen className="size-4" aria-hidden="true" /> Assets
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Project assets</DialogTitle>
            <DialogDescription>
              Upload and download original project files. Edited videos can be uploaded for review
              from the project screen.
            </DialogDescription>
          </DialogHeader>
          {canUpload && (
            <label className="grid gap-2 text-sm">
              Upload raw assets
              <input
                type="file"
                multiple
                disabled={Boolean(progress)}
                onChange={(event) => {
                  const files = Array.from(event.currentTarget.files ?? []);
                  event.currentTarget.value = "";
                  void upload(files);
                }}
              />
            </label>
          )}
          {progress && <p role="status">{progress}</p>}
          {error && (
            <p className="text-sm whitespace-pre-line text-red-600" role="alert">
              {error}
            </p>
          )}
          {status === "LoadingFirstPage" && <p role="status">Loading assets…</p>}
          {status === "Exhausted" && results.length === 0 && (
            <p className="text-sm">No assets yet.</p>
          )}
          <ul className="max-h-[50vh] divide-y overflow-y-auto">
            {results.map((asset) => (
              <li key={asset._id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="text-sm break-all">{asset.filename}</p>
                  <p className="text-muted-foreground text-xs">{formatBytes(asset.size)}</p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Download ${asset.filename}`}
                  onClick={async () => {
                    setError("");
                    try {
                      const result = await download({ assetId: asset._id });
                      triggerDownload(result.url, result.filename);
                    } catch {
                      setError(`Could not download ${asset.filename}. Try again.`);
                    }
                  }}
                >
                  <Download className="size-4" aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
          {status === "CanLoadMore" && (
            <Button type="button" variant="outline" onClick={() => loadMore(30)}>
              Load more
            </Button>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
