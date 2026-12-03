import { createFileRoute } from "@tanstack/react-router";
import type { Id } from "@convex/_generated/dataModel";
import AssetsPage from "./-assets";

export const Route = createFileRoute("/dashboard/$teamSlug/$projectId/assets/$folderId")({
  component: AssetsFolderRoute,
});

function AssetsFolderRoute() {
  const { teamSlug, projectId, folderId } = Route.useParams();
  return (
    <AssetsPage
      key={projectId}
      teamSlug={teamSlug}
      projectId={projectId as Id<"projects">}
      folderId={folderId as Id<"projectAssetFolders">}
    />
  );
}
