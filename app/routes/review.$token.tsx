import { createFileRoute } from "@tanstack/react-router";
import { ConvexProvider } from "convex/react";
import { convex } from "@/lib/convexClient";
import { convexConnectionLinks, seoHead } from "@/lib/seo";
import ReviewPage from "./-review";

export const Route = createFileRoute("/review/$token")({
  head: () => {
    const head = seoHead({
      title: "Script for you to review",
      description: "Read this script, leave notes and answer on cutroom.",
      path: "/review",
      noIndex: true,
    });
    return {
      ...head,
      // The address is the reviewer's key: never pass it on to other sites.
      meta: [...head.meta, { name: "referrer", content: "no-referrer" }],
      links: [...head.links, ...convexConnectionLinks()],
    };
  },
  component: ReviewRoute,
});

// No sign-in here: the link is enough, so the account provider isn't loaded.
function ReviewRoute() {
  const { token } = Route.useParams();
  return (
    <ConvexProvider client={convex}>
      <ReviewPage key={token} token={token} />
    </ConvexProvider>
  );
}
