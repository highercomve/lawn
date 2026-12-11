import { Link } from "@tanstack/react-router";
import { MarketingLayout } from "@/components/MarketingLayout";

import { FRAMEIO_PRO, PLANS, TRIAL_DAYS } from "@/lib/plans";

const FRAMEIO_PRICE_PER_USER = FRAMEIO_PRO.pricePerMemberUsd;
const CUTROOM_PRO = PLANS[1];
const CUTROOM_PRICE_FLAT = CUTROOM_PRO.priceUsd;

const comparisonRows = [
  {
    feature: "Price",
    frameio: `$${FRAMEIO_PRICE_PER_USER}/member/month`,
    cutroom: `$${CUTROOM_PRICE_FLAT}/month on Pro. Whole team.`,
    note: "Math is hard, but not that hard.",
  },
  {
    feature: "Members",
    frameio: `Up to ${FRAMEIO_PRO.maxMembers} on Pro`,
    cutroom: "Unlimited, every plan",
    note: "Your intern deserves access too.",
  },
  {
    feature: "Storage",
    frameio: `${FRAMEIO_PRO.storagePerMemberTb} TB per member`,
    cutroom: "500 GB, 2 TB or 10 TB per team",
    note: "Frame.io's storage grows with every seat you pay for.",
  },
  {
    feature: "Reviewers",
    frameio: "Free, no account needed",
    cutroom: "Free, no account needed",
    note: "Both get this right.",
  },
  {
    feature: "Integrations",
    frameio: "Premiere, After Effects, Camera to Cloud",
    cutroom: "None yet. Upload from the browser or the desktop app.",
    note: "If you live in a Premiere panel, this matters.",
  },
  {
    feature: "Setup",
    frameio: "Self-serve up to 15 members",
    cutroom: "Self-serve, any team size",
    note: "No sales call on any plan.",
  },
];

// Frame.io Pro allows up to 5 members, so the comparison stops there.
const teamSizes = [2, 3, 4, 5];

function annualSavings(teamSize: number) {
  return (FRAMEIO_PRICE_PER_USER * teamSize - CUTROOM_PRICE_FLAT) * 12;
}

const savingsCommentary: Record<number, string> = {
  2: "Pays for a few burritos.",
  3: "That's a lot of burritos.",
  4: "A nice dinner for the team.",
  5: "A weekend trip. And the 6th person is still free.",
};

export default function CompareFrameio() {
  return (
    <MarketingLayout>
      {/* Hero */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 pt-20 pb-24 md:pt-28 md:pb-32">
        <div className="mx-auto max-w-5xl">
          <h1 className="text-[14vw] leading-[0.85] font-black tracking-tighter uppercase sm:text-[10vw] md:text-[8vw]">
            cutroom vs
            <br />
            Frame.io
          </h1>
          <div className="mt-10 max-w-2xl md:mt-14">
            <p className="text-2xl leading-tight font-black tracking-tight uppercase md:text-3xl">
              We're not better.
              <br />
              We're cheaper for small teams.
              <br />
              <span className="text-[var(--foreground-muted)]">That might be better.</span>
            </p>
            <p className="mt-6 max-w-lg text-lg font-medium text-[var(--foreground-muted)]">
              Frame.io is a great product built for enterprise teams with enterprise budgets.
              cutroom is a scrappy little tool that does the important stuff for one flat team
              price. No per-seat math. No PhD in procurement required.
            </p>
          </div>
        </div>
      </section>

      {/* Side-by-side comparison table */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--surface-alt)] px-6 py-24 md:py-32">
        <div className="mx-auto max-w-5xl">
          <h2 className="mb-16 text-center text-5xl leading-none font-black tracking-tighter uppercase md:text-7xl">
            FEATURE
            <br />
            FIGHT.
          </h2>

          <div className="border-2 border-[var(--border)] bg-[var(--background)] shadow-[8px_8px_0px_0px_var(--shadow-color)]">
            {/* Header row */}
            <div className="grid grid-cols-3 border-b-2 border-[var(--border)] bg-[var(--surface-strong)] text-[var(--foreground-inverse)]">
              <div className="p-4 text-sm font-black tracking-wider uppercase md:p-6">Feature</div>
              <div className="border-l-2 border-[var(--border)] p-4 text-sm font-black tracking-wider uppercase md:p-6">
                Frame.io
              </div>
              <div className="border-l-2 border-[var(--border)] p-4 text-sm font-black tracking-wider text-[var(--accent-light)] uppercase md:p-6">
                cutroom
              </div>
            </div>

            {/* Data rows */}
            {comparisonRows.map((row, i) => (
              <div
                key={row.feature}
                className={`grid grid-cols-3 ${i < comparisonRows.length - 1 ? "border-b-2 border-[var(--border)]" : ""}`}
              >
                <div className="flex flex-col justify-center p-4 md:p-6">
                  <span className="text-lg font-black tracking-tight uppercase">{row.feature}</span>
                  <span className="mt-1 hidden text-xs text-[var(--foreground-muted)] md:block">
                    {row.note}
                  </span>
                </div>
                <div className="flex items-center border-l-2 border-[var(--border)] p-4 font-medium text-[var(--foreground-muted)] md:p-6">
                  {row.frameio}
                </div>
                <div className="flex items-center border-l-2 border-[var(--border)] p-4 font-bold text-[var(--accent)] md:p-6">
                  {row.cutroom}
                </div>
              </div>
            ))}
          </div>

          <p className="mt-6 text-center text-sm text-[var(--foreground-muted)]">
            * Frame.io Pro: $15/member/month, up to 5 members, 2 TB per member. cutroom Pro:
            $25/month, 2 TB, unlimited members.
          </p>
        </div>
      </section>

      {/* Cost savings calculator */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 py-24 md:py-32">
        <div className="mx-auto max-w-5xl">
          <h2 className="mb-4 text-center text-5xl leading-none font-black tracking-tighter uppercase md:text-7xl">
            DO THE
            <br />
            MATH.
          </h2>
          <p className="mx-auto mb-16 max-w-lg text-center text-lg font-medium text-[var(--foreground-muted)]">
            Frame.io Pro charges ${FRAMEIO_PRICE_PER_USER} per member per month. cutroom Pro is $
            {CUTROOM_PRICE_FLAT} a month for the whole team, with 2 TB. Here's what that means
            annually.
          </p>

          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {teamSizes.map((size) => {
              const savings = annualSavings(size);
              const frameioAnnual = FRAMEIO_PRICE_PER_USER * size * 12;
              const cutroomAnnual = CUTROOM_PRICE_FLAT * 12;

              return (
                <div
                  key={size}
                  className="flex flex-col border-2 border-[var(--border)] bg-[var(--background)] shadow-[6px_6px_0px_0px_var(--shadow-color)] transition-all hover:translate-x-1 hover:-translate-y-1 hover:shadow-[4px_4px_0px_0px_var(--shadow-color)]"
                >
                  <div className="border-b-2 border-[var(--border)] bg-[var(--surface-strong)] p-5 text-[var(--foreground-inverse)]">
                    <span className="text-4xl font-black">{size}</span>
                    <span className="ml-2 text-sm font-bold tracking-wider text-[var(--foreground-muted)] uppercase">
                      {size === 1 ? "person" : "people"}
                    </span>
                  </div>
                  <div className="flex flex-grow flex-col p-5">
                    <div className="mb-1 flex items-baseline justify-between">
                      <span className="text-xs font-bold tracking-wider text-[var(--foreground-muted)] uppercase">
                        Frame.io
                      </span>
                      <span className="font-black text-[var(--foreground-muted)] line-through">
                        ${frameioAnnual.toLocaleString()}/yr
                      </span>
                    </div>
                    <div className="mb-4 flex items-baseline justify-between">
                      <span className="text-xs font-bold tracking-wider text-[var(--accent)] uppercase">
                        cutroom
                      </span>
                      <span className="font-black text-[var(--accent)]">${cutroomAnnual}/yr</span>
                    </div>
                    <div className="mt-auto border-t-2 border-[var(--border-subtle)] pt-4">
                      <div className="text-3xl font-black text-[var(--accent)]">
                        ${savings.toLocaleString()}
                      </div>
                      <div className="text-xs font-bold tracking-wider text-[var(--foreground-muted)] uppercase">
                        saved per year
                      </div>
                      <p className="mt-2 text-sm text-[var(--foreground-muted)] italic">
                        {savingsCommentary[size]}
                      </p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <p className="mx-auto mt-12 max-w-2xl text-center text-base font-medium text-[var(--foreground-muted)]">
            Need more than 2 TB? Frame.io adds 2 TB with each member, so five members get 10 TB for
            $75 a month. Our Studio plan is $99 for 10 TB. If that's you, Frame.io is the better
            deal.{" "}
            <Link
              to="/tools/frameio-cost-calculator"
              className="font-bold text-[var(--foreground)] underline underline-offset-4 hover:text-[var(--accent)]"
            >
              Work out your own numbers →
            </Link>
          </p>
        </div>
      </section>

      {/* Honest "who should use what" */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--surface-alt)] px-6 py-24 md:py-32">
        <div className="mx-auto max-w-5xl">
          <h2 className="mb-4 text-center text-5xl leading-none font-black tracking-tighter uppercase md:text-7xl">
            HONEST
            <br />
            ADVICE.
          </h2>
          <p className="mx-auto mb-16 max-w-lg text-center text-lg font-medium text-[var(--foreground-muted)]">
            We could trash-talk Frame.io but that would be dishonest and also they have way more
            employees than us. Here's the real deal.
          </p>

          <div className="grid grid-cols-1 gap-8 md:grid-cols-2">
            {/* Use Frame.io if... */}
            <div className="border-2 border-[var(--border)] bg-[var(--background)] shadow-[8px_8px_0px_0px_var(--shadow-color)]">
              <div className="border-b-2 border-[var(--border)] p-6">
                <h3 className="text-2xl font-black tracking-tighter uppercase md:text-3xl">
                  Use Frame.io if...
                </h3>
              </div>
              <div className="p-6">
                <ul className="space-y-5">
                  <li className="flex items-start gap-3">
                    <span className="mt-0.5 shrink-0 text-lg font-black text-[var(--foreground-muted)]">
                      --
                    </span>
                    <span className="font-medium">
                      You need enterprise compliance docs (SOC 2, etc.) for your procurement team to
                      approve anything
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="mt-0.5 shrink-0 text-lg font-black text-[var(--foreground-muted)]">
                      --
                    </span>
                    <span className="font-medium">
                      You're deeply embedded in Adobe Premiere and After Effects and need native
                      panel integration
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="mt-0.5 shrink-0 text-lg font-black text-[var(--foreground-muted)]">
                      --
                    </span>
                    <span className="font-medium">
                      You have 100+ people with complex multi-stage approval workflows and version
                      trees
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="mt-0.5 shrink-0 text-lg font-black text-[var(--foreground-muted)]">
                      --
                    </span>
                    <span className="font-medium">
                      Budget isn't a concern and you want every feature imaginable, even the ones
                      you'll never use
                    </span>
                  </li>
                </ul>
                <p className="mt-6 border-t-2 border-[var(--border-subtle)] pt-4 text-sm text-[var(--foreground-muted)]">
                  Genuinely, Frame.io is solid software. If this is you, go use it. We won't be
                  offended. (Okay maybe a little.)
                </p>
              </div>
            </div>

            {/* Use cutroom if... */}
            <div className="border-2 border-[var(--border)] bg-[var(--surface-strong)] text-[var(--foreground-inverse)] shadow-[8px_8px_0px_0px_var(--shadow-accent)]">
              <div className="border-b-2 border-[var(--border)] p-6">
                <h3 className="text-2xl font-black tracking-tighter text-[var(--accent-light)] uppercase md:text-3xl">
                  Use cutroom if...
                </h3>
              </div>
              <div className="p-6">
                <ul className="space-y-5">
                  <li className="flex items-start gap-3">
                    <span className="mt-0.5 shrink-0 text-lg font-black text-[var(--accent-light)]">
                      --
                    </span>
                    <span className="font-medium">
                      You're a small-to-mid team that just needs to share cuts and collect feedback
                      without a NASA control panel
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="mt-0.5 shrink-0 text-lg font-black text-[var(--accent-light)]">
                      --
                    </span>
                    <span className="font-medium">
                      You're an agency tired of doing per-seat multiplication every time you onboard
                      a client
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="mt-0.5 shrink-0 text-lg font-black text-[var(--accent-light)]">
                      --
                    </span>
                    <span className="font-medium">
                      You're a freelancer who just needs to show a cut to a client without making
                      them create yet another account
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="mt-0.5 shrink-0 text-lg font-black text-[var(--accent-light)]">
                      --
                    </span>
                    <span className="font-medium">
                      You value simplicity over a feature checklist that makes the marketing site
                      look impressive
                    </span>
                  </li>
                </ul>
                <p className="mt-6 border-t border-[#333] pt-4 text-sm text-[var(--foreground-muted)]">
                  We do less than Frame.io. Proudly. Turns out "upload, share, comment" is 90% of
                  what anyone actually needs.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="bg-[var(--background)] px-6 py-32">
        <div className="mx-auto flex max-w-4xl flex-col items-center text-center">
          <h2 className="mb-4 text-7xl leading-[0.8] font-black tracking-tighter uppercase md:text-9xl">
            START
            <br />
            NOW.
          </h2>
          <p className="mb-12 max-w-md text-xl font-medium text-[var(--foreground-muted)] md:text-2xl">
            From $9/month. Unlimited members. No sales call required. {TRIAL_DAYS}-day free trial,
            no card required.
          </p>
          <Link
            to="/sign-up"
            className="border-2 border-[var(--border)] bg-[var(--surface-strong)] px-12 py-6 text-2xl font-black tracking-wider text-[var(--foreground-inverse)] uppercase shadow-[12px_12px_0px_0px_var(--shadow-accent)] transition-colors hover:translate-x-[2px] hover:translate-y-[2px] hover:border-[var(--accent)] hover:bg-[var(--accent)] hover:shadow-[8px_8px_0px_0px_var(--shadow-accent)]"
          >
            TRY CUTROOM FREE
          </Link>
          <p className="mt-6 text-sm text-[var(--foreground-muted)]">
            Or keep paying $15 per member, per month. We don't judge.
            <br />
            (We judge a little.)
          </p>
        </div>
      </section>
    </MarketingLayout>
  );
}
