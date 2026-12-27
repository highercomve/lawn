import { AuthError, UpstreamError } from "./errors";

type CachedToken = { token: string; expiresAt: number };

export type TokenCacheOptions = {
  /** Where Convex serves HTTP actions, e.g. https://cutroom.example/http. */
  siteUrl: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** Refresh this long before the token expires. */
  skewMs?: number;
  maxEntries?: number;
};

export async function hashKey(apiKey: string) {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(apiKey)),
  );
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Trades API keys for short-lived Convex access tokens and keeps them until
 * shortly before they expire. Tokens are keyed by the SHA-256 of the API key,
 * held in memory only, and never logged.
 */
export class TokenCache {
  private readonly tokens = new Map<string, CachedToken>();
  private readonly inFlight = new Map<string, Promise<CachedToken>>();
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly skewMs: number;
  private readonly maxEntries: number;

  constructor(private readonly options: TokenCacheOptions) {
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.skewMs = options.skewMs ?? 60_000;
    this.maxEntries = options.maxEntries ?? 1000;
  }

  async get(apiKey: string): Promise<string> {
    const id = await hashKey(apiKey);
    const cached = this.tokens.get(id);
    if (cached && cached.expiresAt > this.now()) return cached.token;

    // Concurrent calls for the same key share one exchange.
    let pending = this.inFlight.get(id);
    if (!pending) {
      pending = this.exchange(apiKey).finally(() => this.inFlight.delete(id));
      this.inFlight.set(id, pending);
    }
    const fresh = await pending;
    this.store(id, fresh);
    return fresh.token;
  }

  /** Whether this key has signed in before, also when its token has expired since. */
  async hasSignedIn(apiKey: string) {
    return this.tokens.has(await hashKey(apiKey));
  }

  /** Forget the token for a key, e.g. after Convex answered 401 to it. */
  async evict(apiKey: string) {
    this.tokens.delete(await hashKey(apiKey));
  }

  private store(id: string, token: CachedToken) {
    if (this.tokens.size >= this.maxEntries) {
      const now = this.now();
      for (const [key, value] of this.tokens) {
        if (value.expiresAt <= now) this.tokens.delete(key);
      }
      // Still full: drop the oldest entry (Maps iterate in insertion order).
      if (this.tokens.size >= this.maxEntries) {
        const oldest = this.tokens.keys().next().value;
        if (oldest !== undefined) this.tokens.delete(oldest);
      }
    }
    this.tokens.set(id, token);
  }

  private async exchange(apiKey: string): Promise<CachedToken> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.options.siteUrl}/agent/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new UpstreamError("Couldn't reach cutroom to sign in with the API key.");
    }
    if (response.status === 400 || response.status === 401) {
      throw new AuthError("The API key was rejected.");
    }
    if (!response.ok) {
      throw new UpstreamError(`cutroom's sign-in answered ${response.status}.`);
    }
    const body = (await response.json().catch(() => null)) as {
      accessToken?: unknown;
      expiresIn?: unknown;
    } | null;
    if (typeof body?.accessToken !== "string" || typeof body.expiresIn !== "number") {
      throw new UpstreamError("cutroom's sign-in answered with something unexpected.");
    }
    return {
      token: body.accessToken,
      expiresAt: this.now() + body.expiresIn * 1000 - this.skewMs,
    };
  }
}
