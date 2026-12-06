import { createFileRoute } from "@tanstack/react-router";
import { seoHead } from "@/lib/seo";
import RevisionRoundsTool, { REVISION_ROUNDS_FAQS } from "./-tool-revision-rounds";

export const Route = createFileRoute("/tools/video-revision-rounds")({
  head: () => {
    const head = seoHead({
      title: "Video revision rounds clause generator",
      description:
        "Generate a plain-English revisions clause, a client kickoff email and a one-line quote summary for your video editing contract. Free, no sign-up.",
      path: "/tools/video-revision-rounds",
    });

    return {
      ...head,
      scripts: [
        {
          type: "application/ld+json",
          children: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "FAQPage",
            mainEntity: REVISION_ROUNDS_FAQS.map((faq) => ({
              "@type": "Question",
              name: faq.q,
              acceptedAnswer: { "@type": "Answer", text: faq.a },
            })),
          }),
        },
      ],
    };
  },
  component: RevisionRoundsTool,
});
