import { createFileRoute } from "@tanstack/react-router";
import { guideHead } from "@/lib/guideSeo";
import ResolveGuide, { RESOLVE_FAQS, RESOLVE_GUIDE } from "./-guide-davinci-resolve";

export const Route = createFileRoute("/guides/frameio-alternative-davinci-resolve")({
  head: () => guideHead({ ...RESOLVE_GUIDE, faqs: RESOLVE_FAQS }),
  component: ResolveGuide,
});
