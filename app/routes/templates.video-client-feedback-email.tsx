import { createFileRoute } from "@tanstack/react-router";
import { seoHead } from "@/lib/seo";
import FeedbackEmailTemplates, { FEEDBACK_EMAIL_FAQS } from "./-template-feedback-email";

export const Route = createFileRoute("/templates/video-client-feedback-email")({
  head: () => {
    const head = seoHead({
      title: "Client feedback email templates for video editors",
      description:
        "Copy-paste email templates for video editors: send a first cut, chase late feedback, ask for specific notes, handle out-of-scope changes and get final approval.",
      path: "/templates/video-client-feedback-email",
    });

    return {
      ...head,
      scripts: [
        {
          type: "application/ld+json",
          children: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "FAQPage",
            mainEntity: FEEDBACK_EMAIL_FAQS.map((faq) => ({
              "@type": "Question",
              name: faq.q,
              acceptedAnswer: { "@type": "Answer", text: faq.a },
            })),
          }),
        },
      ],
    };
  },
  component: FeedbackEmailTemplates,
});
