import { webhooks } from "@polar-sh/sdk/2026-10";
import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { subscriptionSyncData } from "./polarClient";
import * as desktop from "./desktopHttp";
import * as agent from "./agentHttp";
import { latestRelease } from "./desktopRelease";

const http = httpRouter();

// Polar billing webhook. Configure it in Polar with the URL
// https://<convex site>/polar/events and the subscription.* events.
http.route({
  path: "/polar/events",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const secret = process.env.POLAR_WEBHOOK_SECRET;
    if (!secret) {
      console.error("POLAR_WEBHOOK_SECRET is not configured");
      return new Response("Webhook not configured", { status: 500 });
    }

    const rawBody = await request.text();
    let event;
    try {
      event = await webhooks.validateEvent(
        rawBody,
        {
          "webhook-id": request.headers.get("webhook-id") ?? "",
          "webhook-timestamp": request.headers.get("webhook-timestamp") ?? "",
          "webhook-signature": request.headers.get("webhook-signature") ?? "",
        },
        secret,
      );
    } catch (error) {
      if (error instanceof webhooks.PolarWebhookVerificationError) {
        return new Response("Invalid signature", { status: 403 });
      }
      if (error instanceof webhooks.PolarWebhookUnknownTypeError) {
        // Event types this API version doesn't know about: acknowledge them.
        return new Response("Ignored", { status: 202 });
      }
      console.error("Polar webhook rejected", error);
      return new Response("Invalid payload", { status: 400 });
    }

    if (event.type.startsWith("subscription.")) {
      const subscription = (event as Extract<typeof event, { type: "subscription.updated" }>).data;
      await ctx.runMutation(
        internal.billing.syncTeamSubscriptionFromPolar,
        subscriptionSyncData(subscription),
      );
    }

    return new Response("OK", { status: 202 });
  }),
});

http.route({
  path: "/webhooks/mux",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const rawBody = await request.text();
    const signature = request.headers.get("mux-signature") ?? undefined;

    try {
      const result = await ctx.runAction(internal.muxActions.processWebhook, {
        rawBody,
        signature,
      });

      return new Response(result.message, { status: result.status });
    } catch (error) {
      console.error("Mux webhook proxy failed", error);
      return new Response("Webhook processing failed", { status: 500 });
    }
  }),
});

// Health check endpoint
// One anonymous first visit per browser, keyed by channel (visits.ts). Sent
// with navigator.sendBeacon from the same origin, so no CORS headers.
http.route({
  path: "/visit",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const body = (await request.text()).slice(0, 200);
    await ctx.runMutation(internal.visits.record, { key: body });
    return new Response(null, { status: 204 });
  }),
});

http.route({
  path: "/health",
  method: "GET",
  handler: httpAction(async () => {
    return new Response("OK", { status: 200 });
  }),
});

http.route({
  pathPrefix: "/review-media/",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const headers = new Headers({
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    });
    try {
      // Self-hosted Convex serves HTTP actions under a prefix (/http), so
      // match from the route segment rather than the start of the path.
      const pathname = new URL(request.url).pathname;
      const start = pathname.indexOf("/review-media/");
      const media = await ctx.runAction(internal.videoActions.getBucketMedia, {
        path: start >= 0 ? pathname.slice(start) : pathname,
      });
      if (media.location) headers.set("Location", media.location);
      if (media.body) headers.set("Content-Type", "application/vnd.apple.mpegurl");
      return new Response(media.body, { status: media.status, headers });
    } catch {
      return new Response(null, { status: 404, headers });
    }
  }),
});

// Status is verified by polling Coconut's authenticated Jobs API.
http.route({
  path: "/coconut/events",
  method: "POST",
  handler: httpAction(async () => new Response(null, { status: 204 })),
});

// Desktop app sign-in (see desktopHttp.ts).
http.route({ path: "/desktop/link/start", method: "POST", handler: desktop.linkStart });
http.route({ path: "/desktop/link/poll", method: "POST", handler: desktop.linkPoll });
http.route({ path: "/desktop/token", method: "POST", handler: desktop.token });
http.route({ path: "/desktop/logout", method: "POST", handler: desktop.logout });
http.route({ path: "/desktop/jwks.json", method: "GET", handler: desktop.jwks });

// The newest desktop release line, put into /desktop by nginx (desktopRelease.ts).
http.route({ path: "/desktop/latest-release", method: "GET", handler: latestRelease });

// Agent API keys (see agentHttp.ts).
http.route({ path: "/agent/token", method: "POST", handler: agent.token });

// Unsubscribe link in help emails (lifecycleEmails.ts). GET shows a button,
// so link scanners can't unsubscribe anyone; POST unsubscribes, which also
// serves one-click unsubscribe (RFC 8058) from the List-Unsubscribe header.
function unsubscribePage(title: string, body: string, form = "") {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head><body style="margin:0;padding:48px 24px;background:#f0f0e8;color:#1a1a1a;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif"><main style="max-width:480px;margin:0 auto;border:2px solid #1a1a1a;padding:32px"><h1 style="margin:0 0 12px;font-weight:900;letter-spacing:-0.02em">${title}</h1><p style="margin:0 0 20px;line-height:1.5">${body}</p>${form}</main></body></html>`,
    { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

http.route({
  path: "/email/unsubscribe",
  method: "GET",
  handler: httpAction(async (_ctx, request) => {
    const token = new URL(request.url).searchParams.get("token") ?? "";
    const safeToken = token.replace(/[^a-f0-9]/gi, "");
    return unsubscribePage(
      "Stop Cutroom tips?",
      "You'll stop getting emails with tips for getting started. Emails about your account and billing still arrive.",
      `<form method="post" action="?token=${safeToken}"><button type="submit" style="background:#2d5a2d;color:#f0f0e8;border:2px solid #1a1a1a;padding:12px 20px;font-weight:900;font-size:15px;cursor:pointer">Unsubscribe</button></form>`,
    );
  }),
});

http.route({
  path: "/email/unsubscribe",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const token = new URL(request.url).searchParams.get("token") ?? "";
    const done = await ctx.runMutation(internal.activation.optOutByToken, { token });
    return done
      ? unsubscribePage("You're unsubscribed", "You won't get any more Cutroom tips.")
      : unsubscribePage(
          "Link not recognized",
          "This unsubscribe link isn't valid. Reply to any Cutroom email and we'll take you off the list.",
        );
  }),
});

export default http;
