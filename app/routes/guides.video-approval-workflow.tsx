import { createFileRoute } from "@tanstack/react-router";
import { guideHead } from "@/lib/guideSeo";
import VideoApprovalWorkflowGuide, {
  VIDEO_APPROVAL_FAQS,
  VIDEO_APPROVAL_GUIDE,
} from "./-guide-video-approval-workflow";

export const Route = createFileRoute("/guides/video-approval-workflow")({
  head: () => guideHead({ ...VIDEO_APPROVAL_GUIDE, faqs: VIDEO_APPROVAL_FAQS }),
  component: VideoApprovalWorkflowGuide,
});
