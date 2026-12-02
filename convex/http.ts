import { webhooks } from "@polar-sh/sdk/2026-10";
import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { subscriptionSyncData } from "./polarClient";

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
http.route({
  path: "/health",
  method: "GET",
  handler: httpAction(async () => {
    return new Response("OK", { status: 200 });
  }),
});

export default http;
