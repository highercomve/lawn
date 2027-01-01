import { useQuery } from "convex/react";
import { Link } from "@tanstack/react-router";
import { ScrollText } from "lucide-react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { scriptPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

/** On a cut: the script version it follows. Warns when the script has moved on. */
export function CutScriptLink({
  teamSlug,
  projectId,
  videoId,
}: {
  teamSlug: string;
  projectId: Id<"projects">;
  videoId: Id<"videos">;
}) {
  const script = useQuery(api.scriptCuts.forVideo, { videoId });
  if (!script) return null;
  const changed = script.scriptVersion < script.latestVersion;
  const approved = script.status === "approved" ? ", approved" : "";
  const label = changed
    ? `Follows version ${script.scriptVersion} of "${script.title}"${approved}. Version ${script.latestVersion} came after it.`
    : `Follows version ${script.scriptVersion} of "${script.title}"${approved}`;
  return (
    <Link
      to={scriptPath(teamSlug, projectId, script.scriptId)}
      aria-label={label}
      title={label}
      className={cn(
        "flex h-8 items-center gap-2 border-2 px-2 text-xs font-bold whitespace-nowrap text-(--foreground) lg:h-10",
        changed
          ? "border-(--warning)! bg-(--warning-subtle)"
          : "border-(--border-subtle)! hover:border-(--border)!",
      )}
    >
      <ScrollText className="h-4 w-4" aria-hidden="true" />
      {changed ? "Script changed" : `Script v${script.scriptVersion}`}
    </Link>
  );
}
