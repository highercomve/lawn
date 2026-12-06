import { createFileRoute } from "@tanstack/react-router";
import { ClerkConvexProvider } from "@/lib/convex";
import { convexConnectionLinks, seoHead } from "@/lib/seo";
import DesktopLinkPage from "./-desktop-link";

export const Route = createFileRoute("/desktop/link")({
  validateSearch: (search: Record<string, unknown>) => ({
    code: typeof search.code === "string" ? search.code : undefined,
  }),
  head: () => {
    const head = seoHead({
      title: "Connect the desktop app",
      description: "Approve the cutroom desktop app for your account.",
      path: "/desktop/link",
      noIndex: true,
    });
    return { ...head, links: [...head.links, ...convexConnectionLinks()] };
  },
  component: DesktopLinkRoute,
});

function DesktopLinkRoute() {
  return (
    <ClerkConvexProvider>
      <DesktopLinkPage />
    </ClerkConvexProvider>
  );
}
