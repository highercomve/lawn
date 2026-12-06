import test from "node:test";
import assert from "node:assert/strict";
import { GUIDE_UPDATED_ISO, guideHead } from "@/lib/guideSeo";

const meta = {
  title: "A guide",
  description: "About a thing.",
  path: "/guides/a-guide",
};

test("guideHead adds Article JSON-LD and the canonical url", () => {
  const head = guideHead(meta);
  assert.equal(head.scripts.length, 1);
  const article = JSON.parse(head.scripts[0].children);
  assert.equal(article["@type"], "Article");
  assert.equal(article.headline, "A guide");
  assert.equal(article.dateModified, GUIDE_UPDATED_ISO);
  assert.equal(article.mainEntityOfPage, "https://cutroom.devcrowd.it/guides/a-guide");
  assert.deepEqual(head.links, [
    { rel: "canonical", href: "https://cutroom.devcrowd.it/guides/a-guide" },
  ]);
});

test("guideHead adds FAQPage JSON-LD when faqs are given", () => {
  const head = guideHead({ ...meta, faqs: [{ q: "Why?", a: "Because." }] });
  assert.equal(head.scripts.length, 2);
  const faq = JSON.parse(head.scripts[1].children);
  assert.equal(faq["@type"], "FAQPage");
  assert.deepEqual(faq.mainEntity[0], {
    "@type": "Question",
    name: "Why?",
    acceptedAnswer: { "@type": "Answer", text: "Because." },
  });
});
