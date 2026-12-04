// Files picked or dropped for upload, each with the folders it sits in
// relative to what was dropped ("Footage/Day 1/A001.mov" -> ["Footage", "Day 1"]).
export type PickedFile = { file: File; dirs: string[] };

// From <input webkitdirectory> (or a plain multi-file input).
export function filesFromInput(list: FileList | null): PickedFile[] {
  return Array.from(list ?? []).map((file) => {
    const parts = (file.webkitRelativePath || file.name).split("/").filter(Boolean);
    return { file, dirs: parts.slice(0, -1) };
  });
}

function readEntries(reader: FileSystemDirectoryReader) {
  return new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
}

function entryFile(entry: FileSystemFileEntry) {
  return new Promise<File>((resolve, reject) => entry.file(resolve, reject));
}

async function walk(entry: FileSystemEntry, dirs: string[], out: PickedFile[]) {
  if (entry.isFile) {
    out.push({ file: await entryFile(entry as FileSystemFileEntry), dirs });
    return;
  }
  if (!entry.isDirectory) return;
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  // readEntries returns results in batches until it returns an empty one.
  for (;;) {
    const batch = await readEntries(reader);
    if (batch.length === 0) break;
    for (const child of batch) await walk(child, [...dirs, entry.name], out);
  }
}

// From a drag and drop, following dropped folders recursively.
export async function filesFromDrop(data: DataTransfer): Promise<PickedFile[]> {
  const entries = Array.from(data.items)
    .filter((item) => item.kind === "file")
    .map((item) => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => Boolean(entry));
  if (entries.length === 0) return filesFromInput(data.files);
  const out: PickedFile[] = [];
  for (const entry of entries) await walk(entry, [], out);
  return out;
}

export function isFileDrag(event: React.DragEvent) {
  return Array.from(event.dataTransfer.types).includes("Files");
}
