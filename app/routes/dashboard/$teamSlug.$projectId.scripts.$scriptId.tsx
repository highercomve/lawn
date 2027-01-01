import { createFileRoute } from "@tanstack/react-router";
import type { Id } from "@convex/_generated/dataModel";
import ScriptPage from "./-script";

export const Route = createFileRoute("/dashboard/$teamSlug/$projectId/scripts/$scriptId")({
  component: ScriptRoute,
});

function ScriptRoute() {
  const { teamSlug, scriptId } = Route.useParams();
  return <ScriptPage key={scriptId} teamSlug={teamSlug} scriptId={scriptId as Id<"scripts">} />;
}
