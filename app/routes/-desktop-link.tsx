import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useUser } from "@clerk/tanstack-react-start";
import { useSearch } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { api } from "@convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Logo } from "@/components/Logo";

// The desktop app shows "ABCD-EFGH" and opens this page with ?code=.
function normalize(input: string) {
  const compact = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return compact.length === 8 ? `${compact.slice(0, 4)}-${compact.slice(4)}` : null;
}

function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8] p-4 text-[#1a1a1a]">
      <div className="w-full max-w-md border-2 border-[#1a1a1a] bg-[var(--surface)] p-6 shadow-[8px_8px_0px_0px_var(--shadow-color)] md:p-8">
        <div className="mb-6 flex items-center gap-3">
          <Logo size="sm" />
          <span className="font-mono text-xs font-bold tracking-widest text-[#888] uppercase">
            Desktop
          </span>
        </div>
        <h1 className="mb-4 text-3xl leading-none font-black tracking-tighter">{title}</h1>
        {children}
      </div>
    </div>
  );
}

export default function DesktopLinkPage() {
  const search = useSearch({ from: "/desktop/link" });
  const { user, isLoaded } = useUser();
  const { isAuthenticated } = useConvexAuth();
  const [typed, setTyped] = useState(search.code ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<"approved" | "denied" | null>(null);

  const userCode = normalize(typed);
  const request = useQuery(
    api.desktopAuth.getLinkRequest,
    isAuthenticated && userCode ? { userCode } : "skip",
  );
  const approve = useMutation(api.desktopAuth.approveLink);
  const deny = useMutation(api.desktopAuth.denyLink);

  if (!isLoaded) {
    return <Shell title="Connect the desktop app">Loading…</Shell>;
  }

  if (!user) {
    const back = `/desktop/link${search.code ? `?code=${encodeURIComponent(search.code)}` : ""}`;
    return (
      <Shell title="Connect the desktop app">
        <p className="mb-6 text-base leading-relaxed">
          Sign in to cutroom to approve the desktop app for your account.
        </p>
        <a href={`/sign-in?redirect_url=${encodeURIComponent(back)}`} className="block">
          <Button className="w-full">Sign in</Button>
        </a>
      </Shell>
    );
  }

  if (done === "approved") {
    return (
      <Shell title="Connected.">
        <p className="text-base leading-relaxed">
          The desktop app is signed in as {user.primaryEmailAddress?.emailAddress}. You can close
          this tab and go back to the app.
        </p>
      </Shell>
    );
  }

  if (done === "denied") {
    return (
      <Shell title="Not connected.">
        <p className="text-base leading-relaxed">
          You turned down this sign-in. Nothing was connected to your account.
        </p>
      </Shell>
    );
  }

  async function act(kind: "approve" | "deny") {
    if (!userCode) return;
    setBusy(true);
    setError(null);
    try {
      if (kind === "approve") {
        await approve({ userCode });
        setDone("approved");
      } else {
        await deny({ userCode });
        setDone("denied");
      }
    } catch (err) {
      const data = (err as { data?: unknown }).data;
      setError(typeof data === "string" ? data : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  let status: ReactNode = null;
  if (userCode && request === null) {
    status = "No sign-in is waiting for this code. Check it matches the one in the app.";
  } else if (request?.status === "expired") {
    status = "This code has expired. Start the sign-in again in the app.";
  } else if (request && request.status !== "pending") {
    status = "This code was already used.";
  }

  return (
    <Shell title="Connect the desktop app">
      <p className="mb-6 text-base leading-relaxed">
        Check that the code below matches the one shown in the app, then approve it. Only approve a
        sign-in you started yourself.
      </p>
      <label className="mb-2 block text-xs font-black tracking-widest uppercase" htmlFor="code">
        Code from the app
      </label>
      <Input
        id="code"
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        placeholder="ABCD-EFGH"
        autoComplete="off"
        className="mb-4 font-mono text-2xl tracking-widest uppercase"
      />
      {request?.status === "pending" && (
        <p className="mb-6 border-2 border-[#1a1a1a] bg-[#f0f0e8] p-3 text-sm">
          Device: <span className="font-bold">{request.deviceName}</span>
          <br />
          Account: <span className="font-bold">{user.primaryEmailAddress?.emailAddress}</span>
        </p>
      )}
      {status && <p className="mb-6 text-sm font-bold text-[var(--destructive)]">{status}</p>}
      {error && <p className="mb-6 text-sm font-bold text-[var(--destructive)]">{error}</p>}
      <div className="flex gap-3">
        <Button
          className="flex-1"
          disabled={busy || request?.status !== "pending"}
          onClick={() => void act("approve")}
        >
          Approve
        </Button>
        <Button
          variant="outline"
          disabled={busy || request?.status !== "pending"}
          onClick={() => void act("deny")}
        >
          Deny
        </Button>
      </div>
    </Shell>
  );
}
