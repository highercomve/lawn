import { createFileRoute } from "@tanstack/react-router";
import { seoHead } from "@/lib/seo";
import CompareWipster from "./-compare-wipster";

export const Route = createFileRoute("/compare/wipster")({
  head: () =>
    seoHead({
      title: "cutroom vs Wipster — simpler video review, flat pricing",
      description:
        "Compare cutroom and Wipster. One flat team price vs per-user pricing. Open source, instant playback, unlimited members. The simpler alternative.",
      path: "/compare/wipster",
      ogImage: "/og/compare-wipster.png",
    }),
  component: CompareWipster,
});
