import { useId, useState } from "react";
import { Link } from "@tanstack/react-router";
import { MarketingLayout } from "@/components/MarketingLayout";
import {
  DEFAULT_BILLING,
  DEFAULT_MEMBERS,
  DEFAULT_STORAGE_ID,
  MAX_MEMBERS,
  MIN_MEMBERS,
  STORAGE_OPTIONS,
  clampMembers,
  compareCosts,
  formatStorage,
  formatUsd,
  frameioIncludedStorageGb,
  type Billing,
  type CostComparison,
  type FrameioEnterpriseQuote,
  type FrameioPlanQuote,
} from "@/lib/frameioCost";
import {
  FRAMEIO_ANNUAL_DISCOUNT,
  FRAMEIO_PLANS,
  FRAMEIO_PRICING_CHECKED,
  FRAMEIO_PRICING_URL,
  PLANS,
  TRIAL_DAYS,
} from "@/lib/plans";

const SUPPORT_MAILTO = "mailto:support@devcrowd.it";
const ANNUAL_DISCOUNT_PERCENT = Math.round(FRAMEIO_ANNUAL_DISCOUNT * 100);
const PRO = FRAMEIO_PLANS.pro;
const TEAM = FRAMEIO_PLANS.team;
const FREE = FRAMEIO_PLANS.free;
const CUTROOM_PRO = PLANS[1];
const CUTROOM_TOP = PLANS[PLANS.length - 1];

export const FRAMEIO_COST_FAQS: ReadonlyArray<{ q: string; a: string }> = [
  {
    q: "How much does Frame.io cost per user?",
    a: `Frame.io Pro is $${PRO.pricePerMemberUsd} per member per month for up to ${PRO.maxMembers} members. Team is $${TEAM.pricePerMemberUsd} per member per month for up to ${TEAM.maxMembers} members. Free covers up to ${FREE.maxMembers} members and ${FREE.storageGb} GB. Above ${TEAM.maxMembers} members you need Enterprise, which is custom priced. Annual billing saves about ${ANNUAL_DISCOUNT_PERCENT}%.`,
  },
  {
    q: "Do people who only review need a paid Frame.io seat?",
    a: "No. External reviewers are free and don't need an account. You pay per member, meaning the people on your team who upload and manage work.",
  },
  {
    q: "How does Frame.io storage work?",
    a: `Storage is tied to your member count. Pro includes ${PRO.baseStorageTb} TB plus ${PRO.extraStoragePerMemberTb} TB for each additional member, so 1 member gets ${PRO.baseStorageTb} TB and ${PRO.maxMembers} members get ${frameioIncludedStorageGb("pro", PRO.maxMembers) / 1024} TB. Team includes ${TEAM.baseStorageTb} TB plus ${TEAM.extraStoragePerMemberTb} TB for each additional member. If you need more storage than your member count gives you, you need more members or an Enterprise plan.`,
  },
  {
    q: "When is Frame.io cheaper than cutroom?",
    a: `Mostly for solo editors and small teams who need a lot of storage. One person with 2 TB pays $${PRO.pricePerMemberUsd} a month on Frame.io Pro, against $${CUTROOM_PRO.priceUsd} a month on cutroom Pro. Five members with 10 TB pay $${PRO.pricePerMemberUsd * PRO.maxMembers} a month on Frame.io Pro, against $${CUTROOM_TOP.priceUsd} on cutroom ${CUTROOM_TOP.name}. Teams that need more than ${CUTROOM_TOP.storage} are also better served by Frame.io, because cutroom doesn't offer a plan above that. For most other setups with several members, cutroom's flat price costs less.`,
  },
  {
    q: "How current are these prices?",
    a: `Frame.io prices were checked in ${FRAMEIO_PRICING_CHECKED} against ${FRAMEIO_PRICING_URL.replace("https://", "")}. They can change, so confirm on Frame.io's pricing page before you buy. cutroom prices come from our own pricing page.`,
  },
];

const inputClass =
  "w-full border-2 border-[var(--border)] bg-[var(--background)] px-4 py-3 text-lg font-bold text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]";
const labelClass = "mb-2 block text-xs font-black tracking-wider uppercase";

function BillingButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`border-2 border-[var(--border)] px-3 py-3 text-sm font-black tracking-wide uppercase transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
        active
          ? "bg-[var(--surface-strong)] text-[var(--foreground-inverse)]"
          : "bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--surface-muted)]"
      }`}
    >
      {children}
    </button>
  );
}

function FrameioPlanDetails({ quote, billing }: { quote: FrameioPlanQuote; billing: Billing }) {
  return (
    <>
      <p className="text-sm font-black tracking-wider uppercase">Frame.io {quote.name}</p>
      <p className="mt-3 text-5xl font-black tracking-tighter">
        {formatUsd(quote.monthlyUsd)}
        <span className="ml-1 text-base font-bold text-[var(--foreground-muted)]">/month</span>
      </p>
      <p className="mt-1 text-lg font-bold">{formatUsd(quote.yearlyUsd)} per year</p>
      <p className="mt-4 text-sm text-[var(--foreground-muted)]">
        {quote.plan === "free"
          ? `Includes ${formatStorage(quote.storageIncludedGb)} for up to ${FREE.maxMembers} members.`
          : `${quote.members} ${quote.members === 1 ? "member" : "members"} at $${FRAMEIO_PLANS[quote.plan].pricePerMemberUsd} each. Includes ${formatStorage(quote.storageIncludedGb)} of storage.`}
        {billing === "annual" && quote.plan !== "free"
          ? ` Billed yearly, about ${ANNUAL_DISCOUNT_PERCENT}% off the monthly price.`
          : ""}
      </p>
    </>
  );
}

function FrameioEnterpriseDetails({
  quote,
  members,
}: {
  quote: FrameioEnterpriseQuote;
  members: number;
}) {
  const seats = quote.withMoreSeats;
  return (
    <>
      <p className="text-sm font-black tracking-wider uppercase">Frame.io Enterprise</p>
      <p className="mt-3 text-3xl leading-tight font-black tracking-tighter">Custom quote</p>
      {quote.reason === "members" ? (
        <p className="mt-4 text-sm text-[var(--foreground-muted)]">
          Pro covers up to {PRO.maxMembers} members and Team up to {TEAM.maxMembers}. With {members}{" "}
          members you need Enterprise, which Frame.io prices by quote. We can't estimate it.
        </p>
      ) : (
        <>
          <p className="mt-4 text-sm text-[var(--foreground-muted)]">
            With {members} {members === 1 ? "member" : "members"}, Frame.io Pro includes{" "}
            {formatStorage(frameioIncludedStorageGb("pro", members))} and Team includes{" "}
            {formatStorage(frameioIncludedStorageGb("team", members))}. That is less than you need.
            Frame.io storage grows with seats, so you would need more members or Enterprise.
          </p>
          {seats ? (
            <p className="mt-3 text-sm font-bold">
              Adding seats would work: {seats.name} with {seats.members} members is{" "}
              {formatUsd(seats.monthlyUsd)}/month and includes{" "}
              {formatStorage(seats.storageIncludedGb)}.
            </p>
          ) : null}
        </>
      )}
    </>
  );
}

function verdictText(result: CostComparison): { headline: string; detail: string } {
  const { frameio, cutroom, verdict, differenceMonthlyUsd, differenceYearlyUsd } = result;
  const monthly = formatUsd(Math.abs(differenceMonthlyUsd ?? 0));
  const yearly = formatUsd(Math.abs(differenceYearlyUsd ?? 0));

  switch (verdict) {
    case "frameio-cheaper":
      return {
        headline: `Frame.io ${frameio.kind === "plan" ? frameio.name : ""} is cheaper for you.`,
        detail: `cutroom costs ${monthly} more per month, ${yearly} more per year, for this setup.`,
      };
    case "cutroom-cheaper":
      return {
        headline: `cutroom ${cutroom.kind === "plan" ? cutroom.name : ""} is cheaper for you.`,
        detail: `You'd pay ${monthly} less per month, ${yearly} less per year, than on Frame.io.`,
      };
    case "same":
      return {
        headline: "Both cost the same for you.",
        detail: "Pick on features, not price.",
      };
    case "frameio-quote":
      return {
        headline: "Frame.io needs a custom quote for this setup.",
        detail: `cutroom is a flat ${cutroom.kind === "plan" ? formatUsd(cutroom.monthlyUsd) : ""} per month. Ask Frame.io for an Enterprise quote and compare.`,
      };
    case "cutroom-contact":
      return {
        headline: "Frame.io is the better fit for this much storage.",
        detail: `cutroom's largest plan is ${CUTROOM_TOP.storage}. For more than that, talk to us and we'll see what we can do.`,
      };
    case "both-contact":
      return {
        headline: "Neither tool has a standard plan for this.",
        detail: "Both would need a custom conversation.",
      };
  }
}

function Calculator() {
  const membersId = useId();
  const storageId = useId();
  const [membersText, setMembersText] = useState(String(DEFAULT_MEMBERS));
  const [storageOptionId, setStorageOptionId] = useState(DEFAULT_STORAGE_ID);
  const [billing, setBilling] = useState<Billing>(DEFAULT_BILLING);

  const parsed = Number.parseInt(membersText, 10);
  const members = Number.isNaN(parsed) ? DEFAULT_MEMBERS : clampMembers(parsed);
  const storage =
    STORAGE_OPTIONS.find((option) => option.id === storageOptionId) ??
    STORAGE_OPTIONS.find((option) => option.id === DEFAULT_STORAGE_ID)!;

  const result = compareCosts({ members, storageGb: storage.gb, billing });
  const { headline, detail } = verdictText(result);
  const frameioWins = result.verdict === "frameio-cheaper" || result.verdict === "cutroom-contact";

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      {/* Inputs */}
      <form
        className="border-2 border-[var(--border)] bg-[var(--surface-alt)] p-6 md:p-8"
        onSubmit={(event) => event.preventDefault()}
      >
        <h2 className="mb-6 text-2xl font-black tracking-tighter uppercase">Your team</h2>

        <div className="mb-6">
          <label htmlFor={membersId} className={labelClass}>
            Members who upload or manage
          </label>
          <input
            id={membersId}
            type="number"
            inputMode="numeric"
            min={MIN_MEMBERS}
            max={MAX_MEMBERS}
            step={1}
            value={membersText}
            onChange={(event) => setMembersText(event.target.value)}
            onBlur={() => setMembersText(String(members))}
            className={inputClass}
          />
          <p className="mt-2 text-xs text-[var(--foreground-muted)]">
            {MIN_MEMBERS} to {MAX_MEMBERS}. Reviewers who only comment don't count on either tool.
          </p>
        </div>

        <div className="mb-6">
          <label htmlFor={storageId} className={labelClass}>
            Storage you need
          </label>
          <select
            id={storageId}
            value={storageOptionId}
            onChange={(event) => setStorageOptionId(event.target.value)}
            className={inputClass}
          >
            {STORAGE_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
          <p className="mt-2 text-xs text-[var(--foreground-muted)]">
            1 TB counts as 1,024 GB. "More than 10 TB" is priced as just over 10 TB, so treat it as
            a minimum.
          </p>
        </div>

        <fieldset>
          <legend className={labelClass}>Frame.io billing</legend>
          <div className="grid grid-cols-2 gap-3">
            <BillingButton active={billing === "monthly"} onClick={() => setBilling("monthly")}>
              Monthly
            </BillingButton>
            <BillingButton active={billing === "annual"} onClick={() => setBilling("annual")}>
              Annual, about {ANNUAL_DISCOUNT_PERCENT}% off
            </BillingButton>
          </div>
          <p className="mt-2 text-xs text-[var(--foreground-muted)]">
            cutroom is billed monthly only.
          </p>
        </fieldset>
      </form>

      {/* Results */}
      <div aria-live="polite" className="min-w-0">
        <div className="grid gap-6 md:grid-cols-2">
          <div className="min-w-0 border-2 border-[var(--border)] bg-[var(--background)] p-6">
            {result.frameio.kind === "plan" ? (
              <FrameioPlanDetails quote={result.frameio} billing={billing} />
            ) : (
              <FrameioEnterpriseDetails quote={result.frameio} members={members} />
            )}
          </div>

          <div className="min-w-0 border-2 border-[var(--border)] bg-[var(--surface-strong)] p-6 text-[var(--foreground-inverse)]">
            {result.cutroom.kind === "plan" ? (
              <>
                <p className="text-sm font-black tracking-wider text-[var(--accent-light)] uppercase">
                  cutroom {result.cutroom.name}
                </p>
                <p className="mt-3 text-5xl font-black tracking-tighter">
                  {formatUsd(result.cutroom.monthlyUsd)}
                  <span className="ml-1 text-base font-bold text-[var(--foreground-subtle)]">
                    /month
                  </span>
                </p>
                <p className="mt-1 text-lg font-bold">
                  {formatUsd(result.cutroom.yearlyUsd)} per year
                </p>
                <p className="mt-4 text-sm text-[var(--foreground-subtle)]">
                  Unlimited members, so the price stays flat at {members}{" "}
                  {members === 1 ? "member" : "members"}. Includes{" "}
                  {formatStorage(result.cutroom.storageIncludedGb)} of storage.
                </p>
              </>
            ) : (
              <>
                <p className="text-sm font-black tracking-wider text-[var(--accent-light)] uppercase">
                  cutroom
                </p>
                <p className="mt-3 text-3xl leading-tight font-black tracking-tighter">
                  More than {CUTROOM_TOP.storage}: talk to us
                </p>
                <p className="mt-4 text-sm text-[var(--foreground-subtle)]">
                  Our largest plan is {CUTROOM_TOP.name} at ${CUTROOM_TOP.priceUsd}/month with{" "}
                  {CUTROOM_TOP.storage}.{" "}
                  <a href={SUPPORT_MAILTO} className="font-bold underline underline-offset-4">
                    Email support@devcrowd.it
                  </a>
                  .
                </p>
              </>
            )}
          </div>
        </div>

        <div
          className={`mt-6 border-2 border-[var(--border)] p-6 ${
            frameioWins
              ? "bg-[var(--surface-muted)]"
              : "bg-[var(--accent)] text-[var(--foreground-inverse)]"
          }`}
        >
          <p className="text-2xl leading-tight font-black tracking-tighter md:text-3xl">
            {headline}
          </p>
          <p className="mt-2 text-base font-medium">{detail}</p>
        </div>
      </div>
    </div>
  );
}

const referenceMembers = [1, 2, 3, 4, 5, 6, 10, 15];

function ReferenceTable() {
  return (
    <div className="border-2 border-[var(--border)] bg-[var(--background)]">
      <div className="grid grid-cols-3 border-b-2 border-[var(--border)] bg-[var(--surface-strong)] text-xs font-black tracking-wider text-[var(--foreground-inverse)] uppercase">
        <div className="p-3 md:p-4">Members</div>
        <div className="border-l-2 border-[var(--border)] p-3 md:p-4">Pro</div>
        <div className="border-l-2 border-[var(--border)] p-3 md:p-4">Team</div>
      </div>
      {referenceMembers.map((count, index) => (
        <div
          key={count}
          className={`grid grid-cols-3 text-sm ${
            index < referenceMembers.length - 1 ? "border-b-2 border-[var(--border-subtle)]" : ""
          }`}
        >
          <div className="p-3 font-black md:p-4">{count}</div>
          <div className="border-l-2 border-[var(--border-subtle)] p-3 md:p-4">
            {count <= PRO.maxMembers ? (
              <>
                <span className="font-bold">{formatUsd(PRO.pricePerMemberUsd * count)}</span>
                <span className="block text-xs text-[var(--foreground-muted)]">
                  {formatStorage(frameioIncludedStorageGb("pro", count))}
                </span>
              </>
            ) : (
              <span className="text-[var(--foreground-muted)]">Not available</span>
            )}
          </div>
          <div className="border-l-2 border-[var(--border-subtle)] p-3 md:p-4">
            <span className="font-bold">{formatUsd(TEAM.pricePerMemberUsd * count)}</span>
            <span className="block text-xs text-[var(--foreground-muted)]">
              {formatStorage(frameioIncludedStorageGb("team", count))}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

const betterBuyPoints = [
  `You're a solo editor, or a team of a few, who needs a lot of storage. One person with 2 TB pays $${PRO.pricePerMemberUsd}/month on Frame.io Pro, against $${CUTROOM_PRO.priceUsd}/month for cutroom Pro. Five members with 10 TB pay $${PRO.pricePerMemberUsd * PRO.maxMembers}/month, against $${CUTROOM_TOP.priceUsd}/month for cutroom ${CUTROOM_TOP.name}.`,
  "You work in Premiere Pro or After Effects and want the Frame.io panel inside the app. cutroom has no Adobe panel.",
  "You shoot with cameras that send footage straight to the cloud. Camera to Cloud is a Frame.io feature, and cutroom doesn't have it.",
  `You need more than ${CUTROOM_TOP.storage} of storage. cutroom's largest plan is ${CUTROOM_TOP.name}, and Frame.io's storage keeps growing as you add members.`,
];

export default function FrameioCostCalculator() {
  return (
    <MarketingLayout>
      {/* Hero */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 pt-16 pb-12 md:pt-24 md:pb-16">
        <div className="mx-auto max-w-5xl">
          <h1 className="text-4xl leading-[0.9] font-black tracking-tighter uppercase sm:text-6xl md:text-8xl">
            Frame.io cost
            <br />
            calculator.
          </h1>
          <p className="mt-8 max-w-2xl text-xl font-bold md:text-2xl">
            What Frame.io costs per user, for your team size and storage. Compared with cutroom,
            including the cases where Frame.io is cheaper.
          </p>
          <p className="mt-4 max-w-2xl text-sm text-[var(--foreground-muted)]">
            Prices checked {FRAMEIO_PRICING_CHECKED}, from{" "}
            <a
              href={FRAMEIO_PRICING_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-4"
            >
              frame.io/pricing
            </a>
            .
          </p>
        </div>
      </section>

      {/* Calculator */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 py-12 md:py-16">
        <div className="mx-auto max-w-5xl">
          <Calculator />
        </div>
      </section>

      {/* How Frame.io pricing works */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--surface-alt)] px-6 py-16 md:py-24">
        <div className="mx-auto grid max-w-5xl gap-10 lg:grid-cols-2">
          <div>
            <h2 className="mb-6 text-3xl leading-none font-black tracking-tighter uppercase md:text-5xl">
              How Frame.io pricing works
            </h2>
            <ul className="space-y-4 font-medium">
              <li>
                <span className="font-black">Pro: </span>${PRO.pricePerMemberUsd} per member per
                month, capped at {PRO.maxMembers} members.
              </li>
              <li>
                <span className="font-black">Team: </span>${TEAM.pricePerMemberUsd} per member per
                month, capped at {TEAM.maxMembers} members.
              </li>
              <li>
                <span className="font-black">Enterprise: </span>custom pricing, required above{" "}
                {TEAM.maxMembers} members.
              </li>
              <li>
                <span className="font-black">Free: </span>up to {FREE.maxMembers} members and{" "}
                {FREE.storageGb} GB.
              </li>
              <li>
                <span className="font-black">Storage follows seats. </span>Pro includes{" "}
                {PRO.baseStorageTb} TB plus {PRO.extraStoragePerMemberTb} TB for each additional
                member. Team includes {TEAM.baseStorageTb} TB plus {TEAM.extraStoragePerMemberTb} TB
                for each additional member.
              </li>
              <li>
                <span className="font-black">Reviewers are free. </span>External reviewers don't
                need an account or a paid seat.
              </li>
              <li>
                <span className="font-black">Annual billing </span>saves about{" "}
                {ANNUAL_DISCOUNT_PERCENT}%. This page shows monthly prices unless you switch it.
              </li>
            </ul>
          </div>
          <div className="min-w-0">
            <h3 className="mb-4 text-sm font-black tracking-wider uppercase">
              Monthly price and included storage
            </h3>
            <ReferenceTable />
          </div>
        </div>
      </section>

      {/* When Frame.io is the better buy */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 py-16 md:py-24">
        <div className="mx-auto max-w-5xl">
          <div className="border-2 border-[var(--border)] bg-[var(--background)] p-6 shadow-[8px_8px_0px_0px_var(--shadow-color)] md:p-8">
            <h2 className="mb-6 text-3xl leading-none font-black tracking-tighter uppercase md:text-5xl">
              When Frame.io is the better buy
            </h2>
            <ul className="space-y-4 font-medium">
              {betterBuyPoints.map((point) => (
                <li key={point} className="flex items-start gap-3">
                  <span className="mt-0.5 shrink-0 font-black text-[var(--foreground-muted)]">
                    --
                  </span>
                  <span>{point}</span>
                </li>
              ))}
            </ul>
            <p className="mt-6 border-t-2 border-[var(--border-subtle)] pt-4 text-sm text-[var(--foreground-muted)]">
              If that's you, use Frame.io. The calculator above shows the same thing when it's true
              for your numbers.
            </p>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--surface-alt)] px-6 py-16 md:py-24">
        <div className="mx-auto max-w-4xl">
          <h2 className="mb-10 text-3xl leading-none font-black tracking-tighter uppercase md:text-5xl">
            FAQ.
          </h2>
          <div className="divide-y-2 divide-[var(--border)] border-y-2 border-[var(--border)]">
            {FRAMEIO_COST_FAQS.map((faq) => (
              <div key={faq.q} className="py-6">
                <h3 className="text-lg font-black tracking-tight md:text-xl">{faq.q}</h3>
                <p className="mt-2 font-medium text-[var(--foreground-muted)]">{faq.a}</p>
              </div>
            ))}
          </div>
          <p className="mt-6 text-sm text-[var(--foreground-muted)]">
            Prices checked {FRAMEIO_PRICING_CHECKED}, from{" "}
            <a
              href={FRAMEIO_PRICING_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-4"
            >
              frame.io/pricing
            </a>
            .
          </p>
        </div>
      </section>

      {/* CTA */}
      <section className="bg-[var(--background)] px-6 py-16 md:py-24">
        <div className="mx-auto flex max-w-3xl flex-col items-center text-center">
          <h2 className="mb-4 text-4xl leading-[0.9] font-black tracking-tighter uppercase md:text-6xl">
            Try it on your own footage.
          </h2>
          <p className="mb-8 max-w-md text-lg font-medium text-[var(--foreground-muted)]">
            {TRIAL_DAYS} days free, no card needed. Then from ${PLANS[0].priceUsd}/month with
            unlimited members, and a refund within 14 days of your first payment.
          </p>
          <Link
            to="/sign-up"
            className="border-2 border-[var(--border)] bg-[var(--surface-strong)] px-8 py-5 text-base font-black tracking-wider text-[var(--foreground-inverse)] uppercase transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent)] md:text-xl"
          >
            Start your {TRIAL_DAYS}-day free trial
          </Link>
          <Link
            to="/compare/frameio"
            className="mt-6 font-bold underline underline-offset-4 hover:text-[var(--accent)]"
          >
            See the full cutroom vs Frame.io comparison
          </Link>
        </div>
      </section>
    </MarketingLayout>
  );
}
