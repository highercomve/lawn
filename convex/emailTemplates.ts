// Help emails sent to people getting started (lifecycleEmails.ts). Short,
// plain and written like a person: each one names one next step and invites a
// reply. Copy rules: the trial is FREE_TRIAL_DAYS days; 14 days is only the
// money-back guarantee, never a trial.
import type { EmailKind } from "./activationRules";
import {
  TEAM_PLAN_MONTHLY_PRICE_USD,
  TEAM_PLAN_STORAGE_LIMIT_BYTES,
  type TeamPlan,
} from "./billingHelpers";

export type RenderedEmail = { subject: string; text: string; html: string };

export type EmailContext = {
  firstName: string;
  teamName: string;
  appOrigin: string;
  /** Path inside the app for the main button, e.g. /dashboard/acme. */
  teamPath: string;
  unsubscribeUrl: string | null;
  /** The signature line, e.g. "Sergio". */
  signature: string;
  daysLeft?: number;
  /** A free plan: it stops at the end unless they choose one. */
  needsPlan?: boolean;
  /** A trial (no-card or Polar), not an operator's free plan. */
  isTrial?: boolean;
  planEndsAt?: number | null;
};

type Block = { kind: "p"; text: string } | { kind: "list"; items: [string, string][] };

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function render(
  ctx: EmailContext,
  subject: string,
  blocks: Block[],
  button: { label: string; url: string },
): RenderedEmail {
  const greeting = ctx.firstName ? `Hi ${ctx.firstName},` : "Hi,";
  const footer = ctx.unsubscribeUrl
    ? `You're getting this because you signed up for Cutroom. Don't want these tips? Unsubscribe: ${ctx.unsubscribeUrl}`
    : "You're getting this because you signed up for Cutroom.";

  const textBody = blocks
    .map((block) =>
      block.kind === "p"
        ? block.text
        : block.items.map(([title, body], i) => `${i + 1}. ${title} ${body}`).join("\n\n"),
    )
    .join("\n\n");
  const text = `${greeting}\n\n${textBody}\n\n${button.label}: ${button.url}\n\nIf anything gets in the way, just reply to this email. I read every one.\n\n${ctx.signature}\nCutroom, by DevCrowdIT\n\n--\n${footer}\n`;

  const htmlBlocks = blocks
    .map((block) =>
      block.kind === "p"
        ? `<p style="margin:0 0 16px">${escapeHtml(block.text)}</p>`
        : `<ol style="margin:0 0 16px;padding-left:20px">${block.items
            .map(
              ([title, body]) =>
                `<li style="margin:0 0 10px"><strong>${escapeHtml(title)}</strong> ${escapeHtml(body)}</li>`,
            )
            .join("")}</ol>`,
    )
    .join("");
  const unsubscribe = ctx.unsubscribeUrl
    ? ` <a href="${escapeHtml(ctx.unsubscribeUrl)}" style="color:#888">Unsubscribe</a>`
    : "";
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f0f0e8;color:#1a1a1a;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5">
<div style="max-width:560px;margin:0 auto">
<p style="margin:0 0 16px">${escapeHtml(greeting)}</p>
${htmlBlocks}
<p style="margin:24px 0"><a href="${escapeHtml(button.url)}" style="display:inline-block;background:#2d5a2d;color:#f0f0e8;padding:12px 20px;font-weight:900;text-decoration:none;border:2px solid #1a1a1a">${escapeHtml(button.label)}</a></p>
<p style="margin:0 0 16px">If anything gets in the way, just reply to this email. I read every one.</p>
<p style="margin:0 0 32px">${escapeHtml(ctx.signature)}<br><span style="color:#888">Cutroom, by DevCrowdIT</span></p>
<p style="margin:0;border-top:2px solid #1a1a1a;padding-top:12px;font-size:12px;color:#888">You're getting this because you signed up for Cutroom.${unsubscribe}</p>
</div></body></html>`;

  return { subject, text, html };
}

function formatDay(ms: number) {
  return new Date(ms).toLocaleDateString("en-US", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
}

const WHAT_TO_TRY: [string, string][] = [
  [
    "Send a cut to a client.",
    "Create a project, upload a video and click Share. Your client opens the link and comments on the exact frame, without needing an account.",
  ],
  [
    "Get feedback at exact timestamps.",
    'Every comment is pinned to a moment in the video, so "make this faster" always points somewhere.',
  ],
  [
    "Upload the next version.",
    "Add v2 to the same video and mark it Review, Rework or Done, so everyone knows where it stands.",
  ],
];

const PLAN_NAMES: Record<TeamPlan, string> = { basic: "Basic", pro: "Pro", studio: "Studio" };

function storageLabel(bytes: number) {
  const gib = bytes / 1024 ** 3;
  return gib >= 1024 ? `${gib / 1024} TB` : `${gib} GB`;
}

// Prices and storage come from the billing tables, so the emails can't drift.
const PLAN_ITEMS: [string, string][] = (["basic", "pro", "studio"] as const).map((plan) => [
  `${PLAN_NAMES[plan]}, $${TEAM_PLAN_MONTHLY_PRICE_USD[plan]} a month.`,
  `${storageLabel(TEAM_PLAN_STORAGE_LIMIT_BYTES[plan])} of storage${plan === "basic" ? " and unlimited members" : ""}.`,
]);

const REFUND = "If you pay and it isn't for you, you get a full refund within 14 days.";

const KEEPS_WORKING =
  "Nothing is deleted: your projects, videos, comments and review links stay as they are, and your clients can still open their links.";

function desktopItem(appOrigin: string): [string, string] {
  return [
    "Move whole folders with the desktop app.",
    `For large uploads and downloads (footage, exports, project files), get the desktop app for Windows, macOS or Linux: ${appOrigin}/desktop. It also tells you when a client leaves a comment.`,
  ];
}

export function renderLifecycleEmail(kind: EmailKind, ctx: EmailContext): RenderedEmail {
  const teamUrl = `${ctx.appOrigin}${ctx.teamPath}`;
  switch (kind) {
    case "first_upload":
      return render(
        ctx,
        "Upload your first cut to Cutroom",
        [
          {
            kind: "p",
            text: `Your team ${ctx.teamName} is ready for its first video. Create a project, then drag a file onto the page. Any common format works (MP4, MOV, WebM, MKV), and Cutroom prepares it for smooth playback.`,
          },
          {
            kind: "p",
            text: `For big files or whole folders, the desktop app for Windows, macOS and Linux uploads them for you: ${ctx.appOrigin}/desktop`,
          },
        ],
        { label: "Open your team", url: teamUrl },
      );
    case "first_share":
      return render(
        ctx,
        "Send your cut to a client",
        [
          {
            kind: "p",
            text: "Your video is uploaded. The next step is getting feedback on it: open the video, click Share, and send the link to your client.",
          },
          {
            kind: "list",
            items: [
              ["No account needed.", "Your client opens the link and comments right away."],
              [
                "Comments land on the frame.",
                "Each note is pinned to a timestamp, so you know exactly what it refers to.",
              ],
              [
                "You stay in control.",
                "Add a password or an expiry date, and choose whether the client can download.",
              ],
            ],
          },
        ],
        { label: "Open your team", url: teamUrl },
      );
    case "trial_ending": {
      const days = ctx.daysLeft ?? 1;
      const daysText = `${days} ${days === 1 ? "day" : "days"}`;
      const until = ctx.planEndsAt ? `, until ${formatDay(ctx.planEndsAt)}` : "";
      // An operator's free plan isn't a trial: don't call it one.
      // Without a flag: a plan that needs choosing (needsPlan) is a free plan, else a trial.
      const isTrial = ctx.isTrial ?? !ctx.needsPlan;
      const period = isTrial ? "trial" : "free plan";
      const periodLong = isTrial ? "free trial" : "free plan";
      if (ctx.needsPlan) {
        return render(
          ctx,
          `${daysText} left of your Cutroom ${period}`,
          [
            {
              kind: "p",
              text: `Your team ${ctx.teamName} has ${daysText} left of its ${periodLong}${until}. Nothing is charged unless you choose a plan.`,
            },
            {
              kind: "p",
              text: `When it ends, creating projects and uploading stop until you choose a plan. ${KEEPS_WORKING}`,
            },
            { kind: "list", items: PLAN_ITEMS },
            {
              kind: "p",
              text: REFUND,
            },
          ],
          { label: "Choose a plan", url: `${teamUrl}/settings` },
        );
      }
      return render(
        ctx,
        `${daysText} left of your Cutroom ${period}`,
        [
          {
            kind: "p",
            text: `Your team ${ctx.teamName} has ${daysText} left on Cutroom${until}. Here's what's worth trying before then:`,
          },
          { kind: "list", items: [...WHAT_TO_TRY, desktopItem(ctx.appOrigin)] },
        ],
        { label: "Open your team", url: teamUrl },
      );
    }
    case "trial_ended":
      return render(
        ctx,
        "Your Cutroom trial has ended",
        [
          {
            kind: "p",
            text: `The free trial for your team ${ctx.teamName} has ended, and nothing was charged. ${KEEPS_WORKING}`,
          },
          {
            kind: "p",
            text: "To create projects and upload again, choose a plan. Every plan includes the desktop app for Windows, macOS and Linux.",
          },
          { kind: "list", items: PLAN_ITEMS },
          {
            kind: "p",
            text: REFUND,
          },
        ],
        { label: "Choose a plan", url: `${teamUrl}/settings` },
      );
    case "trial_followup":
      return render(
        ctx,
        "What was missing in Cutroom?",
        [
          {
            kind: "p",
            text: "Your Cutroom trial ended a few days ago. If it wasn't the right fit, I'd really like to know why. Just reply to this email, even one line helps.",
          },
          {
            kind: "p",
            text: "And if you didn't get the chance to try it with a client yet, reply and I'll give you more time.",
          },
        ],
        { label: "Choose a plan", url: `${teamUrl}/settings` },
      );
  }
}

export function renderOpenOnComputerEmail(ctx: {
  firstName: string;
  url: string;
  appOrigin: string;
  signature: string;
}): RenderedEmail {
  return render(
    {
      firstName: ctx.firstName,
      teamName: "",
      appOrigin: ctx.appOrigin,
      teamPath: "",
      unsubscribeUrl: null,
      signature: ctx.signature,
    },
    "Your Cutroom link",
    [
      {
        kind: "p",
        text: "Here's the link you asked for. Open it on your computer to upload and review.",
      },
      {
        kind: "p",
        text: `For big files and whole folders there's also the desktop app for Windows, macOS and Linux: ${ctx.appOrigin}/desktop`,
      },
    ],
    { label: "Open Cutroom", url: ctx.url },
  );
}
