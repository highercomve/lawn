import { seoHead } from "@/lib/seo";

const SITE_URL = "https://cutroom.devcrowd.it";
const PUBLISHER = "DevCrowdIT";

// Shown on every guide as "Updated December 2026" and sent as dateModified.
export const GUIDE_UPDATED_LABEL = "December 2026";
export const GUIDE_UPDATED_ISO = "2026-12-06";

export type GuideFaq = { q: string; a: string };

export type GuideMeta = {
  /** Page title and Article headline. */
  title: string;
  description: string;
  path: string;
  faqs?: ReadonlyArray<GuideFaq>;
};

export function articleJsonLd({ title, description, path }: GuideMeta) {
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: title,
    description,
    mainEntityOfPage: `${SITE_URL}${path}`,
    dateModified: GUIDE_UPDATED_ISO,
    datePublished: GUIDE_UPDATED_ISO,
    author: { "@type": "Organization", name: PUBLISHER },
    publisher: { "@type": "Organization", name: PUBLISHER },
  };
}

export function faqJsonLd(faqs: ReadonlyArray<GuideFaq>) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((faq) => ({
      "@type": "Question",
      name: faq.q,
      acceptedAnswer: { "@type": "Answer", text: faq.a },
    })),
  };
}

/** Route `head` for a guide: SEO tags plus Article JSON-LD, and FAQPage JSON-LD when faqs are given. */
export function guideHead(meta: GuideMeta) {
  const head = seoHead({
    title: meta.title,
    description: meta.description,
    path: meta.path,
    type: "article",
  });
  const documents = [articleJsonLd(meta), ...(meta.faqs?.length ? [faqJsonLd(meta.faqs)] : [])];

  return {
    ...head,
    scripts: documents.map((document) => ({
      type: "application/ld+json",
      children: JSON.stringify(document),
    })),
  };
}
