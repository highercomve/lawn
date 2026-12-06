import { createFileRoute } from "@tanstack/react-router";
import { seoHead } from "@/lib/seo";
import FrameioCostCalculator, { FRAMEIO_COST_FAQS } from "./-frameio-cost-calculator";

export const Route = createFileRoute("/tools/frameio-cost-calculator")({
  head: () => {
    const head = seoHead({
      title: "Frame.io cost calculator: price per user and storage",
      description:
        "Work out what Frame.io costs per user for your team size and storage, and compare it with cutroom. Includes the cases where Frame.io is the cheaper choice.",
      path: "/tools/frameio-cost-calculator",
    });

    return {
      ...head,
      scripts: [
        {
          type: "application/ld+json",
          children: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "FAQPage",
            mainEntity: FRAMEIO_COST_FAQS.map((faq) => ({
              "@type": "Question",
              name: faq.q,
              acceptedAnswer: { "@type": "Answer", text: faq.a },
            })),
          }),
        },
      ],
    };
  },
  component: FrameioCostCalculator,
});
