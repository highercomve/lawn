import { describe, expect, mock, test } from "bun:test";
import { ConvexClient } from "./convex";
import { AuthError, ConvexFunctionError, UpstreamError } from "./errors";
import { TokenCache } from "./tokens";

const KEY = "cr_live_" + "a".repeat(43);

function ok(value: unknown) {
  return new Response(JSON.stringify({ status: "success", value }));
}

/** Routes by URL: the token endpoint and the Convex API. */
function setup(handlers: { api: Array<() => Response>; tokens?: string[] }) {
  const tokens = handlers.tokens ?? ["token-1", "token-2", "token-3"];
  const apiCalls: Array<{ url: string; authorization: string | null; body: unknown }> = [];
  const fetchMock = mock(async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    if (target.endsWith("/agent/token")) {
      return new Response(JSON.stringify({ accessToken: tokens.shift(), expiresIn: 600 }));
    }
    apiCalls.push({
      url: target,
      authorization: new Headers(init?.headers).get("authorization"),
      body: JSON.parse(init?.body as string),
    });
    const next = handlers.api.shift();
    if (!next) throw new Error("unexpected API call");
    return next();
  }) as unknown as typeof fetch;
  const cache = new TokenCache({ siteUrl: "https://cutroom.test/http", fetch: fetchMock });
  const client = new ConvexClient({ url: "https://cutroom.test", tokens: cache, fetch: fetchMock });
  return { convex: client.forKey(KEY), apiCalls };
}

describe("ConvexClient", () => {
  test("calls the HTTP API as JSON with the user's token", async () => {
    const { convex, apiCalls } = setup({ api: [() => ok([{ name: "Garden" }])] });
    expect(await convex.query("teams:list", { a: 1 })).toEqual([{ name: "Garden" }]);
    expect(apiCalls[0]).toEqual({
      url: "https://cutroom.test/api/query",
      authorization: "Bearer token-1",
      body: { path: "teams:list", args: { a: 1 }, format: "json" },
    });
  });

  test("runs actions at /api/action", async () => {
    const { convex, apiCalls } = setup({ api: [() => ok({ url: "https://s3.test/x" })] });
    await convex.action("videoActions:getDownloadUrl", { videoId: "v1" });
    expect(apiCalls[0]?.url).toBe("https://cutroom.test/api/action");
    expect(apiCalls[0]?.body).toMatchObject({
      path: "videoActions:getDownloadUrl",
      args: { videoId: "v1" },
    });
  });

  test("reuses the cached token across calls", async () => {
    const { convex, apiCalls } = setup({ api: [() => ok(1), () => ok(2)] });
    await convex.query("a:b");
    await convex.query("a:b");
    expect(apiCalls.map((call) => call.authorization)).toEqual([
      "Bearer token-1",
      "Bearer token-1",
    ]);
  });

  test("a 401 evicts the token and retries once with a fresh one", async () => {
    const { convex, apiCalls } = setup({
      api: [() => new Response("{}", { status: 401 }), () => ok("fine")],
    });
    expect(await convex.query("a:b")).toBe("fine");
    expect(apiCalls.map((call) => call.authorization)).toEqual([
      "Bearer token-1",
      "Bearer token-2",
    ]);
  });

  test("a second 401 is an AuthError and the token is evicted again", async () => {
    const { convex, apiCalls } = setup({
      api: [
        () => new Response("{}", { status: 401 }),
        () => new Response("{}", { status: 401 }),
        () => ok("after"),
      ],
    });
    await expect(convex.query("a:b")).rejects.toBeInstanceOf(AuthError);
    expect(apiCalls).toHaveLength(2);
    // The next call starts from a new token, not the rejected one.
    await convex.query("a:b");
    expect(apiCalls[2]?.authorization).toBe("Bearer token-3");
  });

  test("a function error carries its message and ConvexError data", async () => {
    const { convex } = setup({
      api: [
        () =>
          new Response(
            JSON.stringify({
              status: "error",
              errorMessage: "[Request ID: x] Server Error\nUncaught ConvexError: Not a team member",
              errorData: "Not a team member",
            }),
          ),
      ],
    });
    const error = await convex.query("a:b").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConvexFunctionError);
    expect((error as ConvexFunctionError).data).toBe("Not a team member");
    expect((error as ConvexFunctionError).message).toContain("Not a team member");
  });

  test("network failures and odd responses are UpstreamErrors", async () => {
    const { convex } = setup({
      api: [
        () => {
          throw new TypeError("connection refused");
        },
        () => new Response("<html>bad gateway</html>", { status: 502 }),
      ],
    });
    await expect(convex.query("a:b")).rejects.toBeInstanceOf(UpstreamError);
    await expect(convex.query("a:b")).rejects.toBeInstanceOf(UpstreamError);
  });
});
