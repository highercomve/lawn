import { useAction, useConvex, useMutation } from "convex/react";
import { useCallback, useRef, useState } from "react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { PickedFile } from "./collectFiles";

type FolderId = Id<"projectAssetFolders">;

export type Transfer = {
  id: string;
  kind: "upload" | "download";
  label: string;
  loaded: number;
  total: number;
  status: "queued" | "active" | "done" | "failed";
  error?: string;
};

const UPLOAD_CONCURRENCY = 3;
const DOWNLOAD_CONCURRENCY = 4;
const URL_BATCH = 100;

type DirectoryPicker = (options?: {
  mode?: "read" | "readwrite";
}) => Promise<FileSystemDirectoryHandle>;

function directoryPicker(): DirectoryPicker | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
}

// Writing a downloaded folder to disk needs the File System Access API
// (Chrome, Edge). Elsewhere folders are downloaded with the desktop app.
export const canDownloadFolders = () => Boolean(directoryPicker());

// Server errors meant for people arrive as ConvexError data; anything else
// is an internal message, so show the fallback instead.
function message(error: unknown, fallback: string) {
  const data = (error as { data?: unknown } | null)?.data;
  if (typeof data === "string") return data;
  if (error instanceof Error && !error.message.includes("[CONVEX")) return error.message;
  return fallback;
}

function putFile(url: string, file: File, onProgress: (loaded: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", url);
    request.upload.onprogress = (event) => onProgress(event.loaded);
    request.onload = () =>
      request.status >= 200 && request.status < 300
        ? resolve()
        : reject(new Error(`Storage returned HTTP ${request.status}.`));
    request.onerror = () => reject(new Error("The upload was interrupted. Check your connection."));
    request.send(file);
  });
}

async function runPool<T>(items: T[], concurrency: number, work: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (next < items.length) await work(items[next++]);
    }),
  );
}

export function useAssetTransfers(projectId: Id<"projects">) {
  const convex = useConvex();
  const begin = useAction(api.projectAssetActions.begin);
  const finish = useAction(api.projectAssetActions.finish);
  const downloadUrls = useAction(api.projectAssetActions.downloadUrls);
  const ensureFolderPath = useMutation(api.projectAssets.ensureFolderPath);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const counter = useRef(0);

  const update = useCallback((id: string, patch: Partial<Transfer>) => {
    setTransfers((all) => all.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }, []);

  const add = useCallback((items: Omit<Transfer, "id" | "loaded" | "status">[]) => {
    const created = items.map((item) => ({
      ...item,
      id: `t${++counter.current}`,
      loaded: 0,
      status: "queued" as const,
    }));
    setTransfers((all) => [...all, ...created]);
    return created;
  }, []);

  const upload = useCallback(
    async (picked: PickedFile[], folderId: FolderId | undefined) => {
      const files = picked.filter(({ file }) => file.size > 0);
      if (files.length === 0) return;
      const rows = add(
        files.map(({ file, dirs }) => ({
          kind: "upload" as const,
          label: [...dirs, file.name].join("/"),
          total: file.size,
        })),
      );
      // One request per distinct folder path, shared by the files inside it.
      const folders = new Map<string, Promise<FolderId | undefined>>();
      const folderFor = (dirs: string[]) => {
        if (dirs.length === 0) return Promise.resolve(folderId);
        const key = dirs.join("/");
        let pending = folders.get(key);
        if (!pending) {
          pending = ensureFolderPath({ projectId, parentId: folderId, path: dirs }).then(
            (id) => id ?? undefined,
          );
          folders.set(key, pending);
        }
        return pending;
      };
      await runPool(
        files.map((item, index) => ({ ...item, row: rows[index] })),
        UPLOAD_CONCURRENCY,
        async ({ file, dirs, row }) => {
          update(row.id, { status: "active" });
          try {
            const target = await folderFor(dirs);
            const { url, assetId } = await begin({
              projectId,
              folderId: target,
              filename: file.name,
              size: file.size,
            });
            await putFile(url, file, (loaded) => update(row.id, { loaded }));
            await finish({ assetId });
            update(row.id, { status: "done", loaded: file.size });
          } catch (error) {
            update(row.id, { status: "failed", error: message(error, "Upload failed.") });
          }
        },
      );
    },
    [add, begin, ensureFolderPath, finish, projectId, update],
  );

  const downloadFolder = useCallback(
    async (folderId: FolderId | undefined) => {
      const pick = directoryPicker();
      if (!pick) throw new Error("Use Chrome, Edge or the desktop app to download folders.");
      let target: FileSystemDirectoryHandle;
      try {
        target = await pick({ mode: "readwrite" });
      } catch {
        return; // The picker was cancelled.
      }
      const manifest = await convex.query(api.projectAssets.folderManifest, {
        projectId,
        folderId,
      });
      const [row] = add([
        { kind: "download", label: manifest.name + "/", total: manifest.totalBytes },
      ]);
      update(row.id, { status: "active" });
      try {
        const root = await target.getDirectoryHandle(manifest.name.replace(/[\\/:*?"<>|]/g, "-"), {
          create: true,
        });
        const dirs = new Map<string, Promise<FileSystemDirectoryHandle>>([
          ["", Promise.resolve(root)],
        ]);
        const dirFor = (path: string): Promise<FileSystemDirectoryHandle> => {
          let pending = dirs.get(path);
          if (!pending) {
            const cut = path.lastIndexOf("/");
            pending = dirFor(cut < 0 ? "" : path.slice(0, cut)).then((parent) =>
              parent.getDirectoryHandle(path.slice(cut + 1), { create: true }),
            );
            dirs.set(path, pending);
          }
          return pending;
        };
        for (const folder of manifest.folders) await dirFor(folder);

        let loaded = 0;
        for (let start = 0; start < manifest.files.length; start += URL_BATCH) {
          const batch = manifest.files.slice(start, start + URL_BATCH);
          const urls = await downloadUrls({ assetIds: batch.map((file) => file.assetId) });
          await runPool(batch, DOWNLOAD_CONCURRENCY, async (file) => {
            const url = urls.find((entry) => entry.assetId === file.assetId)!.url;
            const cut = file.path.lastIndexOf("/");
            const dir = await dirFor(cut < 0 ? "" : file.path.slice(0, cut));
            const handle = await dir.getFileHandle(file.path.slice(cut + 1), { create: true });
            const response = await fetch(url);
            if (!response.ok || !response.body) {
              throw new Error(`Could not download ${file.path} (HTTP ${response.status}).`);
            }
            const counted = response.body.pipeThrough(
              new TransformStream<Uint8Array, Uint8Array>({
                transform(chunk, controller) {
                  loaded += chunk.byteLength;
                  update(row.id, { loaded });
                  controller.enqueue(chunk);
                },
              }),
            );
            await counted.pipeTo(await handle.createWritable());
          });
        }
        update(row.id, { status: "done", loaded: manifest.totalBytes });
      } catch (error) {
        update(row.id, { status: "failed", error: message(error, "Download failed.") });
      }
    },
    [add, convex, downloadUrls, projectId, update],
  );

  const clearFinished = useCallback(() => {
    setTransfers((all) => all.filter((t) => t.status === "queued" || t.status === "active"));
  }, []);

  return { transfers, upload, downloadFolder, clearFinished };
}
