import { createFileRoute } from "@tanstack/react-router";
import { seoHead } from "@/lib/seo";
import CompareFrameio from "./-compare-frameio";

export const Route = createFileRoute("/compare/frameio")({
  head: () =>
    seoHead({
      title: "cutroom vs Frame.io — a flat-price Frame.io alternative",
      description:
        "Compare cutroom and Frame.io: one flat team price from $9/month vs $15 per member. Unlimited members, frame-accurate comments, reviewers need no account.",
      path: "/compare/frameio",
      ogImage: "/og/compare-frameio.png",
    }),
  component: CompareFrameio,
});
