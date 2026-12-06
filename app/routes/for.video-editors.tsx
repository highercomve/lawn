import { createFileRoute } from "@tanstack/react-router";
import { seoHead } from "@/lib/seo";
import ForVideoEditors from "./-for-video-editors";

export const Route = createFileRoute("/for/video-editors")({
  head: () =>
    seoHead({
      title: "Video review for editors — frame-accurate feedback",
      description:
        "Video review built for editors. Frame-accurate comments, no account required for reviewers, and a drive for each project. One flat team price from $9/month.",
      path: "/for/video-editors",
      ogImage: "/og/for-editors.png",
    }),
  component: ForVideoEditors,
});
