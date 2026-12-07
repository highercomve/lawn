import { createFileRoute } from "@tanstack/react-router";
import { ClerkConvexProvider } from "@/lib/convex";
import { convexConnectionLinks, seoHead } from "@/lib/seo";
import AdminPage from "./-admin";

export const Route = createFileRoute("/admin")({
  head: () => {
    const head = seoHead({
      title: "Signups",
      description: "Who signed up, how far they got, and who is stuck.",
      path: "/admin",
      noIndex: true,
    });
    return { ...head, links: [...head.links, ...convexConnectionLinks()] };
  },
  component: AdminRoute,
});

function AdminRoute() {
  return (
    <ClerkConvexProvider>
      <AdminPage />
    </ClerkConvexProvider>
  );
}
