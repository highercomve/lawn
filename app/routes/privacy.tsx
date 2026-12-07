import { createFileRoute } from "@tanstack/react-router";
import { seoHead } from "@/lib/seo";
import PrivacyPage from "./-privacy";

export const Route = createFileRoute("/privacy")({
  head: () =>
    seoHead({
      title: "Privacy policy",
      description:
        "What cutroom collects, why, which services handle it, and how to have it deleted. No selling data, no ads, no tracking.",
      path: "/privacy",
    }),
  component: PrivacyPage,
});
