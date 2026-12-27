import { describe, expect, mock, test } from "bun:test";
import { loadConfig } from "./config";
import { ConvexClient } from "./convex";
import { FrameExtractor } from "./frames";
import { createHandler } from "./http";
import { RateLimiter } from "./ratelimit";
import { TokenCache } from "./tokens";

const KEY = "cr_live_" + "a".repeat(43);
const REVOKED = "cr_live_" + "r".repeat(43);

/** A fake cutroom: the token endpoint and a Convex API with one query. */
function setup(options: { rateLimit?: number; publicUrl?: string } = {}) {
  const apiAuth: Array<string | null> = [];
  const cutroom = { down: false, now: 0, revoked: new Set<string>() };
  const fetchMock = mock(async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    if (target === "https://convex.test/http/agent/token") {
      if (cutroom.down) return new Response("{}", { status: 503 });
      const { apiKey } = JSON.parse(init?.body as string);
      if (cutroom.revoked.has(apiKey) || /^cr_live_r/.test(apiKey))
        return new Response("{}", { status: 401 });
      return new Response(JSON.stringify({ accessToken: "access-token", expiresIn: 600 }));
    }
    if (target === "https://convex.test/api/query") {
      apiAuth.push(new Headers(init?.headers).get("authorization"));
      const { path } = JSON.parse(init?.body as string);
      if (path === "teams:list") {
        return new Response(
          JSON.stringify({
            status: "success",
            value: [{ _id: "t1", name: "Garden", slug: "garden", role: "owner" }],
          }),
        );
      }
      if (path === "projects:list")
        return new Response(JSON.stringify({ status: "success", value: [] }));
    }
    throw new Error(`unexpected fetch ${target}`);
  }) as unknown as typeof fetch;

  const config = loadConfig({
    CONVEX_URL: "https://convex.test",
    RATE_LIMIT_PER_MINUTE: String(options.rateLimit ?? 100),
    ...(options.publicUrl ? { PUBLIC_URL: options.publicUrl } : {}),
  });
  const tokens = new TokenCache({
    siteUrl: config.convexSiteUrl,
    fetch: fetchMock,
    now: () => cutroom.now,
  });
  const handler = createHandler({
    config,
    tokens,
    convex: new ConvexClient({ url: config.convexUrl, tokens, fetch: fetchMock }),
    frames: new FrameExtractor({
      ffmpegPath: "ffmpeg",
      concurrency: 1,
      timeoutMs: 1000,
      maxBytes: 1000,
    }),
    limiter: new RateLimiter(config.rateLimitPerMinute),
    signInFailures: new RateLimiter(config.signInFailuresPerMinute),
    log: () => {},
  });
  return { handler, apiAuth, fetchMock, cutroom };
}

function rpc(body: unknown, key: string | null = KEY) {
  return new Request("https://cutroom.test/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const body = async (response: Response): Promise<any> => await response.json();

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "t", version: "0" },
  },
};

describe("authentication", () => {
  test("no key: 401 with a WWW-Authenticate header that points at the docs", async () => {
    const { handler } = setup({ publicUrl: "https://cutroom.example" });
    const response = await handler(rpc(initialize, null));
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate")!;
    expect(challenge).toStartWith('Bearer realm="cutroom"');
    expect(challenge).toContain('docs="https://cutroom.example/mcp"');
    expect(challenge).not.toContain("invalid_token");
    expect((await body(response)).message).toMatch(/Settings > API keys/);
  });

  test("a bearer that isn't a cutroom key is rejected without calling cutroom", async () => {
    const { handler, fetchMock } = setup();
    const response = await handler(rpc(initialize, "sk-something-else"));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("a client that keeps sending rejected keys is stopped before cutroom is asked", async () => {
    const { handler, fetchMock } = setup();
    const from = (address: string, key: string) => {
      const request = rpc(initialize, key);
      request.headers.set("X-Forwarded-For", `1.2.3.4, ${address}`);
      return handler(request);
    };
    for (let i = 0; i < 20; i++) expect((await from("9.9.9.9", REVOKED)).status).toBe(401);
    const calls = (fetchMock as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
    const blocked = await from("9.9.9.9", REVOKED);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((fetchMock as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(calls);
    // A valid key from another address signs in, and from then on works from
    // the blocked one too.
    expect((await from("9.9.9.9", KEY)).status).toBe(429);
    expect((await from("8.8.8.8", KEY)).status).toBe(200);
    expect((await from("9.9.9.9", KEY)).status).toBe(200);
  });

  test("a burst of guesses can't get past the limit", async () => {
    const { handler, fetchMock } = setup();
    const statuses = await Promise.all(
      Array.from({ length: 50 }, async (_, i) => {
        const key = "cr_live_" + String(i).padStart(43, "r");
        const request = rpc(initialize, key);
        request.headers.set("X-Forwarded-For", "9.9.9.9");
        return (await handler(request)).status;
      }),
    );
    expect(statuses.filter((status) => status === 429)).toHaveLength(30);
    expect((fetchMock as unknown as { mock: { calls: unknown[] } }).mock.calls).toHaveLength(20);
  });

  test("signing in doesn't use up the limit", async () => {
    const { handler } = setup();
    for (let i = 0; i < 30; i++) {
      const key = "cr_live_" + String(i).padStart(43, "v");
      expect((await handler(rpc(initialize, key))).status).toBe(200);
    }
  });

  test("a key revoked after it signed in is limited like any other bad key", async () => {
    const { handler, cutroom } = setup();
    const call = () => handler(rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    expect((await call()).status).toBe(200);
    cutroom.revoked.add(KEY);
    cutroom.now += 3_600_000;
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) statuses.push((await call()).status);
    expect(statuses[0]).toBe(401);
    expect(statuses.at(-1)).toBe(429);
  });

  test("cutroom being down doesn't use up the limit", async () => {
    const { handler, cutroom } = setup();
    const call = () => handler(rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    cutroom.down = true;
    for (let i = 0; i < 25; i++) expect((await call()).status).toBe(502);
    cutroom.down = false;
    expect((await call()).status).toBe(200);
  });

  test("a forwarded host can't add parameters to the challenge", async () => {
    const { handler } = setup();
    const request = rpc(initialize, null);
    request.headers.set("X-Forwarded-Host", 'evil.test", error="x');
    const challenge = (await handler(request)).headers.get("www-authenticate")!;
    expect(challenge).toContain('docs="https://cutroom.test/mcp"');
    expect(challenge).not.toContain("evil.test");
  });

  test("a revoked or unknown key: 401, not a tool error", async () => {
    const { handler } = setup();
    const response = await handler(rpc(initialize, REVOKED));
    expect(response.status).toBe(401);
    expect((await body(response)).message).toMatch(/revoked/);
  });

  test("the docs link follows the reverse proxy when PUBLIC_URL isn't set", async () => {
    const { handler } = setup();
    const request = new Request("http://mcp:3000/mcp", {
      method: "POST",
      headers: { "x-forwarded-host": "cutroom.example", "x-forwarded-proto": "https" },
    });
    const response = await handler(request);
    expect(response.headers.get("www-authenticate")).toContain(
      'docs="https://cutroom.example/mcp"',
    );
  });

  test("cutroom being down is a 502, not a 401", async () => {
    const down = mock(async () => {
      throw new TypeError("connection refused");
    }) as unknown as typeof fetch;
    const config = loadConfig({ CONVEX_URL: "https://convex.test" });
    const tokens = new TokenCache({ siteUrl: config.convexSiteUrl, fetch: down });
    const handler = createHandler({
      config,
      tokens,
      convex: new ConvexClient({ url: config.convexUrl, tokens, fetch: down }),
      frames: new FrameExtractor({
        ffmpegPath: "ffmpeg",
        concurrency: 1,
        timeoutMs: 1000,
        maxBytes: 1000,
      }),
      limiter: new RateLimiter(10),
      signInFailures: new RateLimiter(10),
      log: () => {},
    });
    expect((await handler(rpc(initialize))).status).toBe(502);
  });
});

describe("the MCP endpoint", () => {
  test("initialize and tools/list work over stateless JSON responses", async () => {
    const { handler } = setup();
    const init = await handler(rpc(initialize));
    expect(init.status).toBe(200);
    expect(init.headers.get("content-type")).toContain("application/json");
    expect(init.headers.get("mcp-session-id")).toBeNull();
    expect((await body(init)).result.serverInfo.name).toBe("cutroom");

    const list = await handler(rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }));
    const tools = (await body(list)).result.tools as Array<{ name: string }>;
    expect(tools.map((tool) => tool.name)).toContain("get_frame");
  });

  test("a tool call reaches Convex with the user's access token", async () => {
    const { handler, apiAuth } = setup();
    const response = await handler(
      rpc({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "list_projects", arguments: {} },
      }),
    );
    const result = (await body(response)).result;
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text).teams[0].slug).toBe("garden");
    expect(new Set(apiAuth)).toEqual(new Set(["Bearer access-token"]));
  });

  test("the access token is cached between requests", async () => {
    const { handler, fetchMock } = setup();
    for (let id = 1; id <= 3; id++)
      await handler(rpc({ jsonrpc: "2.0", id, method: "tools/list" }));
    const exchanges = (fetchMock as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter(
      (args) => String(args[0]).endsWith("/agent/token"),
    );
    expect(exchanges).toHaveLength(1);
  });

  test("GET shows help to a browser and is refused for event streams", async () => {
    const { handler } = setup({ publicUrl: "https://cutroom.example" });
    const help = await handler(new Request("https://cutroom.test/mcp"));
    expect(help.status).toBe(200);
    expect(await help.text()).toContain(
      "claude mcp add --transport http cutroom https://cutroom.example/mcp",
    );

    const stream = await handler(
      new Request("https://cutroom.test/mcp", { headers: { Accept: "text/event-stream" } }),
    );
    expect(stream.status).toBe(405);
    expect(stream.headers.get("allow")).toBe("POST");
  });

  test("other methods and paths", async () => {
    const { handler } = setup();
    expect(
      (await handler(new Request("https://cutroom.test/mcp", { method: "DELETE" }))).status,
    ).toBe(405);
    expect((await handler(new Request("https://cutroom.test/elsewhere"))).status).toBe(404);
    const health = await handler(new Request("https://cutroom.test/health"));
    expect(await health.json()).toEqual({ ok: true });
  });

  test("a body that isn't JSON-RPC is refused", async () => {
    const { handler } = setup();
    const response = await handler(
      new Request("https://cutroom.test/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${KEY}`,
        },
        body: "not json",
      }),
    );
    expect(response.status).toBe(400);
  });
});

describe("rate limiting", () => {
  test("each key gets its own allowance and a Retry-After when it runs out", async () => {
    const { handler } = setup({ rateLimit: 2 });
    const call = () => handler(rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(200);
    const limited = await call();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    // Another key is unaffected.
    const other = await handler(
      rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "cr_live_" + "b".repeat(43)),
    );
    expect(other.status).toBe(200);
  });
});

describe("loadConfig", () => {
  test("needs CONVEX_URL and defaults the site URL to its /http prefix", () => {
    expect(() => loadConfig({})).toThrow(/CONVEX_URL/);
    const config = loadConfig({ CONVEX_URL: "http://convex-backend:3210/" });
    expect(config.convexUrl).toBe("http://convex-backend:3210");
    expect(config.convexSiteUrl).toBe("http://convex-backend:3210/http");
    expect(config.port).toBe(3000);
  });

  test("rejects bad values with the variable's name", () => {
    expect(() => loadConfig({ CONVEX_URL: "ftp://x" })).toThrow(/CONVEX_URL/);
    expect(() => loadConfig({ CONVEX_URL: "https://x", PORT: "abc" })).toThrow(/PORT/);
    expect(() => loadConfig({ CONVEX_URL: "https://x", FFMPEG_CONCURRENCY: "0" })).toThrow(
      /FFMPEG_CONCURRENCY/,
    );
  });
});

describe("RateLimiter", () => {
  test("forgets requests after a minute", () => {
    let now = 0;
    const limiter = new RateLimiter(1, () => now);
    expect(limiter.take("k")).toBe(0);
    expect(limiter.take("k")).toBeGreaterThan(0);
    now += 60_001;
    expect(limiter.take("k")).toBe(0);
  });
});
