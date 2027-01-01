import { escapeCsvCell } from "@/lib/commentCsv";
import { sceneSeconds, type Scene } from "@/lib/scriptScenes";

/** The script as a spreadsheet, one scene per row. */
export function buildScriptCsv(scenes: readonly Scene[]) {
  const rows = scenes.map((scene, index) => [
    String(index + 1),
    String(sceneSeconds(scene)),
    escapeCsvCell(scene.picture),
    escapeCsvCell(scene.sound),
  ]);
  // The mark at the start makes Excel read accents correctly.
  return (
    "\uFEFF" +
    [["Scene", "Seconds", "We see", "We hear"], ...rows].map((row) => row.join(",")).join("\r\n")
  );
}

export function scriptFilename(title: string) {
  const slug = title
    .normalize("NFD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return `${slug || "script"}.csv`;
}
