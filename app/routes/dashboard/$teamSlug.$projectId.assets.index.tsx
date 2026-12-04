import { createFileRoute } from "@tanstack/react-router";
import type { Id } from "@convex/_generated/dataModel";
import AssetsPage from "./-assets";

export const Route = createFileRoute("/dashboard/$teamSlug/$projectId/assets/")({
  component: AssetsRootRoute,
});

function AssetsRootRoute() {
  const { teamSlug, projectId } = Route.useParams();
  return (
    <AssetsPage
      key={projectId}
      teamSlug={teamSlug}
      projectId={projectId as Id<"projects">}
      folderId={undefined}
    />
  );
}
