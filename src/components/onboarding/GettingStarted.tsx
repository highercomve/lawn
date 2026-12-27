import { useMutation, useQuery } from "convex/react";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Check, X } from "lucide-react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { projectPath, teamSettingsPath } from "@/lib/routes";
import { deviceKind } from "@/lib/signupSource";
import { cn } from "@/lib/utils";

type Role = "owner" | "admin" | "member" | "viewer";

function dismissKey(teamId: string) {
  return `cutroom-getting-started-dismissed:${teamId}`;
}

function formatDay(ms: number) {
  return new Date(ms).toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

type Step = {
  title: string;
  detail: string;
  done: boolean;
  /** Show the detail even once the step is done (e.g. when a free plan ends). */
  keepDetail?: boolean;
  action?: { label: string } & ({ to: string } | { onClick: () => void });
};

/**
 * The getting-started checklist on a team's home page. It shows the next step
 * until the team has its first client comment, and can be dismissed.
 */
export function GettingStarted({
  teamId,
  teamSlug,
  role,
  onCreateProject,
}: {
  teamId: Id<"teams">;
  teamSlug: string;
  role: Role;
  onCreateProject: () => void;
}) {
  const status = useQuery(api.activation.checklist, { teamId });
  const emailMeLink = useMutation(api.activation.emailMeLink);
  const [dismissed, setDismissed] = useState(true);
  const [isMobile, setIsMobile] = useState(false);
  const [linkState, setLinkState] = useState<"idle" | "sending" | "sent" | "copied">("idle");

  useEffect(() => {
    setIsMobile(deviceKind(navigator.userAgent) === "mobile");
    try {
      setDismissed(localStorage.getItem(dismissKey(teamId)) === "1");
    } catch {
      setDismissed(false);
    }
  }, [teamId]);

  if (!status || dismissed || role === "viewer") return null;
  if (status.hasClientComment) return null;

  const canBill = role === "owner";
  const firstProject = status.firstProjectId ? projectPath(teamSlug, status.firstProjectId) : null;

  const steps: Step[] = [
    {
      title: status.hasPlan ? "Your plan is on" : "Choose a plan",
      detail: planStepDetail(status, canBill),
      done: status.hasPlan,
      keepDetail: status.hasPlan && status.planEndsAt !== null,
      action: canBill ? { label: "Go to Billing", to: teamSettingsPath(teamSlug) } : undefined,
    },
    {
      title: "Create a project",
      detail: "A project holds the cuts, versions and files for one job.",
      done: status.hasProject,
      action: status.hasPlan ? { label: "Create project", onClick: onCreateProject } : undefined,
    },
    {
      title: "Upload a cut",
      detail: "Drag a video file onto the project. MP4, MOV, WebM and MKV all work.",
      done: status.hasUpload,
      action: firstProject ? { label: "Open project", to: firstProject } : undefined,
    },
    {
      title: "Send it to a client",
      detail:
        "Open the video, click Share and create a link. Your client comments on the frame, without an account.",
      done: status.hasShare,
      action: firstProject ? { label: "Open project", to: firstProject } : undefined,
    },
    {
      title: "Get your first client comment",
      detail: "Comments show up on the timeline at the exact moment, and you get notified.",
      done: status.hasClientComment,
    },
  ];
  const nextIndex = steps.findIndex((step) => !step.done);
  const doneCount = steps.filter((step) => step.done).length;

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(dismissKey(teamId), "1");
    } catch {
      // Storage blocked: it comes back next visit.
    }
  };

  const sendLink = async () => {
    const path = `/dashboard/${teamSlug}`;
    if (status.canEmailLink) {
      setLinkState("sending");
      const result = await emailMeLink({ path }).catch(() => ({ queued: false }));
      if (result.queued) {
        setLinkState("sent");
        return;
      }
    }
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${path}`);
      setLinkState("copied");
    } catch {
      setLinkState("idle");
    }
  };

  return (
    <section
      aria-labelledby="getting-started-title"
      className="mb-6 border-2 border-[#1a1a1a] bg-[#f0f0e8]"
    >
      <div className="flex items-start justify-between gap-4 border-b-2 border-[#1a1a1a] px-5 py-4">
        <div>
          <h2
            id="getting-started-title"
            className="text-xl font-black tracking-tight text-[#1a1a1a]"
          >
            Getting started
          </h2>
          <p className="mt-0.5 font-mono text-xs text-[#888]">
            {doneCount} of {steps.length} done
          </p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          className="p-1 text-[#888] hover:bg-[#1a1a1a] hover:text-[#f0f0e8]"
          aria-label="Hide getting started"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {isMobile && !status.hasUpload && (
        <div className="flex flex-col gap-3 border-b-2 border-[#1a1a1a] bg-[#1a1a1a] px-5 py-4 text-[#f0f0e8] sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm">
            Uploading and reviewing is easier on a computer. Send yourself a link to pick up there.
          </p>
          <button
            type="button"
            onClick={sendLink}
            disabled={linkState === "sending"}
            className="shrink-0 border-2 border-[#f0f0e8] bg-[#2d5a2d] px-3 py-2 text-xs font-black tracking-wider uppercase hover:bg-[#3a6a3a] disabled:opacity-60"
          >
            {linkState === "sent"
              ? "Sent, check your email"
              : linkState === "copied"
                ? "Link copied"
                : status.canEmailLink
                  ? "Email me a link"
                  : "Copy link"}
          </button>
        </div>
      )}

      <ol>
        {steps.map((step, index) => {
          const isNext = index === nextIndex;
          return (
            <li
              key={step.title}
              className={cn(
                "flex items-start gap-4 border-b border-[#ccc] px-5 py-3 last:border-b-0",
                isNext && "bg-[#e8e8e0]",
              )}
            >
              <span
                className={cn(
                  "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center border-2 font-mono text-xs font-bold",
                  step.done
                    ? "border-[#2d5a2d] bg-[#2d5a2d] text-[#f0f0e8]"
                    : "border-[#1a1a1a] text-[#1a1a1a]",
                )}
                aria-hidden
              >
                {step.done ? <Check className="h-3.5 w-3.5" /> : index + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p
                  className={cn(
                    "font-bold text-[#1a1a1a]",
                    step.done && "text-[#888] line-through decoration-2",
                  )}
                >
                  {step.title}
                  <span className="sr-only">{step.done ? " (done)" : ""}</span>
                </p>
                {(isNext || !step.done || step.keepDetail) && (
                  <p className="text-sm text-[#888]">{step.detail}</p>
                )}
              </div>
              {isNext && step.action && <StepAction action={step.action} />}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function StepAction({ action }: { action: NonNullable<Step["action"]> }) {
  const className =
    "shrink-0 self-center border-2 border-[#1a1a1a] bg-[#2d5a2d] px-3 py-1.5 text-xs font-black tracking-wider whitespace-nowrap text-[#f0f0e8] uppercase hover:bg-[#3a6a3a]";
  if ("to" in action) {
    return (
      <Link to={action.to} className={className}>
        {action.label}
      </Link>
    );
  }
  return (
    <button type="button" onClick={action.onClick} className={className}>
      {action.label}
    </button>
  );
}

/** What the plan step says: when a free plan ends, or what to do without one. */
function planStepDetail(
  status: { hasPlan: boolean; planEndsAt: number | null; planIsFree: boolean },
  canBill: boolean,
): string {
  if (!status.hasPlan) {
    return canBill
      ? "Projects and uploads need a plan. Choose one in Billing."
      : "Projects and uploads need a plan. Ask the team owner to choose one in Billing.";
  }
  if (status.planEndsAt === null) return "Your plan is active.";
  if (!status.planIsFree) return `Your trial runs until ${formatDay(status.planEndsAt)}.`;
  const next = canBill
    ? "Choose a plan in Billing any time before then."
    : "The team owner can choose a plan in Billing.";
  return `Free until ${formatDay(status.planEndsAt)}, no card needed. ${next}`;
}
