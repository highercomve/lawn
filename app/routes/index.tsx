import { createFileRoute } from "@tanstack/react-router";
import { homeLanguageLinks, seoHead } from "@/lib/seo";
import Homepage from "./-home";

export const Route = createFileRoute("/")({
  head: () => {
    const head = seoHead({
      title: "cutroom — video review for creative teams",
      description:
        "Video review and collaboration for creative teams. Frame-accurate comments, unlimited members, one flat team price from $9/month. Clients review without an account.",
      path: "/",
      ogImage: "/og/home.png",
    });

    return {
      ...head,
      links: [
        ...head.links,
        ...homeLanguageLinks,
        {
          rel: "preload",
          href: "/hero-bg.avif",
          as: "image",
          type: "image/avif",
          fetchPriority: "high" as const,
        },
      ],
    };
  },
  component: Homepage,
});
