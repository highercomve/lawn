import { createFileRoute } from "@tanstack/react-router";
import { seoHead } from "@/lib/seo";
import CompareWipster from "./-compare-wipster";

export const Route = createFileRoute("/compare/wipster")({
  head: () =>
    seoHead({
      title: "cutroom vs Wipster — simpler video review, flat pricing",
      description:
        "Compare cutroom and Wipster: one flat team price from $9/month vs per-user pricing. Unlimited members, frame-accurate comments, reviewers need no account.",
      path: "/compare/wipster",
      ogImage: "/og/compare-wipster.png",
    }),
  component: CompareWipster,
});
