import { createFileRoute } from "@tanstack/react-router";
import { guideHead } from "@/lib/guideSeo";
import SendVideoGuide, { SEND_VIDEO_FAQS, SEND_VIDEO_GUIDE } from "./-guide-send-video";

export const Route = createFileRoute("/guides/send-video-to-client-for-review")({
  head: () => guideHead({ ...SEND_VIDEO_GUIDE, faqs: SEND_VIDEO_FAQS }),
  component: SendVideoGuide,
});
