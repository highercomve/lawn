import { createFileRoute } from "@tanstack/react-router";
import { seoHead } from "@/lib/seo";
import ForAgencies from "./-for-agencies";

export const Route = createFileRoute("/for/agencies")({
  head: () =>
    seoHead({
      title: "Video review for agencies — stop paying per seat",
      description:
        "Video review built for agencies. Unlimited members from $9/month. No per-user pricing, and clients review without an account.",
      path: "/for/agencies",
      ogImage: "/og/for-agencies.png",
    }),
  component: ForAgencies,
});
