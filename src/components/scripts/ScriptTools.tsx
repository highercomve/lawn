import { useState } from "react";
import { FileDown, FileSpreadsheet, Play, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { triggerTextDownload } from "@/lib/download";
import { buildScriptCsv, scriptFilename } from "@/lib/scriptCsv";
import type { Scene } from "@/lib/scriptScenes";
import { PrintedScript } from "./PrintedScript";
import { StoryboardPlayer } from "./StoryboardPlayer";

/** Watch the storyboard, or take the script along. */
export function ScriptTools({
  title,
  note,
  scenes,
  frames,
}: {
  title: string;
  /** Under the title on paper, for example "Version 2." */
  note: string;
  scenes: readonly Scene[];
  frames: Record<string, string>;
}) {
  const [watching, setWatching] = useState(false);
  // Counted, so printing again works even if the browser never said it finished.
  const [printing, setPrinting] = useState(0);
  if (!scenes.some(({ picture, sound, frameId }) => picture || sound || frameId)) return null;
  return (
    <div className="flex items-center gap-3">
      <Button variant="outline" className="h-10 shadow-none" onClick={() => setWatching(true)}>
        <Play aria-hidden="true" />
        Play
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="icon"
            className="shadow-none"
            aria-label="Print or download"
            title="Print or download"
          >
            <FileDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setPrinting((count) => count + 1)}>
            <Printer className="mr-2 h-4 w-4" />
            Print or save as PDF
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => triggerTextDownload(buildScriptCsv(scenes), scriptFilename(title))}
          >
            <FileSpreadsheet className="mr-2 h-4 w-4" />
            Download as a spreadsheet (CSV)
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {watching && (
        <StoryboardPlayer
          title={title}
          scenes={scenes}
          frames={frames}
          onClose={() => setWatching(false)}
        />
      )}
      {printing > 0 && (
        <PrintedScript
          key={printing}
          title={title}
          note={note}
          scenes={scenes}
          frames={frames}
          onDone={() => setPrinting(0)}
        />
      )}
    </div>
  );
}
