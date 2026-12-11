import { useAuth } from "@clerk/tanstack-react-start";
import { useConvexAuth, useQuery } from "convex/react";
import { useMemo, useState } from "react";
import { api } from "@convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { STAGES, STAGE_LABELS, type Stage } from "@convex/activationRules";
import { cn } from "@/lib/utils";

type Funnel = FunctionReturnType<typeof api.activation.funnel>;
type Person = Funnel["people"][number];

const EMAIL_LABELS: Record<string, string> = {
  start_trial: "Start trial",
  first_upload: "First upload",
  first_share: "First share",
  trial_ending: "Trial ending",
  trial_ended: "Trial ended",
  trial_followup: "Trial follow-up",
  open_on_computer: "Link to computer",
};

function ago(ms: number | null, now: number) {
  if (ms === null) return "—";
  const minutes = Math.round((now - ms) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

function day(ms: number) {
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function sourceLabel(source: Person["source"]) {
  if (!source) return "unknown";
  const parts = [
    source.ref && `ref=${source.ref}`,
    source.utmSource &&
      `utm=${source.utmSource}${source.utmCampaign ? `/${source.utmCampaign}` : ""}`,
    source.referrer,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "direct";
}

export default function AdminPage() {
  const { isLoaded, userId } = useAuth();
  const { isAuthenticated } = useConvexAuth();
  const isOperator = useQuery(api.activation.viewerIsOperator, isAuthenticated ? {} : "skip");
  const funnel = useQuery(api.activation.funnel, isOperator ? {} : "skip");

  if (isLoaded && !userId) {
    return (
      <Shell>
        <p>
          <a className="font-bold underline" href="/sign-in?redirect_url=%2Fadmin">
            Sign in
          </a>{" "}
          to see signups.
        </p>
      </Shell>
    );
  }
  if (isOperator === false) {
    return (
      <Shell>
        <p>This page is only for Cutroom operators.</p>
      </Shell>
    );
  }
  if (!funnel) {
    return (
      <Shell>
        <p className="text-[#888]" role="status">
          Loading signups…
        </p>
      </Shell>
    );
  }
  return (
    <Shell>
      <FunnelView funnel={funnel} />
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-full bg-[#f0f0e8] text-[#1a1a1a]">
      <header className="flex items-center justify-between border-b-2 border-[#1a1a1a] px-4 py-3 sm:px-8">
        <a href="/dashboard" className="font-black tracking-tight">
          cutroom
        </a>
        <span className="font-mono text-xs text-[#888]">operators</span>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-8">{children}</main>
    </div>
  );
}

function FunnelView({ funnel }: { funnel: Funnel }) {
  const [showOperators, setShowOperators] = useState(false);
  const [stuckOnly, setStuckOnly] = useState(false);
  const now = funnel.generatedAt;

  const people = useMemo(
    () =>
      funnel.people.filter(
        (person) => (showOperators || !person.isOperator) && (!stuckOnly || person.stuck),
      ),
    [funnel.people, showOperators, stuckOnly],
  );
  const counted = funnel.people.filter((person) => !person.isOperator);
  const reached = (stage: Stage) =>
    counted.filter((person) => STAGES.indexOf(person.stage as Stage) >= STAGES.indexOf(stage))
      .length;
  const stuckCount = counted.filter((person) => person.stuck).length;

  return (
    <div className="space-y-10">
      <section>
        <h1 className="text-5xl font-black tracking-tighter sm:text-7xl">Signups</h1>
        <p className="mt-2 font-mono text-sm text-[#888]">
          {counted.length} people · {stuckCount} stuck ·{" "}
          {funnel.emailsStartAt
            ? funnel.emailConfigured
              ? `help emails on for signups since ${day(funnel.emailsStartAt)}`
              : "help emails set to start, but Resend isn't configured"
            : "help emails off"}
        </p>
      </section>

      <section aria-labelledby="funnel-title" className="border-2 border-[#1a1a1a]">
        <h2
          id="funnel-title"
          className="border-b-2 border-[#1a1a1a] px-5 py-3 text-sm font-black tracking-widest uppercase"
        >
          How far people got
        </h2>
        <ol className="divide-y divide-[#ccc]">
          {(
            [
              ["no_plan", "Created a team"],
              ["no_project", "Started a trial or plan"],
              ["no_upload", "Created a project"],
              ["no_share", "Uploaded a cut"],
              ["no_feedback", "Sent a review link"],
              ["activated", "Got a client comment"],
            ] as [Stage, string][]
          ).map(([stage, label]) => {
            const count = reached(stage);
            const width = counted.length > 0 ? (count / counted.length) * 100 : 0;
            return (
              <li key={stage} className="grid grid-cols-[1fr_auto] items-center gap-4 px-5 py-2.5">
                <div>
                  <p className="text-sm font-bold">{label}</p>
                  <div className="mt-1 h-2 bg-[#e8e8e0]">
                    <div className="h-2 bg-[#2d5a2d]" style={{ width: `${width}%` }} />
                  </div>
                </div>
                <span className="font-mono text-sm">
                  {count}/{counted.length}
                </span>
              </li>
            );
          })}
        </ol>
      </section>

      <section aria-labelledby="people-title">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <h2 id="people-title" className="text-3xl font-black tracking-tight">
            People
          </h2>
          <div className="flex flex-wrap gap-2 text-sm">
            <Toggle on={stuckOnly} onChange={setStuckOnly} label="Stuck only" />
            <Toggle on={showOperators} onChange={setShowOperators} label="Show operators" />
          </div>
        </div>
        {people.length === 0 ? (
          <p className="border-2 border-[#1a1a1a] p-6 text-[#888]">Nobody matches.</p>
        ) : (
          <ul className="space-y-4">
            {people.map((person) => (
              <PersonCard key={person.userClerkId} person={person} now={now} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Toggle({
  on,
  onChange,
  label,
}: {
  on: boolean;
  onChange: (value: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => onChange(!on)}
      className={cn(
        "border-2 border-[#1a1a1a] px-3 py-1.5 font-bold",
        on ? "bg-[#1a1a1a] text-[#f0f0e8]" : "hover:bg-[#1a1a1a] hover:text-[#f0f0e8]",
      )}
    >
      {label}
    </button>
  );
}

function PersonCard({ person, now }: { person: Person; now: number }) {
  const subject = encodeURIComponent("Getting started with Cutroom");
  return (
    <li className="border-2 border-[#1a1a1a]">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-[#1a1a1a] px-5 py-4">
        <div className="min-w-0">
          <p className="text-lg font-black break-words">
            {person.name || "Unnamed"}
            {person.isOperator && (
              <span className="ml-2 font-mono text-xs font-normal text-[#888]">operator</span>
            )}
          </p>
          <p className="font-mono text-xs break-all text-[#888]">{person.email || "no email"}</p>
        </div>
        <div className="text-right">
          <p
            className={cn(
              "inline-block px-2 py-0.5 text-xs font-black tracking-wider uppercase",
              person.stage === "activated"
                ? "bg-[#2d5a2d] text-[#f0f0e8]"
                : person.stuck
                  ? "bg-[#1a1a1a] text-[#f0f0e8]"
                  : "border-2 border-[#1a1a1a]",
            )}
          >
            {STAGE_LABELS[person.stage as Stage] ?? person.stage}
          </p>
          {person.email && (
            <p className="mt-2">
              <a
                className="text-sm font-bold underline"
                href={`mailto:${person.email}?subject=${subject}`}
              >
                Email them
              </a>
            </p>
          )}
        </div>
      </div>

      {person.stuck && (
        <p className="border-b-2 border-[#1a1a1a] bg-[#e8e8e0] px-5 py-2 text-sm">
          <strong>Stuck {ago(person.stuck.since, now).replace(" ago", "")}:</strong>{" "}
          {person.stuck.hint}
        </p>
      )}

      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 px-5 py-4 text-sm sm:grid-cols-4">
        <Fact
          label="Signed up"
          value={`${day(person.signedUpAt)} (${ago(person.signedUpAt, now)})`}
        />
        <Fact label="Last seen" value={ago(person.lastSeenAt, now)} />
        <Fact label="Device" value={person.device ?? "—"} />
        <Fact label="Came from" value={sourceLabel(person.source)} />
        {person.source?.landingPath && (
          <Fact label="First page" value={person.source.landingPath} />
        )}
        <Fact
          label="Help emails"
          value={
            person.optedOut
              ? "unsubscribed"
              : person.emails.length > 0
                ? person.emails
                    .map(
                      (email) =>
                        `${EMAIL_LABELS[email.kind] ?? email.kind} ${day(email.sentAt)}${email.status === "sent" ? "" : ` (${email.status})`}`,
                    )
                    .join(", ")
                : "none yet"
          }
        />
        <Fact
          label="Next email"
          value={person.nextEmail ? EMAIL_LABELS[person.nextEmail.kind] : "—"}
        />
      </dl>

      {person.teams.length > 0 && (
        <div className="overflow-x-auto border-t-2 border-[#1a1a1a]">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="font-mono text-xs text-[#888]">
              <tr>
                <th className="px-5 py-2 font-normal">Team</th>
                <th className="px-2 py-2 font-normal">Plan</th>
                <th className="px-2 py-2 font-normal">Project</th>
                <th className="px-2 py-2 font-normal">Upload</th>
                <th className="px-2 py-2 font-normal">Shared</th>
                <th className="px-2 py-2 font-normal">Client comment</th>
              </tr>
            </thead>
            <tbody>
              {person.teams.map((team) => (
                <tr key={team.teamId} className="border-t border-[#ccc]">
                  <td className="px-5 py-2">
                    <span className="font-bold">{team.teamName}</span>{" "}
                    <span className="font-mono text-xs text-[#888]">
                      {team.role}, {team.memberCount}{" "}
                      {team.memberCount === 1 ? "member" : "members"}
                    </span>
                  </td>
                  <td className="px-2 py-2 font-mono text-xs">
                    {team.isComplimentary && team.hasPaidSubscription
                      ? `${team.billingStatus} + comp`
                      : team.isComplimentary
                        ? `free${team.planEndsAt ? ` until ${day(team.planEndsAt)}` : ""}`
                        : (team.billingStatus ??
                          (team.checkoutStartedAt ? "opened checkout" : "none"))}
                  </td>
                  <Milestone at={team.firstProjectAt} />
                  <Milestone at={team.firstUploadAt} />
                  <Milestone at={team.firstShareAt} />
                  <Milestone at={team.firstClientCommentAt} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </li>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="font-mono text-xs text-[#888]">{label}</dt>
      <dd className="break-words">{value}</dd>
    </div>
  );
}

function Milestone({ at }: { at: number | null }) {
  return <td className="px-2 py-2 font-mono text-xs">{at === null ? "—" : day(at)}</td>;
}
