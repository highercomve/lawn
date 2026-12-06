import { describe, expect, mock, spyOn, test } from "bun:test";
import { AuthError, UpstreamError } from "./errors";
import { TokenCache } from "./tokens";

const KEY = "cr_live_" + "a".repeat(43);

function tokenResponse(token: string, expiresIn = 600) {
  return new Response(JSON.stringify({ accessToken: token, expiresIn }), {
    headers: { "Content-Type": "application/json" },
  });
}

function setup(responses: Array<() => Response | Promise<Response>>) {
  let now = 1_000_000;
  const fetchMock = mock(async (...args: Parameters<typeof fetch>) => {
    void args;
    const next = responses.shift();
    if (!next) throw new Error("unexpected fetch");
    return await next();
  });
  const cache = new TokenCache({
    siteUrl: "https://cutroom.test/http",
    fetch: fetchMock as unknown as typeof fetch,
    now: () => now,
  });
  return { cache, fetchMock, advance: (ms: number) => (now += ms) };
}

describe("TokenCache", () => {
  test("exchanges the key at the agent token endpoint", async () => {
    const { cache, fetchMock } = setup([() => tokenResponse("t1")]);
    expect(await cache.get(KEY)).toBe("t1");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://cutroom.test/http/agent/token");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(init?.body as string)).toEqual({ apiKey: KEY });
  });

  test("reuses the token until shortly before it expires, then refreshes", async () => {
    const { cache, fetchMock, advance } = setup([
      () => tokenResponse("t1", 600),
      () => tokenResponse("t2", 600),
    ]);
    expect(await cache.get(KEY)).toBe("t1");
    advance(60_000);
    expect(await cache.get(KEY)).toBe("t1");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 600s lifetime minus the 60s safety margin.
    advance(480_000);
    expect(await cache.get(KEY)).toBe("t2");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("keeps a separate token per key", async () => {
    const { cache } = setup([() => tokenResponse("for-a"), () => tokenResponse("for-b")]);
    expect(await cache.get(KEY)).toBe("for-a");
    expect(await cache.get(KEY.replace(/a/g, "b"))).toBe("for-b");
    expect(await cache.get(KEY)).toBe("for-a");
  });

  test("evict forces the next call to exchange again", async () => {
    const { cache, fetchMock } = setup([() => tokenResponse("t1"), () => tokenResponse("t2")]);
    expect(await cache.get(KEY)).toBe("t1");
    await cache.evict(KEY);
    expect(await cache.get(KEY)).toBe("t2");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("concurrent callers share one exchange", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { cache, fetchMock } = setup([
      async () => {
        await gate;
        return tokenResponse("t1");
      },
    ]);
    const pending = Promise.all([cache.get(KEY), cache.get(KEY), cache.get(KEY)]);
    release();
    expect(await pending).toEqual(["t1", "t1", "t1"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("an unknown or revoked key is an AuthError and is not cached", async () => {
    const { cache, fetchMock } = setup([
      () => new Response("{}", { status: 401 }),
      () => tokenResponse("t1"),
    ]);
    await expect(cache.get(KEY)).rejects.toBeInstanceOf(AuthError);
    expect(await cache.get(KEY)).toBe("t1");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("server errors and network failures are UpstreamErrors", async () => {
    const { cache } = setup([
      () => new Response("{}", { status: 503 }),
      () => {
        throw new TypeError("connection refused");
      },
      () => new Response("not json", { status: 200 }),
    ]);
    await expect(cache.get(KEY)).rejects.toBeInstanceOf(UpstreamError);
    await expect(cache.get(KEY)).rejects.toBeInstanceOf(UpstreamError);
    await expect(cache.get(KEY)).rejects.toBeInstanceOf(UpstreamError);
  });

  test("never logs the key or the token", async () => {
    const spies = [spyOn(console, "log"), spyOn(console, "error"), spyOn(console, "warn")];
    try {
      const { cache } = setup([
        () => tokenResponse("secret-token"),
        () => new Response("{}", { status: 401 }),
      ]);
      await cache.get(KEY);
      await cache.evict(KEY);
      await cache.get(KEY).catch(() => {});
      for (const spy of spies) {
        const output = JSON.stringify(spy.mock.calls);
        expect(output).not.toContain(KEY);
        expect(output).not.toContain("secret-token");
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test("stays within its size limit", async () => {
    const responses = Array.from({ length: 5 }, (_, i) => () => tokenResponse(`t${i}`));
    let now = 0;
    const fetchMock = mock(async () => responses.shift()!());
    const cache = new TokenCache({
      siteUrl: "https://cutroom.test/http",
      fetch: fetchMock as unknown as typeof fetch,
      now: () => now,
      maxEntries: 2,
    });
    for (let i = 0; i < 4; i++) await cache.get(`cr_live_key${i}`);
    // key0 was dropped to make room, so it is exchanged again.
    now += 1;
    responses.length = 0;
    responses.push(() => tokenResponse("again"));
    expect(await cache.get("cr_live_key0")).toBe("again");
  });
});
