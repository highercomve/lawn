import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Config } from "./config";
import type { ConvexClient } from "./convex";
import { AuthError, UpstreamError } from "./errors";
import type { FrameExtractor } from "./frames";
import type { RateLimiter } from "./ratelimit";
import { createMcpServer } from "./server";
import { hashKey, type TokenCache } from "./tokens";

// What apiKeys.create issues: the prefix and 32 random bytes in base64url.
const KEY_PATTERN = /^cr_live_[A-Za-z0-9_-]{43}$/;

export type HandlerDeps = {
  config: Config;
  convex: ConvexClient;
  tokens: TokenCache;
  frames: FrameExtractor;
  /** Requests per API key that signed in. */
  limiter: RateLimiter;
  /** Rejected keys per client address, so guessing keys doesn't reach cutroom. */
  signInFailures: RateLimiter;
  log?: (entry: Record<string, unknown>) => void;
};

function json(body: unknown, status: number, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

/** The public origin: configured, else what the reverse proxy forwarded, else the request's. */
function publicOrigin(request: Request, config: Config) {
  if (config.publicUrl) return config.publicUrl;
  const url = new URL(request.url);
  const host = request.headers.get("x-forwarded-host") ?? url.host;
  const proto = request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  // Forwarded headers end up in a quoted header value and in the help text.
  const forwarded = `${proto}://${host}`;
  return URL.canParse(forwarded) && /^https?:$/.test(new URL(forwarded).protocol)
    ? new URL(forwarded).origin
    : url.origin;
}

/** The address the reverse proxy saw: Caddy appends it last, after anything the client sent. */
function clientAddress(request: Request) {
  return request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || "unknown";
}

function rateLimited(wait: number) {
  return json({ error: "rate_limited", message: `Too many requests. Retry in ${wait}s.` }, 429, {
    "Retry-After": String(wait),
  });
}

function helpText(origin: string) {
  return `cutroom MCP server

This is an MCP endpoint (Streamable HTTP, POST ${origin}/mcp). It lets AI agents
read review notes on your cutroom videos and look at the frames they point at.

1. In cutroom, open Settings > API keys and create a key.
2. Connect Claude Code:

   claude mcp add --transport http cutroom ${origin}/mcp \\
     --header "Authorization: Bearer cr_live_..."

Any MCP client that can send a bearer token works the same way.
`;
}

function unauthorized(request: Request, config: Config, message: string, invalidToken: boolean) {
  const docs = `${publicOrigin(request, config)}/mcp`;
  const challenge = [
    'Bearer realm="cutroom"',
    ...(invalidToken ? ['error="invalid_token"'] : []),
    `error_description="${message.replace(/"/g, "'")}"`,
    `docs="${docs}"`,
  ].join(", ");
  return json({ error: "unauthorized", message, docs }, 401, { "WWW-Authenticate": challenge });
}

function bearerKey(request: Request) {
  const header = request.headers.get("authorization");
  const match = header ? /^Bearer\s+(\S+)\s*$/i.exec(header) : null;
  return match?.[1];
}

export function createHandler(deps: HandlerDeps) {
  const { config, convex, tokens, frames, limiter, signInFailures } = deps;
  const log = deps.log ?? ((entry) => console.log(JSON.stringify(entry)));

  async function mcp(request: Request): Promise<Response> {
    if (request.method === "GET") {
      // Stateless server: there is no stream to open. Browsers get the help text.
      if (request.headers.get("accept")?.includes("text/event-stream")) {
        return json({ error: "This server is stateless; use POST." }, 405, { Allow: "POST" });
      }
      return new Response(helpText(publicOrigin(request, config)), {
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    if (request.method !== "POST") {
      return json({ error: "Use POST." }, 405, { Allow: "POST, GET" });
    }

    const apiKey = bearerKey(request);
    if (!apiKey) {
      return unauthorized(
        request,
        config,
        "Send a cutroom API key as a Bearer token. Create one in Settings > API keys.",
        false,
      );
    }
    if (!KEY_PATTERN.test(apiKey)) {
      return unauthorized(
        request,
        config,
        "That isn't a cutroom API key (cr_live_ and 43 more characters).",
        true,
      );
    }

    const address = clientAddress(request);
    // A new key counts as a failure until it has signed in, so a burst of
    // guesses can't get past the limit. Keys that signed in before go through:
    // an office shares one address, and one bad key must not stop the others.
    const isNewKey = !(await tokens.hasSignedIn(apiKey));
    if (isNewKey) {
      const blocked = signInFailures.take(address);
      if (blocked > 0) return rateLimited(blocked);
    }

    // Sign in now, so a bad or revoked key is a 401 instead of a failing tool.
    try {
      await tokens.get(apiKey);
      if (isNewKey) signInFailures.undo(address);
    } catch (error) {
      if (error instanceof AuthError) {
        // A key that has been revoked since it last signed in counts as new again.
        await tokens.evict(apiKey);
        return unauthorized(
          request,
          config,
          "That API key is invalid or has been revoked. Create a new one in Settings > API keys.",
          true,
        );
      }
      // cutroom didn't answer, which says nothing about the key.
      if (isNewKey) signInFailures.undo(address);
      const message =
        error instanceof UpstreamError ? error.message : "Couldn't sign in to cutroom.";
      return json({ error: "bad_gateway", message }, 502);
    }

    const wait = limiter.take(await hashKey(apiKey));
    if (wait > 0) return rateLimited(wait);

    const server = createMcpServer({
      convex: convex.forKey(apiKey),
      frames,
      publicUrl: config.publicUrl,
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await server.connect(transport);
      return await transport.handleRequest(request);
    } finally {
      // JSON mode: the response is complete before handleRequest returns.
      await server.close().catch(() => {});
    }
  }

  return async function handle(request: Request): Promise<Response> {
    const started = Date.now();
    const { pathname } = new URL(request.url);
    let response: Response;
    try {
      if (pathname === "/health" || pathname === "/mcp/health") {
        response = json({ ok: true }, 200);
      } else if (pathname === "/mcp" || pathname === "/mcp/") {
        response = await mcp(request);
      } else {
        response = json({ error: "Not found." }, 404);
      }
    } catch (error) {
      log({ level: "error", msg: "request failed", error: String(error) });
      response = json({ error: "internal_error", message: "The MCP server hit an error." }, 500);
    }
    if (pathname !== "/health") {
      log({
        level: "info",
        method: request.method,
        path: pathname,
        status: response.status,
        ms: Date.now() - started,
      });
    }
    return response;
  };
}
