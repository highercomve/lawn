// Sends email through Resend (https://resend.com/docs/api-reference/emails/send-email).
// Configured by environment variables on the Convex deployment:
//   RESEND_API_KEY   the API key
//   EMAIL_FROM       e.g. "Cutroom Support <support@devcrowd.it>" (a verified domain)
//   EMAIL_REPLY_TO   optional, where replies go
//   EMAIL_SIGNATURE  optional, the name that signs help emails (default "The Cutroom team")
//   APP_ORIGIN       optional, e.g. https://cutroom.devcrowd.it
import type { RenderedEmail } from "./emailTemplates";

export function emailConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
}

export function appOrigin() {
  const origin =
    process.env.APP_ORIGIN ?? process.env.DESKTOP_APP_ORIGIN ?? "https://cutroom.devcrowd.it";
  return origin.replace(/\/$/, "");
}

export function emailSignature() {
  return process.env.EMAIL_SIGNATURE?.trim() || "The Cutroom team";
}

export type SendResult =
  { ok: true; id: string; error?: undefined } | { ok: false; id?: undefined; error: string };

export async function sendEmail(args: {
  to: string;
  email: RenderedEmail;
  unsubscribeUrl?: string | null;
  /** Where replies go, instead of the support address. */
  replyTo?: string;
  signal?: AbortSignal;
}): Promise<SendResult> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) return { ok: false, error: "Email isn't configured." };

  const headers: Record<string, string> = {};
  if (args.unsubscribeUrl) {
    // One-click unsubscribe (RFC 8058), which Gmail and Yahoo expect.
    headers["List-Unsubscribe"] = `<${args.unsubscribeUrl}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    signal: args.signal,
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [args.to],
      reply_to: args.replyTo || process.env.EMAIL_REPLY_TO || undefined,
      subject: args.email.subject,
      text: args.email.text,
      html: args.email.html,
      headers,
    }),
  });
  const body = (await response.json().catch(() => ({}))) as { id?: string; message?: string };
  if (!response.ok || !body.id) {
    return { ok: false, error: `Resend ${response.status}: ${body.message ?? "no message"}` };
  }
  return { ok: true, id: body.id };
}
