import { createFileRoute } from "@tanstack/react-router";
import { seoHead } from "@/lib/seo";
import PricingPage from "./-pricing";

export const Route = createFileRoute("/pricing")({
  head: () =>
    seoHead({
      title: "Pricing — one flat price for the whole team",
      description:
        "cutroom pricing is simple: Basic $9/month (500 GB), Pro $25/month (2 TB), Studio $99/month (10 TB). Unlimited members on every plan. No per-user fees.",
      path: "/pricing",
      ogImage: "/og/pricing.png",
    }),
  component: PricingPage,
});
