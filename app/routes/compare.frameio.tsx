import { createFileRoute } from "@tanstack/react-router";
import { seoHead } from "@/lib/seo";
import CompareFrameio from "./-compare-frameio";

export const Route = createFileRoute("/compare/frameio")({
  head: () =>
    seoHead({
      title: "cutroom vs Frame.io — the cheaper, faster alternative",
      description:
        "Compare cutroom and Frame.io. One flat price for the whole team vs per-member billing. Unlimited members, instant playback, open source. See why teams are switching.",
      path: "/compare/frameio",
      ogImage: "/og/compare-frameio.png",
    }),
  component: CompareFrameio,
});
