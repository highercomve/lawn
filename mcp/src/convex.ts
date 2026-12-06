import { AuthError, ConvexFunctionError, UpstreamError } from "./errors";
import type { TokenCache } from "./tokens";

/**
 * What a tool may call on Convex. Phase 1 is read-only, so there is no
 * `mutation`: the service can't write even if a tool tried. (Convex also
 * refuses writes from these tokens; see convex/functions.ts.)
 */
export type Convex = {
  query<T = unknown>(path: string, args?: Record<string, unknown>): Promise<T>;
  action<T = unknown>(path: string, args?: Record<string, unknown>): Promise<T>;
};

export type ConvexClientOptions = {
  /** Origin of the Convex API, e.g. http://convex-backend:3210. */
  url: string;
  tokens: TokenCache;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

type CallKind = "query" | "action";

export class ConvexClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: ConvexClientOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  /** A client that calls Convex as the user who owns `apiKey`. */
  forKey(apiKey: string): Convex {
    return {
      query: (path, args) => this.call(apiKey, "query", path, args ?? {}),
      action: (path, args) => this.call(apiKey, "action", path, args ?? {}),
    };
  }

  private async call<T>(
    apiKey: string,
    kind: CallKind,
    path: string,
    args: Record<string, unknown>,
  ): Promise<T> {
    // A 401 means the access token is stale (expired, or the key was revoked):
    // forget it and try once more with a fresh one.
    for (let attempt = 0; ; attempt++) {
      const token = await this.options.tokens.get(apiKey);
      const response = await this.send(token, kind, path, args);
      if (response.status === 401) {
        await this.options.tokens.evict(apiKey);
        if (attempt === 0) continue;
        throw new AuthError("Convex rejected the access token.");
      }
      return await this.read<T>(response);
    }
  }

  private async send(token: string, kind: CallKind, path: string, args: Record<string, unknown>) {
    try {
      return await this.fetchImpl(`${this.options.url}/api/${kind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ path, args, format: "json" }),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 30_000),
      });
    } catch {
      throw new UpstreamError("Couldn't reach cutroom.");
    }
  }

  private async read<T>(response: Response): Promise<T> {
    const body = (await response.json().catch(() => null)) as {
      status?: string;
      value?: unknown;
      errorMessage?: string;
      errorData?: unknown;
    } | null;
    if (body?.status === "success") return body.value as T;
    if (body?.status === "error") {
      throw new ConvexFunctionError(body.errorMessage ?? "Convex function error", body.errorData);
    }
    throw new UpstreamError(`cutroom answered ${response.status}.`);
  }
}
