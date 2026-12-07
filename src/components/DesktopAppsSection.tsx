import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";

function formatDate(ms: number) {
  return new Date(ms).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/** The desktop apps signed in to the current user's account, with sign-out. */
export function DesktopAppsSection() {
  const sessions = useQuery(api.desktopAuth.listSessions, {});
  const revoke = useMutation(api.desktopAuth.revokeSession);

  async function signOut(sessionId: Id<"desktopSessions">, deviceName: string) {
    if (!window.confirm(`Sign out ${deviceName}? The app will have to sign in again.`)) return;
    await revoke({ sessionId });
  }

  return (
    <div id="desktop" className="max-w-2xl scroll-mt-6">
      <h2 className="mb-4 text-[10px] font-bold tracking-[0.2em] text-[#888] uppercase">
        Desktop apps
        <span className="ml-2 text-[#1a1a1a]">{sessions?.length ?? 0}</span>
      </h2>
      <div className="border-t-2 border-[#1a1a1a]">
        {sessions === undefined ? (
          <p className="py-4 text-sm text-[#888]">Loading…</p>
        ) : sessions.length === 0 ? (
          <p className="py-4 text-sm text-[#888]">No desktop apps are signed in to your account.</p>
        ) : (
          sessions.map((session) => (
            <div
              key={session._id}
              className="flex items-center justify-between gap-4 border-b border-[#ccc] py-3"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-bold text-[#1a1a1a]">{session.deviceName}</p>
                <p className="text-xs text-[#888]">
                  Signed in {formatDate(session.createdAt)} · last used{" "}
                  {formatDate(session.lastUsedAt)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void signOut(session._id, session.deviceName)}
                className="shrink-0 text-xs font-bold tracking-wider text-[var(--destructive)] uppercase underline underline-offset-2"
              >
                Sign out
              </button>
            </div>
          ))
        )}
      </div>
      <p className="mt-3 text-xs text-[#888]">
        These are signed in to your own account, not the whole team.{" "}
        <a href="/desktop" className="font-bold text-[#1a1a1a] underline underline-offset-2">
          Download the desktop app
        </a>
      </p>
    </div>
  );
}
