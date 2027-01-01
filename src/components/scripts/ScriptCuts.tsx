import { useState } from "react";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { Link } from "@tanstack/react-router";
import { ChevronDown, Film, MoreHorizontal } from "lucide-react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { getErrorMessage } from "@/lib/errorMessage";
import { videoPath } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { quiet } from "./parts";

/** The cuts made from this script, and which version each one follows. */
export function ScriptCuts({
  teamSlug,
  projectId,
  scriptId,
  latestVersion,
  canEdit,
  onError,
}: {
  teamSlug: string;
  projectId: Id<"projects">;
  scriptId: Id<"scripts">;
  latestVersion: number;
  canEdit: boolean;
  onError: (message: string) => void;
}) {
  const cuts = useQuery(api.scriptCuts.list, { scriptId });
  const link = useMutation(api.scriptCuts.link);
  const unlink = useMutation(api.scriptCuts.unlink);
  const run = (action: Promise<unknown>) =>
    action.catch((error) => onError(getErrorMessage(error, "That didn't work. Try again.")));
  const follow = (videoId: Id<"videos">) =>
    run(link({ scriptId, videoId, versionNumber: latestVersion }));
  if (!cuts || (cuts.length === 0 && !canEdit)) return null;

  return (
    <section aria-labelledby="script-cuts">
      <div className="mb-3 flex items-center justify-between gap-4">
        <h2 id="script-cuts" className="font-black tracking-tight">
          Cuts from this script
        </h2>
        {canEdit && (
          <LinkCut
            projectId={projectId}
            linked={new Set(cuts.map(({ videoId }) => videoId))}
            onPick={follow}
          />
        )}
      </div>
      {cuts.length === 0 ? (
        <p className={cn("text-sm leading-relaxed", quiet)}>
          Link a video to see which version of the script it follows, and to be told when the script
          changes after it was cut.
        </p>
      ) : (
        <ul className="divide-y-2 divide-(--border-subtle) border-2 border-(--border)! bg-(--surface)">
          {cuts.map((cut) => {
            const behind = cut.scriptVersion < latestVersion;
            return (
              <li key={cut.videoId} className="flex flex-wrap items-center gap-x-4 gap-y-3 p-3">
                <div className="flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden bg-(--surface-alt)">
                  {cut.thumbnailUrl ? (
                    <img src={cut.thumbnailUrl} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <Film className={cn("h-5 w-5", quiet)} aria-hidden="true" />
                  )}
                </div>
                <div className="min-w-0 flex-1 basis-48 text-sm">
                  <Link
                    to={videoPath(teamSlug, projectId, cut.videoId)}
                    className="font-bold break-words underline-offset-4 hover:underline"
                  >
                    {cut.title}
                  </Link>{" "}
                  <span className={quiet}>v{cut.cutNumber}</span>
                  <p className={behind ? "font-bold" : quiet}>
                    Follows version {cut.scriptVersion} of the script
                    {behind && `. Version ${latestVersion} came after it.`}
                  </p>
                </div>
                {canEdit && behind && (
                  <Button size="sm" variant="outline" onClick={() => void follow(cut.videoId)}>
                    It follows version {latestVersion}
                  </Button>
                )}
                {canEdit && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label={`More for ${cut.title}`}
                        className="flex h-9 w-9 items-center justify-center hover:bg-(--surface-alt) focus-visible:outline-2 focus-visible:outline-(--accent)"
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => void run(unlink({ videoId: cut.videoId }))}>
                        Unlink from this script
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function LinkCut({
  projectId,
  linked,
  onPick,
}: {
  projectId: Id<"projects">;
  linked: ReadonlySet<string>;
  onPick: (videoId: Id<"videos">) => void;
}) {
  const [open, setOpen] = useState(false);
  const videos = usePaginatedQuery(api.videos.list, open ? { projectId } : "skip", {
    initialNumItems: 50,
  });
  const choices = videos.results.filter(({ _id }) => !linked.has(_id));
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline">
          Link a cut
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 max-w-80 overflow-y-auto">
        {choices.map((video) => (
          <DropdownMenuItem key={video._id} onSelect={() => onPick(video._id)}>
            <span className="truncate">{video.title}</span>
          </DropdownMenuItem>
        ))}
        {videos.status === "CanLoadMore" && (
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault();
              videos.loadMore(50);
            }}
          >
            Show more videos
          </DropdownMenuItem>
        )}
        {choices.length === 0 && videos.status === "Exhausted" && (
          <p className={cn("px-3 py-2 text-sm", quiet)}>
            {linked.size ? "Every video here is linked." : "Upload a video to this project first."}
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
