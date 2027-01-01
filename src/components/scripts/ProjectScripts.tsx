import { useState } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { getErrorMessage } from "@/lib/errorMessage";
import { scriptPath } from "@/lib/routes";
import { newSceneId } from "@/lib/scriptScenes";
import { useRoutePrewarmIntent } from "@/lib/useRoutePrewarmIntent";
import { cn, formatRelativeTime } from "@/lib/utils";
import { prewarmScript } from "../../../app/routes/dashboard/-script.data";
import { quiet, StatusBadge } from "./parts";

/** The project's scripts, above its videos. */
export function ProjectScripts({
  teamSlug,
  projectId,
  canWrite,
  onError,
}: {
  teamSlug: string;
  projectId: Id<"projects">;
  canWrite: boolean;
  onError: (message: string) => void;
}) {
  const scripts = useQuery(api.scripts.list, { projectId });
  const create = useMutation(api.scripts.create);
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  if (!scripts || (scripts.length === 0 && !canWrite)) return null;

  const start = async () => {
    setCreating(true);
    try {
      const scriptId = await create({
        projectId,
        title: "Untitled script",
        firstSceneId: newSceneId(),
      });
      await navigate({ to: scriptPath(teamSlug, projectId, scriptId) });
    } catch (error) {
      onError(getErrorMessage(error, "Couldn't start a script. Try again."));
      setCreating(false);
    }
  };

  return (
    <section aria-labelledby="scripts-heading" className="p-6 pb-0">
      <h2
        id="scripts-heading"
        className="mb-3 text-xs font-black tracking-wider text-[#888] uppercase"
      >
        Scripts
      </h2>
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {scripts.map((script) => (
          <ScriptCard
            key={script._id}
            script={script}
            path={scriptPath(teamSlug, projectId, script._id)}
          />
        ))}
        {canWrite && (
          <li>
            <button
              type="button"
              disabled={creating}
              onClick={() => void start()}
              className={cn(
                "flex w-full items-center justify-center gap-2 border-2 border-dashed border-(--border-subtle)! px-5 py-4 text-sm font-bold hover:border-(--border)! hover:bg-(--surface-alt) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent)",
                scripts.length > 0 && "h-full",
              )}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {creating ? "Starting…" : "Write a script"}
            </button>
          </li>
        )}
      </ul>
    </section>
  );
}

function ScriptCard({
  script,
  path,
}: {
  script: NonNullable<ReturnType<typeof useQuery<typeof api.scripts.list>>>[number];
  path: string;
}) {
  const convex = useConvex();
  const prewarm = useRoutePrewarmIntent(() => prewarmScript(convex, { scriptId: script._id }));
  return (
    <li>
      <Link
        to={path}
        {...prewarm}
        className="flex h-full flex-col gap-3 border-2 border-(--border)! bg-(--background) p-4 shadow-[4px_4px_0px_0px_var(--shadow-color)] transition-colors hover:bg-(--surface-alt) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent)"
      >
        <span className="truncate font-black tracking-tight" title={script.title}>
          {script.title}
        </span>
        <span className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1">
          <StatusBadge status={script.status} />
          <span className={cn("text-xs", quiet)}>
            {script.latestVersion > 0 && `v${script.latestVersion}, `}
            {script.sceneCount} {script.sceneCount === 1 ? "scene" : "scenes"},{" "}
            {formatRelativeTime(script.updatedAt).toLowerCase()}
          </span>
        </span>
      </Link>
    </li>
  );
}
