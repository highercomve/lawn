import { createFileRoute } from "@tanstack/react-router";
import { seoHead } from "@/lib/seo";
import CompareVimeoReview from "./-compare-vimeo-review";

export const Route = createFileRoute("/compare/vimeo-review")({
  head: () =>
    seoHead({
      title: "Vimeo review links for client work: a cutroom comparison",
      description:
        "Vimeo can move accounts used for client work to its Studio plan, reported at $400/month. If you only use Vimeo to send cuts to clients, cutroom does that part from $9/month for the whole team.",
      path: "/compare/vimeo-review",
      ogImage: "/og/compare-vimeo-review.png",
    }),
  component: CompareVimeoReview,
});
