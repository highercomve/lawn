// Emails that ask clients to review a script or a cut. Clients get these without having an account, so they say
// who is asking and for what, and nothing about signing up.
import type { RenderedEmail } from "./emailTemplates";

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function layout(parts: {
  subject: string;
  heading: string;
  lines: string[];
  quote?: string;
  button: { label: string; url: string };
  footer: string;
}): RenderedEmail {
  const { heading, lines, quote, button, footer } = parts;
  // Names and titles reach the subject; a line break there could add headers.
  const subject = parts.subject.replace(/\s+/g, " ").slice(0, 180);
  const text = [
    heading,
    ...lines,
    ...(quote ? [`"${quote}"`] : []),
    `${button.label}: ${button.url}`,
    "--",
    footer,
  ].join("\n\n");
  const paragraphs = lines
    .map((line) => `<p style="margin:0 0 16px">${escapeHtml(line)}</p>`)
    .join("");
  const quoted = quote
    ? `<p style="margin:0 0 16px;padding:12px 16px;border-left:4px solid #2d5a2d;background:#e8e8e0;white-space:pre-wrap">${escapeHtml(quote)}</p>`
    : "";
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f0f0e8;color:#1a1a1a;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5">
<div style="max-width:560px;margin:0 auto">
<p style="margin:0 0 28px;font-size:20px;font-weight:900;letter-spacing:-1px">cut<span style="color:#7cb87c">|</span>room.</p>
<div style="border:2px solid #1a1a1a;padding:28px;background:#ffffff">
<h1 style="margin:0 0 16px;font-size:24px;line-height:1.2;font-weight:900">${escapeHtml(heading)}</h1>
${paragraphs}${quoted}
<p style="margin:24px 0 0"><a href="${escapeHtml(button.url)}" style="display:inline-block;background:#2d5a2d;color:#f0f0e8;padding:14px 24px;font-weight:900;text-decoration:none;border:2px solid #1a1a1a">${escapeHtml(button.label)}</a></p>
</div>
<p style="margin:20px 0 0;color:#666;font-size:13px">${escapeHtml(footer)}</p>
</div></body></html>`;
  return { subject, text, html };
}

export function reviewRequestEmail(args: {
  senderName: string;
  title: string;
  versionNumber: number;
  message: string | null;
  url: string;
}) {
  const { senderName, title, versionNumber } = args;
  const isNew = versionNumber === 1;
  return layout({
    subject: isNew
      ? `${senderName} sent you a script: ${title}`
      : `New version of ${title} from ${senderName}`,
    heading: isNew ? `${title} is ready for you` : `${title}, version ${versionNumber}`,
    lines: [
      isNew
        ? `${senderName} would like you to read this script, leave notes and say if it's good to go.`
        : `${senderName} updated the script. The changes are marked, so you can see what's different.`,
    ],
    quote: args.message ?? undefined,
    button: { label: isNew ? "Read the script" : "See what changed", url: args.url },
    footer:
      "No account needed. This link is yours: anyone who has it can answer in your name, so please don't forward it.",
  });
}

export function decisionEmail(args: {
  reviewerName: string;
  title: string;
  versionNumber: number;
  outcome: "approved" | "changes_requested";
  note: string | null;
  url: string;
  kind?: "script" | "video";
}) {
  const approved = args.outcome === "approved";
  const what = `${args.title}, version ${args.versionNumber}`;
  const kind = args.kind ?? "script";
  return layout({
    subject: approved
      ? `${args.reviewerName} approved ${args.title}`
      : `${args.reviewerName} asked for changes to ${args.title}`,
    heading: approved ? "Approved" : "Changes requested",
    lines: [`${args.reviewerName} ${approved ? "approved" : "asked for changes to"} ${what}.`],
    quote: args.note ?? undefined,
    button: { label: `Open the ${kind}`, url: args.url },
    footer: `You're getting this because you sent this ${kind} for review.`,
  });
}

export function cutReviewEmail(args: {
  senderName: string;
  title: string;
  versionNumber: number;
  message: string | null;
  url: string;
}) {
  const { senderName, title, versionNumber } = args;
  const isNew = versionNumber === 1;
  return layout({
    subject: isNew
      ? `${senderName} sent you a video: ${title}`
      : `New version of ${title} from ${senderName}`,
    heading: isNew ? `${title} is ready to watch` : `${title}, version ${versionNumber}`,
    lines: [
      `${senderName} would like you to watch this ${isNew ? "video" : "new version"}, leave notes on any moment and say if it's good to go.`,
    ],
    quote: args.message ?? undefined,
    button: { label: "Watch the video", url: args.url },
    footer:
      "No account needed. This link is yours: anyone who has it can answer in your name, so please don't forward it.",
  });
}
