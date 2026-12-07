import { createFileRoute } from "@tanstack/react-router";
import { seoHead } from "@/lib/seo";
import DesktopPage from "./-desktop";

// desktop.index, not desktop.tsx: a desktop.tsx would become the layout of
// /desktop/link.
export const Route = createFileRoute("/desktop/")({
  head: () =>
    seoHead({
      title: "cutroom desktop app (preview) for Windows, macOS and Linux",
      description:
        "Download the cutroom desktop app: your comment inbox and project drives in the tray, with a notification when someone leaves a note. Windows, macOS and Linux.",
      path: "/desktop",
    }),
  component: DesktopPage,
});
