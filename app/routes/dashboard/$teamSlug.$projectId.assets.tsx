import { Outlet, createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/dashboard/$teamSlug/$projectId/assets")({
  component: Outlet,
});
