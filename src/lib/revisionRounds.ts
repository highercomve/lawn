// Pure text generation for the revision rounds tool. It turns a few choices
// into a contract clause, a kickoff email and a one-line quote summary. The
// wording is general guidance, not legal advice, and the page says so.

export const MIN_ROUNDS = 1;
export const MAX_ROUNDS = 5;
export const MIN_WINDOW_DAYS = 1;
export const MAX_WINDOW_DAYS = 30;
export const MAX_AMOUNT = 100000;

export type ProjectTypeId = "social" | "corporate" | "music" | "wedding" | "commercial" | "youtube";

export type ProjectType = {
  id: ProjectTypeId;
  label: string;
  /** What the clause calls the finished work, e.g. "the corporate video". */
  deliverable: string;
  /** A common range of included rounds. Typical practice, not a rule. */
  typicalMin: number;
  typicalMax: number;
  note: string;
};

export const PROJECT_TYPES: readonly ProjectType[] = [
  {
    id: "social",
    label: "Social cut",
    deliverable: "social cut",
    typicalMin: 1,
    typicalMax: 2,
    note: "Short pieces with a quick brief usually need fewer rounds, and one or two is a common choice.",
  },
  {
    id: "corporate",
    label: "Corporate video",
    deliverable: "corporate video",
    typicalMin: 2,
    typicalMax: 3,
    note: "Several people often need to sign off, so two or three rounds is a common choice.",
  },
  {
    id: "music",
    label: "Music video",
    deliverable: "music video",
    typicalMin: 2,
    typicalMax: 3,
    note: "Two or three rounds is a common choice. Agree early who has the final say, such as the artist or the label.",
  },
  {
    id: "wedding",
    label: "Wedding film",
    deliverable: "wedding film",
    typicalMin: 1,
    typicalMax: 2,
    note: "Many wedding editors include one or two rounds, because the story is set by what was filmed on the day.",
  },
  {
    id: "commercial",
    label: "Commercial",
    deliverable: "commercial",
    typicalMin: 2,
    typicalMax: 3,
    note: "Two or three rounds is common for commercial work, and agencies and brands often send notes from more than one person.",
  },
  {
    id: "youtube",
    label: "YouTube video",
    deliverable: "YouTube video",
    typicalMin: 1,
    typicalMax: 2,
    note: "One or two rounds is a common choice, especially on a regular series where the format is already set.",
  },
];

export type CurrencyId = "USD" | "EUR" | "GBP";
export const CURRENCIES: readonly CurrencyId[] = ["USD", "EUR", "GBP"];

export type PricingMode = "per-round" | "hourly";

export type RevisionInputs = {
  projectType: ProjectTypeId;
  rounds: number;
  /** Business days the client has to send notes after each cut. */
  windowDays: number;
  pricingMode: PricingMode;
  /** Price per extra round, or per hour, in the chosen currency. */
  amount: number;
  currency: CurrencyId;
  /** True when a round means one consolidated list of notes. */
  consolidated: boolean;
  /** True when a change of brief after approval is quoted and billed separately. */
  briefChangeBilled: boolean;
};

export const DEFAULT_INPUTS: RevisionInputs = {
  projectType: "corporate",
  rounds: 2,
  windowDays: 5,
  pricingMode: "per-round",
  amount: 150,
  currency: "USD",
  consolidated: true,
  briefChangeBilled: true,
};

export const DEFAULT_AMOUNTS: Record<PricingMode, number> = {
  "per-round": 150,
  hourly: 50,
};

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five"];

export function projectTypeById(id: ProjectTypeId): ProjectType {
  return PROJECT_TYPES.find((type) => type.id === id) ?? PROJECT_TYPES[1];
}

export function clampRounds(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_INPUTS.rounds;
  return Math.min(MAX_ROUNDS, Math.max(MIN_ROUNDS, Math.round(value)));
}

export function clampWindowDays(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_INPUTS.windowDays;
  return Math.min(MAX_WINDOW_DAYS, Math.max(MIN_WINDOW_DAYS, Math.round(value)));
}

/** Negative or non-numeric amounts become 0, which the text treats as "not set". */
export function clampAmount(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(MAX_AMOUNT, Math.round(value * 100) / 100);
}

export function formatMoney(amount: number, currency: CurrencyId): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function roundsWord(count: number): string {
  return NUMBER_WORDS[count] ?? String(count);
}

export function roundsPhrase(count: number): string {
  return `${roundsWord(count)} ${count === 1 ? "round" : "rounds"}`;
}

export function businessDaysPhrase(days: number): string {
  return `${days} business ${days === 1 ? "day" : "days"}`;
}

export function typicalRangeText(type: ProjectType): string {
  return type.typicalMin === type.typicalMax
    ? `${type.typicalMin}`
    : `${type.typicalMin} to ${type.typicalMax}`;
}

/** True when the chosen number of rounds sits outside the common range. */
export function isOutsideTypicalRange(inputs: RevisionInputs): "below" | "above" | null {
  const type = projectTypeById(inputs.projectType);
  if (inputs.rounds < type.typicalMin) return "below";
  if (inputs.rounds > type.typicalMax) return "above";
  return null;
}

export function normalizeInputs(inputs: RevisionInputs): RevisionInputs {
  return {
    ...inputs,
    projectType: projectTypeById(inputs.projectType).id,
    rounds: clampRounds(inputs.rounds),
    windowDays: clampWindowDays(inputs.windowDays),
    amount: clampAmount(inputs.amount),
  };
}

/** "$150 per additional round", "$50 per hour", or a fallback when no price is set. */
function priceUnit(inputs: RevisionInputs): string {
  const unit = inputs.pricingMode === "hourly" ? "per hour" : "per additional round";
  if (inputs.amount <= 0) {
    return inputs.pricingMode === "hourly"
      ? "an hourly rate agreed in writing before the work starts"
      : "a price agreed in writing before the work starts";
  }
  return `${formatMoney(inputs.amount, inputs.currency)} ${unit}`;
}

export function buildClause(raw: RevisionInputs): string {
  const inputs = normalizeInputs(raw);
  const type = projectTypeById(inputs.projectType);
  const included = roundsPhrase(inputs.rounds);

  const includedClause = `1. Included revisions. The project fee includes ${included} of revisions to the ${type.deliverable}.`;

  const round = inputs.consolidated
    ? "2. What counts as a round. A round is one consolidated list of notes from the Client, gathered from everyone involved on the Client's side and sent together in a single message or review link. Notes that arrive in separate pieces are combined and count as one round. Notes that arrive after the Editor has started work on a round are held for the next round."
    : "2. What counts as a round. A round is each set of notes the Client sends after reviewing a cut. Every separate set of notes counts as one round, so the Client is encouraged to gather everything and send it together.";

  const window = `3. Feedback window. The Client will send notes within ${businessDaysPhrase(inputs.windowDays)} of receiving each cut. If notes have not arrived by then, the Editor may reschedule the project, and the delivery date moves to the next time the Editor has available.`;

  const extra =
    inputs.pricingMode === "hourly"
      ? `4. Additional rounds. Any round beyond the ${included} included is billed at ${priceUnit(inputs)}, for the time actually spent. The Editor will confirm the estimate in writing before starting.`
      : `4. Additional rounds. Any round beyond the ${included} included is billed at ${priceUnit(inputs)}. The Editor will confirm the cost in writing before starting.`;

  const brief = inputs.briefChangeBilled
    ? "5. Changes to the brief. A change to the brief after a cut has been approved, such as a new concept, new footage, a different structure or extra deliverables, is not a revision. It is quoted and billed separately."
    : "5. Changes to the brief. Changes to the brief after a cut has been approved are handled as revisions and count towards the included rounds.";

  return ["Revisions", includedClause, round, window, extra, brief].join("\n\n");
}

export function buildKickoffEmail(raw: RevisionInputs): { subject: string; body: string } {
  const inputs = normalizeInputs(raw);
  const included = roundsPhrase(inputs.rounds);

  const roundLine = inputs.consolidated
    ? "A round is one combined list of notes from everyone on your side. Please gather the notes first and send them together, with a timecode or a comment on the exact moment for each one."
    : "A round is each set of notes you send after watching a cut. Gathering everyone's notes and sending them together keeps your rounds from being used up by small lists.";

  const extraPrice =
    inputs.amount <= 0
      ? inputs.pricingMode === "hourly"
        ? "Extra rounds are billed at an hourly rate, and I will confirm the estimate with you in writing before I start."
        : "Extra rounds are billed at a price we agree in writing before I start."
      : inputs.pricingMode === "hourly"
        ? `Extra rounds are billed at ${formatMoney(inputs.amount, inputs.currency)} per hour for the time spent, and I will confirm the estimate with you in writing before I start.`
        : `Extra rounds are ${formatMoney(inputs.amount, inputs.currency)} each, and I will confirm in writing before I start.`;

  const briefLine = inputs.briefChangeBilled
    ? "If the brief changes after you have approved a cut, for example a new concept, new footage or extra deliverables, I will quote that separately instead of counting it as a revision."
    : "If the brief changes after you have approved a cut, I will treat it as a revision and it will count towards your rounds.";

  const body = [
    "Hi [client name],",
    "Thanks again for choosing me for [project name]. Before I start, here is a short note on how revisions work, so there are no surprises later.",
    [
      `- Your project includes ${included} of revisions.`,
      `- ${roundLine}`,
      `- Please send your notes within ${businessDaysPhrase(inputs.windowDays)} of receiving each cut. If that will be difficult, tell me and we will agree a date that works. Otherwise I may need to move your project to my next free slot.`,
      `- ${extraPrice}`,
      `- ${briefLine}`,
    ].join("\n"),
    "I will send each cut as a review link, so you can leave your notes on the exact point of the video.",
    "If anything here does not work for you, reply and we can talk it through before we start.",
    "Thanks,\n[your name]",
  ].join("\n\n");

  return { subject: "How revisions work on [project name]", body };
}

export function buildSummaryLine(raw: RevisionInputs): string {
  const inputs = normalizeInputs(raw);
  const roundText = inputs.consolidated
    ? "one consolidated list of notes per round"
    : "each set of notes counts as a round";

  const extra =
    inputs.amount <= 0
      ? "Extra rounds billed at a rate agreed in writing."
      : inputs.pricingMode === "hourly"
        ? `Extra rounds billed at ${formatMoney(inputs.amount, inputs.currency)}/hour.`
        : `Extra rounds billed at ${formatMoney(inputs.amount, inputs.currency)} each.`;

  const brief = inputs.briefChangeBilled
    ? "Brief changes after approval are quoted separately."
    : "Brief changes after approval count towards the included rounds.";

  const included = roundsPhrase(inputs.rounds);
  return `Includes ${included} of revisions (${roundText}, sent within ${businessDaysPhrase(inputs.windowDays)}). ${extra} ${brief}`;
}
