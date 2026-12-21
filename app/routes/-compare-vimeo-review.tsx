import { Link } from "@tanstack/react-router";
import { MarketingLayout } from "@/components/MarketingLayout";

import {
  PLANS,
  TRIAL_DAYS,
  VIMEO_CHECKED,
  VIMEO_POLICY_URL,
  VIMEO_STUDIO,
  VIMEO_STUDIO_HELP_URL,
  VIMEO_STUDIO_REPORT_URL,
} from "@/lib/plans";

const [CUTROOM_BASIC, CUTROOM_PRO, CUTROOM_STUDIO] = PLANS;
const VIMEO_STUDIO_YEAR = VIMEO_STUDIO.pricePerMonthYearlyUsd * 12;

const linkClass =
  "font-bold text-[var(--foreground)] underline underline-offset-4 hover:text-[var(--accent)]";

const comparisonRows = [
  {
    feature: "What it is",
    vimeo: "A video host: player, embeds, live, review pages",
    cutroom: "Review and approval only. Not a host.",
  },
  {
    feature: "Price",
    vimeo: `Studio: $${VIMEO_STUDIO.pricePerMonthYearlyUsd}/month billed yearly (reported)`,
    cutroom: `$${CUTROOM_BASIC.priceUsd}, $${CUTROOM_PRO.priceUsd} or $${CUTROOM_STUDIO.priceUsd}/month. Whole team.`,
  },
  {
    feature: "Team",
    vimeo: `${VIMEO_STUDIO.seatsIncluded} seats included, up to ${VIMEO_STUDIO.maxTeamMembers} members on Studio`,
    cutroom: "Unlimited members on every plan",
  },
  {
    feature: "Storage",
    vimeo: `${VIMEO_STUDIO.managedStorageTb} TB managed storage on Studio`,
    cutroom: `${CUTROOM_BASIC.storage}, ${CUTROOM_PRO.storage} or ${CUTROOM_STUDIO.storage} per team`,
  },
  {
    feature: "Client notes",
    vimeo: "Time-coded comments on a review page",
    cutroom: "Notes pinned to the exact frame. Clients need no account.",
  },
  {
    feature: "Website embeds",
    vimeo: "Yes. That's what it's built for.",
    cutroom: "No. Private review links only.",
  },
];

const stayOnVimeo = [
  "You embed videos on your website or portfolio and need a player",
  "You stream live events or webinars",
  "You host public videos for an audience, not just for one client",
  "Vimeo still has you on an individual plan and you're happy with it",
];

const useCutroom = [
  "You mainly use Vimeo to send cuts to clients and collect their notes",
  "Your team is growing and you'd rather not count seats",
  "You want each note tied to the frame the client was looking at",
  "You'd keep a free or cheap Vimeo plan for the few videos you embed",
];

function Bullets({ items, accent }: { items: string[]; accent?: boolean }) {
  return (
    <ul className="space-y-5">
      {items.map((item) => (
        <li key={item} className="flex items-start gap-3">
          <span
            className={`mt-0.5 shrink-0 text-lg font-black ${accent ? "text-[var(--accent-light)]" : "text-[var(--foreground-muted)]"}`}
          >
            --
          </span>
          <span className="font-medium">{item}</span>
        </li>
      ))}
    </ul>
  );
}

export default function CompareVimeoReview() {
  return (
    <MarketingLayout>
      {/* Hero */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 pt-20 pb-24 md:pt-28 md:pb-32">
        <div className="mx-auto max-w-5xl">
          <h1 className="text-[12vw] leading-[0.85] font-black tracking-tighter uppercase sm:text-[9vw] md:text-[7vw]">
            Vimeo review
            <br />
            links vs
            <br />
            cutroom
          </h1>
          <div className="mt-10 max-w-2xl md:mt-14">
            <p className="text-2xl leading-tight font-black tracking-tight uppercase md:text-3xl">
              Vimeo is a video host.
              <br />
              cutroom only does the review part.
              <br />
              <span className="text-[var(--foreground-muted)]">
                If that's the part you use, read on.
              </span>
            </p>
            <p className="mt-6 max-w-lg text-lg font-medium text-[var(--foreground-muted)]">
              A lot of editors and small studios pay for Vimeo mostly to send a cut to a client and
              get notes back. In 2026 Vimeo changed how it decides which plan your account needs.
              Here's what changed, and when cutroom is a cheaper way to do the review part.
            </p>
          </div>
        </div>
      </section>

      {/* What changed */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--surface-alt)] px-6 py-24 md:py-32">
        <div className="mx-auto max-w-3xl">
          <h2 className="mb-12 text-5xl leading-none font-black tracking-tighter uppercase md:text-7xl">
            WHAT
            <br />
            CHANGED.
          </h2>
          <ol className="space-y-8 text-lg font-medium">
            <li className="border-l-4 border-[var(--accent)] pl-6">
              Vimeo's{" "}
              <a href={VIMEO_POLICY_URL} className={linkClass} target="_blank" rel="noreferrer">
                Plan Usage Policy
              </a>{" "}
              (updated June 30, 2026) says accounts "used by or for a company, team, nonprofit,
              government entity, educational institution, or other organization" must use a business
              plan. Vimeo decides which category your account is in.
            </li>
            <li className="border-l-4 border-[var(--accent)] pl-6">
              <a
                href={VIMEO_STUDIO_REPORT_URL}
                className={linkClass}
                target="_blank"
                rel="noreferrer"
              >
                PetaPixel reported
              </a>{" "}
              in September 2026 that accounts Vimeo identifies as business use move to the Studio
              plan at ${VIMEO_STUDIO.pricePerMonthYearlyUsd} a month billed yearly, with an email 30
              days before renewal. Vimeo told them it affects less than 10% of paying customers.
            </li>
            <li className="border-l-4 border-[var(--accent)] pl-6">
              The{" "}
              <a
                href={VIMEO_STUDIO_HELP_URL}
                className={linkClass}
                target="_blank"
                rel="noreferrer"
              >
                Studio plan
              </a>{" "}
              includes {VIMEO_STUDIO.seatsIncluded} seats and {VIMEO_STUDIO.managedStorageTb} TB of
              managed storage, and is sold yearly. If you need its hosting, it may be worth it. If
              you only need client review, that's a lot of plan for one job.
            </li>
          </ol>
          <p className="mt-10 text-sm text-[var(--foreground-muted)]">
            Checked {VIMEO_CHECKED}. Vimeo's help page lists no Studio price, so the price above is
            as reported by PetaPixel. Check your own renewal email for what applies to you.
          </p>
        </div>
      </section>

      {/* Side-by-side comparison table */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 py-24 md:py-32">
        <div className="mx-auto max-w-5xl">
          <h2 className="mb-16 text-center text-5xl leading-none font-black tracking-tighter uppercase md:text-7xl">
            SIDE BY
            <br />
            SIDE.
          </h2>

          <div className="border-2 border-[var(--border)] bg-[var(--background)] shadow-[8px_8px_0px_0px_var(--shadow-color)]">
            <div className="grid grid-cols-2 border-b-2 border-[var(--border)] bg-[var(--surface-strong)] text-[var(--foreground-inverse)] md:grid-cols-3">
              <div className="hidden p-4 text-sm font-black tracking-wider uppercase md:block md:p-6"></div>
              <div className="border-[var(--border)] p-4 text-sm font-black tracking-wider uppercase md:border-l-2 md:p-6">
                Vimeo Studio
              </div>
              <div className="border-l-2 border-[var(--border)] p-4 text-sm font-black tracking-wider text-[var(--accent-light)] uppercase md:p-6">
                cutroom
              </div>
            </div>
            {comparisonRows.map((row, i) => (
              <div
                key={row.feature}
                className={`grid grid-cols-2 md:grid-cols-3 ${i < comparisonRows.length - 1 ? "border-b-2 border-[var(--border)]" : ""}`}
              >
                <div className="col-span-2 flex items-center px-4 pt-4 md:col-span-1 md:p-6">
                  <span className="text-sm font-black tracking-tight uppercase md:text-lg">
                    {row.feature}
                  </span>
                </div>
                <div className="flex items-center p-4 font-medium break-words text-[var(--foreground-muted)] md:border-l-2 md:border-[var(--border)] md:p-6">
                  {row.vimeo}
                </div>
                <div className="flex items-center border-l-2 border-[var(--border)] p-4 font-bold break-words text-[var(--accent)] md:p-6">
                  {row.cutroom}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* The math */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--surface-alt)] px-6 py-24 md:py-32">
        <div className="mx-auto max-w-5xl">
          <h2 className="mb-4 text-center text-5xl leading-none font-black tracking-tighter uppercase md:text-7xl">
            A YEAR OF
            <br />
            CLIENT REVIEW.
          </h2>
          <p className="mx-auto mb-16 max-w-lg text-center text-lg font-medium text-[var(--foreground-muted)]">
            Vimeo Studio at the reported price against cutroom's plans, all billed for twelve
            months.
          </p>
          <div className="grid grid-cols-1 gap-6 md:grid-cols-4">
            <div className="border-2 border-[var(--border)] bg-[var(--background)] p-6">
              <div className="text-xs font-bold tracking-wider text-[var(--foreground-muted)] uppercase">
                Vimeo Studio
              </div>
              <div className="mt-2 text-4xl font-black text-[var(--foreground-muted)]">
                ${VIMEO_STUDIO_YEAR.toLocaleString()}
              </div>
              <div className="mt-1 text-sm text-[var(--foreground-muted)]">
                per year, {VIMEO_STUDIO.managedStorageTb} TB
              </div>
            </div>
            {[CUTROOM_BASIC, CUTROOM_PRO, CUTROOM_STUDIO].map((plan) => (
              <div
                key={plan.id}
                className="border-2 border-[var(--border)] bg-[var(--background)] p-6 shadow-[6px_6px_0px_0px_var(--shadow-color)]"
              >
                <div className="text-xs font-bold tracking-wider text-[var(--accent)] uppercase">
                  cutroom {plan.name}
                </div>
                <div className="mt-2 text-4xl font-black text-[var(--accent)]">
                  ${(plan.priceUsd * 12).toLocaleString()}
                </div>
                <div className="mt-1 text-sm text-[var(--foreground-muted)]">
                  per year, {plan.storage}, unlimited members
                </div>
              </div>
            ))}
          </div>
          <p className="mx-auto mt-12 max-w-2xl text-center text-base font-medium text-[var(--foreground-muted)]">
            Still need to embed a few videos on your site? A small Vimeo plan for those plus cutroom
            for client review can cost less than one Studio plan. Check what Vimeo offers your
            account before you decide.
          </p>
        </div>
      </section>

      {/* Honest advice */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 py-24 md:py-32">
        <div className="mx-auto max-w-5xl">
          <h2 className="mb-16 text-center text-5xl leading-none font-black tracking-tighter uppercase md:text-7xl">
            HONEST
            <br />
            ADVICE.
          </h2>
          <div className="grid grid-cols-1 gap-8 md:grid-cols-2">
            <div className="border-2 border-[var(--border)] bg-[var(--background)] shadow-[8px_8px_0px_0px_var(--shadow-color)]">
              <div className="border-b-2 border-[var(--border)] p-6">
                <h3 className="text-2xl font-black tracking-tighter uppercase md:text-3xl">
                  Stay on Vimeo if...
                </h3>
              </div>
              <div className="p-6">
                <Bullets items={stayOnVimeo} />
              </div>
            </div>
            <div className="border-2 border-[var(--border)] bg-[var(--surface-strong)] text-[var(--foreground-inverse)] shadow-[8px_8px_0px_0px_var(--shadow-accent)]">
              <div className="border-b-2 border-[var(--border)] p-6">
                <h3 className="text-2xl font-black tracking-tighter text-[var(--accent-light)] uppercase md:text-3xl">
                  Use cutroom if...
                </h3>
              </div>
              <div className="p-6">
                <Bullets items={useCutroom} accent />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="bg-[var(--background)] px-6 py-32">
        <div className="mx-auto flex max-w-4xl flex-col items-center text-center">
          <h2 className="mb-4 text-7xl leading-[0.8] font-black tracking-tighter uppercase md:text-9xl">
            TRY IT
            <br />
            ON ONE CUT.
          </h2>
          <p className="mb-12 max-w-md text-xl font-medium text-[var(--foreground-muted)] md:text-2xl">
            Upload a cut, send the link, see how your client's notes come back. {TRIAL_DAYS}-day
            free trial, no card required.
          </p>
          <Link
            to="/sign-up"
            className="border-2 border-[var(--border)] bg-[var(--surface-strong)] px-12 py-6 text-2xl font-black tracking-wider text-[var(--foreground-inverse)] uppercase shadow-[12px_12px_0px_0px_var(--shadow-accent)] transition-colors hover:translate-x-[2px] hover:translate-y-[2px] hover:border-[var(--accent)] hover:bg-[var(--accent)] hover:shadow-[8px_8px_0px_0px_var(--shadow-accent)]"
          >
            TRY CUTROOM FREE
          </Link>
          <p className="mt-6 text-sm text-[var(--foreground-muted)]">
            Comparing other tools?{" "}
            <Link to="/compare/frameio" className={linkClass}>
              cutroom vs Frame.io
            </Link>
          </p>
        </div>
      </section>
    </MarketingLayout>
  );
}
