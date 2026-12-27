import { useCallback, useEffect, useRef, useState } from "react";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { copyTextToClipboard } from "@/lib/clipboard";
import { createRequestEpoch } from "@/lib/requestEpoch";
import { videoPath } from "@/lib/routes";
import { getShareAction, type ShareableVideo } from "@/lib/shareAction";
import { cn } from "@/lib/utils";

type ShareToastState = {
  tone: "success" | "error";
  message: string;
  url?: string;
};

/**
 * The Share action of the project page: a public video's link is copied right
 * away; a private one needs a restricted link, so the share dialog opens.
 */
export function useProjectSharing({
  teamSlug,
  projectId,
  canManageSharing,
}: {
  teamSlug: string;
  projectId: Id<"projects">;
  canManageSharing: boolean;
}) {
  const [dialog, setDialog] = useState<{ videoId: Id<"videos">; open: boolean } | null>(null);
  const [shareToast, setShareToast] = useState<ShareToastState | null>(null);
  const shareToastTimeoutRef = useRef<number | null>(null);
  const shareRequestEpochRef = useRef(createRequestEpoch());
  const sharePendingRef = useRef(false);
  const [sharePending, setSharePending] = useState(false);

  useEffect(
    () => () => {
      shareRequestEpochRef.current.invalidate();
      if (shareToastTimeoutRef.current !== null) {
        window.clearTimeout(shareToastTimeoutRef.current);
      }
    },
    [],
  );

  const dismissShareToast = useCallback(() => setShareToast(null), []);

  const showShareToast = useCallback((toast: ShareToastState, autoDismiss: boolean) => {
    setShareToast(toast);
    if (shareToastTimeoutRef.current !== null) {
      window.clearTimeout(shareToastTimeoutRef.current);
      shareToastTimeoutRef.current = null;
    }
    if (autoDismiss) {
      shareToastTimeoutRef.current = window.setTimeout(() => {
        setShareToast(null);
        shareToastTimeoutRef.current = null;
      }, 2400);
    }
  }, []);

  const shareVideo = useCallback(
    async (video: ShareableVideo) => {
      if (sharePendingRef.current) return;
      const action = getShareAction(video, canManageSharing);
      if (action.kind === "open-dialog") {
        setDialog({ videoId: video._id, open: true });
        return;
      }

      sharePendingRef.current = true;
      setSharePending(true);
      setShareToast(null);
      const requestEpoch = shareRequestEpochRef.current.next();
      const path =
        action.kind === "copy-public" ? action.path : videoPath(teamSlug, projectId, video._id);
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      const url = `${origin}${path}`;

      try {
        const copied = await copyTextToClipboard(url);
        if (!shareRequestEpochRef.current.isCurrent(requestEpoch)) return;
        sharePendingRef.current = false;
        setSharePending(false);
        if (!copied) {
          showShareToast({ tone: "error", message: "Could not copy link", url }, false);
          return;
        }
        showShareToast(
          {
            tone: "success",
            message:
              action.kind === "copy-public" ? "Share link copied" : "Private dashboard link copied",
          },
          true,
        );
      } catch {
        if (!shareRequestEpochRef.current.isCurrent(requestEpoch)) return;
        sharePendingRef.current = false;
        setSharePending(false);
        showShareToast({ tone: "error", message: "Could not copy link", url }, false);
      }
    },
    [canManageSharing, projectId, showShareToast, teamSlug],
  );

  return {
    shareVideo,
    sharePending,
    shareToast,
    dismissShareToast,
    shareDialog: dialog && {
      ...dialog,
      onOpenChange: (open: boolean) => setDialog({ ...dialog, open }),
    },
  };
}

export function ShareToast({
  toast: shareToast,
  onDismiss,
}: {
  toast: ShareToastState;
  onDismiss: () => void;
}) {
  return (
    <div className="fixed top-4 right-4 z-50 w-[min(28rem,calc(100vw-2rem))]">
      <div
        role={shareToast.tone === "error" ? "alert" : "status"}
        aria-live={shareToast.tone === "error" ? "assertive" : "polite"}
        className={cn(
          "border-2 px-3 py-2 text-sm font-bold shadow-[4px_4px_0px_0px_var(--shadow-color)]",
          shareToast.tone === "success"
            ? "border-[#1a1a1a] bg-[#f0f0e8] text-[#1a1a1a]"
            : "border-[#dc2626] bg-[#fef2f2] text-[#dc2626]",
        )}
      >
        <p>{shareToast.message}</p>
        {shareToast.url ? (
          <div className="mt-2 space-y-2">
            <Input
              aria-label="Link to copy manually"
              className="bg-white font-mono text-xs font-normal"
              readOnly
              value={shareToast.url}
              onFocus={(event) => event.currentTarget.select()}
              onClick={(event) => event.currentTarget.select()}
            />
            <Button size="sm" variant="outline" onClick={onDismiss}>
              Dismiss
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
