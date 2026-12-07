import { useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { copyTextToClipboard } from "@/lib/clipboard";

// Mirrors convex/agentScopes.ts. The server decides which scopes it accepts;
// this list only controls what the form offers.
const SCOPES = [
  { id: "comments:read", label: "Read projects, videos, comments and frames", enabled: true },
  { id: "comments:write", label: "Add comments, reply, resolve and set status", enabled: false },
  { id: "versions:write", label: "Upload new versions", enabled: false },
] as const;

type ScopeId = (typeof SCOPES)[number]["id"];

function formatDate(ms: number) {
  return new Date(ms).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function errorMessage(error: unknown) {
  if (error instanceof ConvexError && typeof error.data === "string") return error.data;
  return "Couldn't create the key. Try again.";
}

/** Personal API keys that let AI agents (the MCP server) read reviews as the current user. */
export function ApiKeysSection() {
  const keys = useQuery(api.apiKeys.list, {});
  const createKey = useAction(api.apiKeys.create);
  const revokeKey = useMutation(api.apiKeys.revoke);

  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<ScopeId[]>(["comments:read"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ name: string; key: string } | null>(null);
  const [copied, setCopied] = useState<"key" | "command" | null>(null);

  function toggleScope(scope: ScopeId) {
    setScopes((current) =>
      current.includes(scope) ? current.filter((item) => item !== scope) : [...current, scope],
    );
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await createKey({ name, scopes });
      setCreated({ name: name.trim(), key: result.key });
      setCreating(false);
      setName("");
      setScopes(["comments:read"]);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(keyId: Id<"apiKeys">, keyName: string) {
    if (!window.confirm(`Revoke "${keyName}"? Agents using it lose access within 10 minutes.`)) {
      return;
    }
    await revokeKey({ keyId });
  }

  async function copy(what: "key" | "command", text: string) {
    if (await copyTextToClipboard(text)) {
      setCopied(what);
      setTimeout(() => setCopied(null), 2000);
    }
  }

  const command = created
    ? `claude mcp add --transport http cutroom ${window.location.origin}/mcp --header "Authorization: Bearer ${created.key}"`
    : "";

  return (
    <div id="api-keys" className="max-w-2xl scroll-mt-6">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-[10px] font-bold tracking-[0.2em] text-[#888] uppercase">
          API keys
          <span className="ml-2 text-[#1a1a1a]">{keys?.length ?? 0}</span>
        </h2>
        {!creating && (
          <button
            type="button"
            onClick={() => {
              setCreating(true);
              setCreated(null);
              setError(null);
            }}
            className="text-xs font-bold tracking-wider text-[#2d5a2d] uppercase underline underline-offset-2 hover:text-[#3a6a3a]"
          >
            + New key
          </button>
        )}
      </div>

      {created && (
        <div className="mb-4 border-2 border-[#1a1a1a] bg-[#e8e8e0] p-4">
          <p className="text-sm font-bold text-[#1a1a1a]">Key created: {created.name}</p>
          <p className="mt-1 text-xs text-[#1a1a1a]">
            Copy it now. <strong>You won&apos;t see it again.</strong> It acts as you, with the
            scopes you chose.
          </p>
          <div className="mt-3 flex items-stretch gap-2">
            <code className="min-w-0 flex-1 border-2 border-[#1a1a1a] bg-[#f0f0e8] px-3 py-2 font-mono text-xs break-all text-[#1a1a1a]">
              {created.key}
            </code>
            <Button
              type="button"
              size="sm"
              className="h-auto"
              onClick={() => void copy("key", created.key)}
            >
              {copied === "key" ? "Copied" : "Copy"}
            </Button>
          </div>
          <p className="mt-4 text-[10px] font-bold tracking-[0.2em] text-[#888] uppercase">
            Connect Claude Code
          </p>
          <div className="mt-2 flex items-stretch gap-2">
            <code className="min-w-0 flex-1 border-2 border-[#1a1a1a] bg-[#f0f0e8] px-3 py-2 font-mono text-xs break-all text-[#1a1a1a]">
              {command}
            </code>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-auto"
              onClick={() => void copy("command", command)}
            >
              {copied === "command" ? "Copied" : "Copy"}
            </Button>
          </div>
          <button
            type="button"
            onClick={() => setCreated(null)}
            className="mt-4 text-xs font-bold tracking-wider text-[#1a1a1a] uppercase underline underline-offset-2"
          >
            I&apos;ve saved it
          </button>
        </div>
      )}

      {creating && (
        <form
          onSubmit={(event) => void submit(event)}
          className="mb-4 border-2 border-[#1a1a1a] p-4"
        >
          <label className="block text-[10px] font-bold tracking-[0.2em] text-[#888] uppercase">
            Name
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Claude Code on my laptop"
              maxLength={60}
              autoFocus
              className="mt-2 font-sans normal-case"
            />
          </label>
          <fieldset className="mt-4">
            <legend className="text-[10px] font-bold tracking-[0.2em] text-[#888] uppercase">
              Scopes
            </legend>
            {SCOPES.map((scope) => (
              <label
                key={scope.id}
                className={`mt-2 flex items-start gap-3 text-sm ${
                  scope.enabled ? "text-[#1a1a1a]" : "text-[#888]"
                }`}
              >
                <input
                  type="checkbox"
                  checked={scope.enabled && scopes.includes(scope.id)}
                  disabled={!scope.enabled}
                  onChange={() => toggleScope(scope.id)}
                  className="mt-1 h-4 w-4 accent-[#2d5a2d]"
                />
                <span>
                  <span className="font-mono text-xs font-bold">{scope.id}</span>
                  {!scope.enabled && (
                    <span className="ml-2 text-[10px] font-bold tracking-[0.15em] uppercase">
                      Coming soon
                    </span>
                  )}
                  <span className="block text-xs">{scope.label}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {error && <p className="mt-3 text-xs font-bold text-[var(--destructive)]">{error}</p>}
          <div className="mt-4 flex items-center gap-4">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={busy || !name.trim() || scopes.length === 0}
            >
              {busy ? "Creating…" : "Create key"}
            </Button>
            <button
              type="button"
              onClick={() => setCreating(false)}
              className="text-xs font-bold tracking-wider text-[#1a1a1a] uppercase underline underline-offset-2"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="border-t-2 border-[#1a1a1a]">
        {keys === undefined ? (
          <p className="py-4 text-sm text-[#888]">Loading…</p>
        ) : keys.length === 0 ? (
          <p className="py-4 text-sm text-[#888]">
            No API keys. Create one to let an AI agent read your review notes.
          </p>
        ) : (
          keys.map((apiKey) => (
            <div
              key={apiKey._id}
              className="flex items-center justify-between gap-4 border-b border-[#ccc] py-3"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-bold text-[#1a1a1a]">
                  {apiKey.name}
                  <span className="ml-2 font-mono text-xs font-normal text-[#888]">
                    {apiKey.prefix}…
                  </span>
                </p>
                <p className="font-mono text-xs text-[#888]">{apiKey.scopes.join(" ")}</p>
                <p className="text-xs text-[#888]">
                  Created {formatDate(apiKey.createdAt)} ·{" "}
                  {apiKey.lastUsedAt ? `last used ${formatDate(apiKey.lastUsedAt)}` : "never used"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void revoke(apiKey._id, apiKey.name)}
                className="shrink-0 text-xs font-bold tracking-wider text-[var(--destructive)] uppercase underline underline-offset-2"
              >
                Revoke
              </button>
            </div>
          ))
        )}
      </div>
      <p className="mt-3 text-xs text-[#888]">
        A key acts as you: agents see the teams and projects you can see. Keep it private.
      </p>
    </div>
  );
}
