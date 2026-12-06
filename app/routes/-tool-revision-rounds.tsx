import { useId, useState } from "react";
import { Link } from "@tanstack/react-router";
import { CopyButton } from "@/components/CopyButton";
import { MarketingLayout } from "@/components/MarketingLayout";
import { ToolCta } from "@/components/ToolCta";
import {
  CURRENCIES,
  DEFAULT_AMOUNTS,
  DEFAULT_INPUTS,
  MAX_ROUNDS,
  MAX_WINDOW_DAYS,
  MIN_ROUNDS,
  MIN_WINDOW_DAYS,
  PROJECT_TYPES,
  buildClause,
  buildKickoffEmail,
  buildSummaryLine,
  clampAmount,
  clampWindowDays,
  isOutsideTypicalRange,
  projectTypeById,
  roundsPhrase,
  typicalRangeText,
  type CurrencyId,
  type PricingMode,
  type ProjectTypeId,
  type RevisionInputs,
} from "@/lib/revisionRounds";

const DISCLAIMER = "Not legal advice; have a lawyer check contracts for your jurisdiction.";

export const REVISION_ROUNDS_FAQS: ReadonlyArray<{ q: string; a: string }> = [
  {
    q: "How many revisions should I include in a video editing contract?",
    a: "Two or three rounds is a common choice for most commercial work. Short social cuts and simple YouTube edits often include one or two. That is typical practice, not a rule, so set the number by the size of the project, how many people review it and what you charge.",
  },
  {
    q: "What counts as a revision round?",
    a: "The clearest definition is one consolidated list of notes from the client, gathered from everyone on their side and sent together. A round starts when you send a cut and ends when the notes for that cut arrive. Writing this into the contract stops three separate emails from using up three rounds.",
  },
  {
    q: "Should I offer unlimited revisions?",
    a: "Many editors avoid it, because with no limit there is no moment where the client has to decide. If you do offer it, tie it to something, such as a feedback window or a final approval date, so the project can still finish.",
  },
  {
    q: "How should I charge for extra rounds?",
    a: "Pick one method and write it down before the work starts. A flat price per extra round is simple for the client to understand. An hourly rate is fairer when rounds vary a lot in size. Either way, confirm the cost in writing before you start the extra work.",
  },
  {
    q: "Is the clause this tool generates legal advice?",
    a: `No. It is a plain-English starting point that you can edit. ${DISCLAIMER}`,
  },
];

const inputClass =
  "w-full border-2 border-[var(--border)] bg-[var(--background)] px-4 py-3 text-base font-bold text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]";
const labelClass = "mb-2 block text-xs font-black tracking-wider uppercase";
const hintClass = "mt-2 text-xs text-[var(--foreground-muted)]";

function ChoiceButton({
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

function Toggle({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  hint: string;
}) {
  const id = useId();
  return (
    <div className="mb-6">
      <label htmlFor={id} className="flex cursor-pointer items-start gap-3">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          className="mt-1 h-5 w-5 shrink-0 accent-[var(--accent)]"
        />
        <span className="text-sm font-bold">{label}</span>
      </label>
      <p className={`${hintClass} pl-8`}>{hint}</p>
    </div>
  );
}

function OutputCard({
  title,
  description,
  text,
  copyLabel,
}: {
  title: string;
  description: string;
  text: string;
  copyLabel: string;
}) {
  return (
    <div className="border-2 border-[var(--border)] bg-[var(--background)]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-[var(--border)] bg-[var(--surface-strong)] p-4 text-[var(--foreground-inverse)]">
        <div className="min-w-0">
          <h3 className="text-lg font-black tracking-tight">{title}</h3>
          <p className="text-xs text-[var(--foreground-subtle)]">{description}</p>
        </div>
        <CopyButton text={text} label={copyLabel} variant="outline" />
      </div>
      <p className="p-4 text-sm leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap md:p-5">
        {text}
      </p>
    </div>
  );
}

function Generator() {
  const id = useId();
  const [inputs, setInputs] = useState<RevisionInputs>(DEFAULT_INPUTS);
  const [windowText, setWindowText] = useState(String(DEFAULT_INPUTS.windowDays));
  const [amountText, setAmountText] = useState(String(DEFAULT_INPUTS.amount));

  const set = <K extends keyof RevisionInputs>(key: K, value: RevisionInputs[K]) =>
    setInputs((current) => ({ ...current, [key]: value }));

  const type = projectTypeById(inputs.projectType);
  const outside = isOutsideTypicalRange(inputs);
  const clause = buildClause(inputs);
  const email = buildKickoffEmail(inputs);
  const emailText = `Subject: ${email.subject}\n\n${email.body}`;
  const summary = buildSummaryLine(inputs);

  function changeProjectType(next: ProjectTypeId) {
    const nextType = projectTypeById(next);
    setInputs((current) => ({
      ...current,
      projectType: next,
      rounds: Math.min(MAX_ROUNDS, Math.max(MIN_ROUNDS, nextType.typicalMax)),
    }));
  }

  function changePricingMode(mode: PricingMode) {
    setInputs((current) => ({ ...current, pricingMode: mode, amount: DEFAULT_AMOUNTS[mode] }));
    setAmountText(String(DEFAULT_AMOUNTS[mode]));
  }

  function changeWindow(text: string) {
    setWindowText(text);
    const parsed = Number.parseInt(text, 10);
    if (!Number.isNaN(parsed)) set("windowDays", clampWindowDays(parsed));
  }

  function changeAmount(text: string) {
    setAmountText(text);
    const parsed = Number.parseFloat(text);
    set("amount", Number.isNaN(parsed) ? 0 : clampAmount(parsed));
  }

  const rounds = Array.from({ length: MAX_ROUNDS - MIN_ROUNDS + 1 }, (_, i) => MIN_ROUNDS + i);

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      {/* Inputs */}
      <form
        className="min-w-0 self-start border-2 border-[var(--border)] bg-[var(--surface-alt)] p-6 md:p-8"
        onSubmit={(event) => event.preventDefault()}
      >
        <h2 className="mb-6 text-2xl font-black tracking-tighter uppercase">Your project</h2>

        <div className="mb-6">
          <label htmlFor={`${id}-type`} className={labelClass}>
            Project type
          </label>
          <select
            id={`${id}-type`}
            value={inputs.projectType}
            onChange={(event) => changeProjectType(event.target.value as ProjectTypeId)}
            className={inputClass}
          >
            {PROJECT_TYPES.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <fieldset className="mb-6 min-w-0">
          <legend className={labelClass}>Included revision rounds</legend>
          <div className="grid grid-cols-5 gap-2">
            {rounds.map((count) => (
              <ChoiceButton
                key={count}
                active={inputs.rounds === count}
                onClick={() => set("rounds", count)}
              >
                {count}
              </ChoiceButton>
            ))}
          </div>
          <p className={hintClass}>
            Common for a {type.label.toLowerCase()}: {typicalRangeText(type)}.
          </p>
        </fieldset>

        <div className="mb-6">
          <label htmlFor={`${id}-window`} className={labelClass}>
            Feedback window, in business days
          </label>
          <input
            id={`${id}-window`}
            type="number"
            inputMode="numeric"
            min={MIN_WINDOW_DAYS}
            max={MAX_WINDOW_DAYS}
            step={1}
            value={windowText}
            onChange={(event) => changeWindow(event.target.value)}
            onBlur={() => setWindowText(String(inputs.windowDays))}
            className={inputClass}
          />
          <p className={hintClass}>
            How long the client has to send notes after each cut. {MIN_WINDOW_DAYS} to{" "}
            {MAX_WINDOW_DAYS}.
          </p>
        </div>

        <fieldset className="mb-6 min-w-0">
          <legend className={labelClass}>Charge for extra rounds</legend>
          <div className="mb-3 grid grid-cols-2 gap-2">
            <ChoiceButton
              active={inputs.pricingMode === "per-round"}
              onClick={() => changePricingMode("per-round")}
            >
              Per round
            </ChoiceButton>
            <ChoiceButton
              active={inputs.pricingMode === "hourly"}
              onClick={() => changePricingMode("hourly")}
            >
              Hourly rate
            </ChoiceButton>
          </div>
          <div className="grid gap-2">
            <div className="min-w-0">
              <label htmlFor={`${id}-amount`} className="sr-only">
                {inputs.pricingMode === "hourly" ? "Hourly rate" : "Price per extra round"}
              </label>
              <input
                id={`${id}-amount`}
                type="number"
                inputMode="decimal"
                min={0}
                step="any"
                value={amountText}
                onChange={(event) => changeAmount(event.target.value)}
                onBlur={() => setAmountText(inputs.amount > 0 ? String(inputs.amount) : "")}
                className={inputClass}
              />
            </div>
            <div className="grid grid-cols-3 gap-2" role="group" aria-label="Currency">
              {CURRENCIES.map((currency: CurrencyId) => (
                <ChoiceButton
                  key={currency}
                  active={inputs.currency === currency}
                  onClick={() => set("currency", currency)}
                >
                  {currency}
                </ChoiceButton>
              ))}
            </div>
          </div>
          <p className={hintClass}>
            Leave it empty to say the price is agreed in writing before extra work starts.
          </p>
        </fieldset>

        <fieldset className="min-w-0">
          <legend className={labelClass}>What counts as a round</legend>
          <Toggle
            checked={inputs.consolidated}
            onChange={(value) => set("consolidated", value)}
            label="All notes in one consolidated list"
            hint="Notes from everyone on the client's side, sent together. Untick it to count each set of notes as a round."
          />
          <Toggle
            checked={inputs.briefChangeBilled}
            onChange={(value) => set("briefChangeBilled", value)}
            label="A change of brief after approval is billed separately"
            hint="Untick it to treat those changes as ordinary revisions that use up a round."
          />
        </fieldset>
      </form>

      {/* Outputs */}
      <div className="min-w-0 space-y-6">
        <div
          className={`border-2 border-[var(--border)] p-5 ${
            outside
              ? "bg-[var(--surface-muted)]"
              : "bg-[var(--accent)] text-[var(--foreground-inverse)]"
          }`}
        >
          <p className="text-lg leading-tight font-black tracking-tight">
            {capitalize(roundsPhrase(inputs.rounds))} for a {type.label.toLowerCase()}.
          </p>
          <p className="mt-2 text-sm font-medium">
            {outside === "above"
              ? `That is more than the ${typicalRangeText(type)} often included for this kind of project. It can be right if the fee reflects it.`
              : outside === "below"
                ? `That is fewer than the ${typicalRangeText(type)} often included for this kind of project. It can work for a tight brief, but tell the client early.`
                : `That sits inside the ${typicalRangeText(type)} often included for this kind of project.`}
          </p>
        </div>

        <OutputCard
          title="Contract clause"
          description="Plain English. Paste into your agreement and edit."
          text={clause}
          copyLabel="Copy clause"
        />
        <OutputCard
          title="Kickoff email"
          description="Explains the revision process to your client."
          text={emailText}
          copyLabel="Copy email"
        />
        <OutputCard
          title="Quote or invoice line"
          description="One line for the quote or the invoice."
          text={summary}
          copyLabel="Copy line"
        />

        <p className="border-2 border-[var(--border)] bg-[var(--background)] p-4 text-sm font-bold">
          {DISCLAIMER}
        </p>
      </div>
    </div>
  );
}

const typicalRows = PROJECT_TYPES.map((type) => ({
  id: type.id,
  label: type.label,
  range: typicalRangeText(type),
  note: type.note,
}));

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export default function RevisionRoundsTool() {
  return (
    <MarketingLayout>
      {/* Hero */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 pt-16 pb-12 md:pt-24 md:pb-16">
        <div className="mx-auto max-w-5xl">
          <h1 className="text-4xl leading-[0.9] font-black tracking-tighter uppercase sm:text-6xl md:text-8xl">
            Video revision
            <br />
            rounds clause.
          </h1>
          <p className="mt-8 max-w-2xl text-xl font-bold md:text-2xl">
            Pick your rounds, your feedback window and your extra-round price. Get a contract
            clause, a kickoff email and a line for your quote.
          </p>
          <p className="mt-4 max-w-2xl text-sm text-[var(--foreground-muted)]">
            Free to use. Everything is generated in your browser. {DISCLAIMER}
          </p>
        </div>
      </section>

      {/* Generator */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 py-12 md:py-16">
        <div className="mx-auto max-w-5xl">
          <Generator />
        </div>
      </section>

      {/* Explainer */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--surface-alt)] px-6 py-16 md:py-24">
        <div className="mx-auto grid max-w-5xl gap-10 lg:grid-cols-2">
          <div>
            <h2 className="mb-6 text-3xl leading-none font-black tracking-tighter uppercase md:text-5xl">
              How many revision rounds should you include?
            </h2>
            <div className="space-y-4 font-medium">
              <p>
                Two or three rounds is a common choice for most commercial work. It is typical
                practice, not a rule. Some editors include one, some include more, and the right
                number depends on the project and the price.
              </p>
              <p>
                What matters more than the number is the definition. A round is easier to count when
                it means one consolidated list of notes, gathered from everyone on the client's side
                and sent together.
              </p>
              <p>
                Put the number, the definition, a feedback window and the price of extra rounds in
                writing before you start. Clients rarely mind a clear process. They mind surprises.
              </p>
              <p>
                Be careful with "unlimited". With no limit, nobody has to decide, and a project can
                drift. If you offer it, tie it to a feedback window or a final approval date.
              </p>
              <p>
                Keep revisions and brief changes apart. A revision adjusts what you already made. A
                new concept, new footage or extra deliverables is new work, and it usually needs its
                own quote.
              </p>
            </div>
          </div>
          <div className="min-w-0">
            <h3 className="mb-4 text-sm font-black tracking-wider uppercase">
              Common rounds by project type
            </h3>
            <div className="border-2 border-[var(--border)] bg-[var(--background)]">
              {typicalRows.map((row, index) => (
                <div
                  key={row.id}
                  className={`p-4 ${
                    index < typicalRows.length - 1 ? "border-b-2 border-[var(--border-subtle)]" : ""
                  }`}
                >
                  <p className="flex items-baseline justify-between gap-3">
                    <span className="font-black">{row.label}</span>
                    <span className="shrink-0 font-black text-[var(--accent)]">{row.range}</span>
                  </p>
                  <p className="mt-1 text-sm text-[var(--foreground-muted)]">{row.note}</p>
                </div>
              ))}
            </div>
            <p className="mt-4 text-sm text-[var(--foreground-muted)]">
              These are common starting points, not rules or a standard. {DISCLAIMER}
            </p>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 py-16 md:py-24">
        <div className="mx-auto max-w-4xl">
          <h2 className="mb-10 text-3xl leading-none font-black tracking-tighter uppercase md:text-5xl">
            FAQ.
          </h2>
          <div className="divide-y-2 divide-[var(--border)] border-y-2 border-[var(--border)]">
            {REVISION_ROUNDS_FAQS.map((faq) => (
              <div key={faq.q} className="py-6">
                <h3 className="text-lg font-black tracking-tight md:text-xl">{faq.q}</h3>
                <p className="mt-2 font-medium text-[var(--foreground-muted)]">{faq.a}</p>
              </div>
            ))}
          </div>
          <p className="mt-6 text-sm text-[var(--foreground-muted)]">
            Need the emails that go with the process? See the{" "}
            <Link
              to="/templates/video-client-feedback-email"
              className="font-bold underline underline-offset-4"
            >
              client feedback email templates
            </Link>
            .
          </p>
        </div>
      </section>

      <ToolCta current="/tools/video-revision-rounds" />
    </MarketingLayout>
  );
}
