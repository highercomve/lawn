// Pure rules for user activation: which step of getting started a person is
// on, whether they look stuck, and which help email (if any) is due. No
// database access here, so the rules are easy to test (activation.vitest.ts).

export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;

/** When each step of getting started first happened for a team (ms). */
export type TeamMilestones = {
  teamId: string;
  teamName: string;
  teamSlug: string;
  role: "owner" | "admin" | "member" | "viewer";
  createdAt: number;
  /** Has a plan right now: a trial, a paid subscription or a comp plan. */
  hasPlan: boolean;
  isComplimentary: boolean;
  billingStatus: string | null;
  /** Unix ms. Trial end for a trialing subscription, or the comp plan's end. */
  planEndsAt: number | null;
  /** End of the team's no-card trial (ms), kept after it ends; null if it never had one. */
  trialEndsAt: number | null;
  checkoutStartedAt: number | null;
  subscribedAt: number | null;
  firstProjectAt: number | null;
  firstUploadAt: number | null;
  firstShareAt: number | null;
  firstClientCommentAt: number | null;
  memberCount: number;
};

export const STAGES = [
  "no_team",
  "no_plan",
  "no_project",
  "no_upload",
  "no_share",
  "no_feedback",
  "activated",
] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_LABELS: Record<Stage, string> = {
  no_team: "Signed up, no team",
  no_plan: "Team, no plan",
  no_project: "Trial, no project",
  no_upload: "Project, no upload",
  no_share: "Uploaded, not shared",
  no_feedback: "Shared, no client comment",
  activated: "Got client feedback",
};

export function teamStage(team: TeamMilestones): Stage {
  if (!team.hasPlan && team.subscribedAt === null) return "no_plan";
  if (team.firstProjectAt === null) return "no_project";
  if (team.firstUploadAt === null) return "no_upload";
  if (team.firstShareAt === null) return "no_share";
  if (team.firstClientCommentAt === null) return "no_feedback";
  return "activated";
}

/** The team a person has got furthest with, or null when they have none. */
export function furthestTeam(teams: TeamMilestones[]): TeamMilestones | null {
  let best: TeamMilestones | null = null;
  for (const team of teams) {
    if (!best || STAGES.indexOf(teamStage(team)) > STAGES.indexOf(teamStage(best))) {
      best = team;
    }
  }
  return best;
}

export function userStage(teams: TeamMilestones[]): Stage {
  const team = furthestTeam(teams);
  return team ? teamStage(team) : "no_team";
}

/** When the person reached the step they're on (ms), to tell how long they've waited. */
export function stageReachedAt(team: TeamMilestones | null, signedUpAt: number): number {
  if (!team) return signedUpAt;
  switch (teamStage(team)) {
    case "no_plan":
      return team.createdAt;
    case "no_project":
      return team.subscribedAt ?? team.createdAt;
    case "no_upload":
      return team.firstProjectAt ?? team.createdAt;
    case "no_share":
      return team.firstUploadAt ?? team.createdAt;
    case "no_feedback":
      return team.firstShareAt ?? team.createdAt;
    default:
      return team.firstClientCommentAt ?? team.createdAt;
  }
}

/** How long a step may take before the person counts as stuck on it. */
const STUCK_AFTER: Record<Stage, number> = {
  no_team: HOUR,
  no_plan: DAY,
  no_project: DAY,
  no_upload: DAY,
  no_share: 2 * DAY,
  no_feedback: 3 * DAY,
  activated: Number.POSITIVE_INFINITY,
};

export type StuckState = { stage: Stage; since: number; hint: string } | null;

const STUCK_HINTS: Record<Stage, string> = {
  no_team: "Signed up but never created a team.",
  no_plan: "No plan: the trial ended or never started.",
  no_project: "Has a plan but no project yet.",
  no_upload: "Created a project but uploaded nothing.",
  no_share: "Uploaded but never sent a review link.",
  no_feedback: "Shared a link but no client has commented yet.",
  activated: "",
};

export function stuckState(teams: TeamMilestones[], signedUpAt: number, now: number): StuckState {
  const team = furthestTeam(teams);
  const stage = team ? teamStage(team) : "no_team";
  const since = stageReachedAt(team, signedUpAt);
  if (now - since < STUCK_AFTER[stage]) return null;
  return { stage, since, hint: STUCK_HINTS[stage] };
}

// --- Help emails -----------------------------------------------------------

export const EMAIL_KINDS = [
  "start_trial",
  "first_upload",
  "first_share",
  "trial_ending",
  "trial_ended",
  "trial_followup",
] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];

/** Each kind goes out at most once; no person gets two help emails within this gap. */
export const EMAIL_MIN_GAP = 20 * HOUR;
/** Don't nudge about a step that has been stuck this long: it's too late to help. */
const EMAIL_MAX_AGE = 10 * DAY;

export type EmailCandidate = {
  kind: EmailKind;
  team: TeamMilestones;
  /** Whole days left on the trial or free plan, for trial_ending. */
  daysLeft?: number;
  /** The plan ends unless they choose one (no card on file), for trial_ending. */
  needsPlan?: boolean;
};

export type PersonForEmail = {
  signedUpAt: number;
  optedOut: boolean;
  isOperator: boolean;
  teams: TeamMilestones[];
  sentKinds: Set<string>;
  lastEmailAt: number | null;
};

/**
 * The help email due for a person now, or null. Only teams the person owns
 * count: an invited teammate isn't the one who has to start the trial.
 */
export function dueEmail(
  person: PersonForEmail,
  now: number,
  startsAt: number,
): EmailCandidate | null {
  if (person.optedOut || person.isOperator) return null;
  if (person.signedUpAt < startsAt) return null;
  if (person.lastEmailAt !== null && now - person.lastEmailAt < EMAIL_MIN_GAP) return null;

  const owned = person.teams.filter((team) => team.role === "owner");
  const team = furthestTeam(owned);
  if (!team) return null;

  const fresh = (since: number, wait: number) => now - since >= wait && now - since < EMAIL_MAX_AGE;
  const unsent = (kind: EmailKind) => !person.sentKinds.has(kind);

  // A trial about to end matters more than the next step.
  if (team.hasPlan && team.planEndsAt !== null && unsent("trial_ending")) {
    const left = team.planEndsAt - now;
    const onTrial = team.isComplimentary || team.billingStatus === "trialing";
    if (onTrial && left > 0 && left <= 2 * DAY) {
      return {
        kind: "trial_ending",
        team,
        daysLeft: Math.max(1, Math.ceil(left / DAY)),
        needsPlan: team.isComplimentary,
      };
    }
  }

  // The no-card trial ended without a plan: say so, then ask once what was missing.
  if (!team.hasPlan && team.trialEndsAt !== null && now >= team.trialEndsAt) {
    const since = now - team.trialEndsAt;
    if (unsent("trial_ended")) {
      return since < 3 * DAY ? { kind: "trial_ended", team } : null;
    }
    if (unsent("trial_followup") && since >= 4 * DAY && since < EMAIL_MAX_AGE) {
      return { kind: "trial_followup", team };
    }
    return null;
  }

  const stage = teamStage(team);
  if (
    stage === "no_plan" &&
    team.trialEndsAt === null &&
    unsent("start_trial") &&
    fresh(team.createdAt, DAY)
  ) {
    return { kind: "start_trial", team };
  }
  if (
    (stage === "no_project" || stage === "no_upload") &&
    unsent("first_upload") &&
    fresh(team.subscribedAt ?? team.createdAt, DAY)
  ) {
    return { kind: "first_upload", team };
  }
  if (stage === "no_share" && unsent("first_share") && team.firstUploadAt !== null) {
    if (fresh(team.firstUploadAt, 2 * DAY)) return { kind: "first_share", team };
  }
  return null;
}
