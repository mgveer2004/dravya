import { NOT_OBSERVED_OPTION_CODE } from "./question-bank-types.ts";
import { PROFILE_SIGNAL_MATRIX, profileSignalsFor, type ProfileSignals } from "./scoring-signal-matrix.ts";
import {
  DOCTOR_PROFILES,
  type DoctorProfile,
  type DoctorTier,
  type DravyaRelationshipStage,
  type ProfileConfidence,
  type ProfileHysteresisState,
} from "./scoring-profiles.ts";

export * from "./scoring-profiles.ts";
export * from "./scoring-signal-matrix.ts";

/**
 * Step 5A trust-weighted doctor profiling. Every answer counts with weight w = S x R x Q x D:
 *   S  source weight of the answer tag (QUESTION_SOURCE_WEIGHTS),
 *   R  the answering MR's reliability (0.20 .. 1.00, prior 0.70),
 *   Q  the instant quality multiplier (AQ-3 / AQ-1 / CX / CV-2 gates; 0 = quarantined),
 *   D  recency decay 0.5 ^ (age / half-life).
 * Pure and dependency-free (no IO) so unit tests run in milliseconds and every client computes identically.
 */

/* -------------------------------------------------------------------------- */
/* Weights                                                                    */
/* -------------------------------------------------------------------------- */

/** Practice / mindset questions (V1, V2, V4, V5, V6, V8, V9) change slowly. */
export const PRACTICE_HALF_LIFE_DAYS = 90;
/** Brand / prescription / stock questions (V3, V7) go stale fast. */
export const DYNAMIC_HALF_LIFE_DAYS = 45;

const DYNAMIC_STAGES: ReadonlySet<number> = new Set([3, 7]);

const clamp = (value: number, min: number, max: number) => (Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min);
const round = (value: number, digits: number) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

/** The visit stage (1..9) of a `V<n>_Q<m>` code, or null. */
export const stageOfQuestionCode = (questionCode: string): number | null => {
  const match = /^V([1-9])_Q[1-5]$/.exec(questionCode);
  return match ? Number(match[1]) : null;
};

export const recencyHalfLifeDaysFor = (questionCode: string): number =>
  DYNAMIC_STAGES.has(stageOfQuestionCode(questionCode) ?? 0) ? DYNAMIC_HALF_LIFE_DAYS : PRACTICE_HALF_LIFE_DAYS;

/** D = 0.5 ^ (max(0, ageDays) / halfLifeDays). An unknown age or a non-positive half-life carries no weight. */
export function computeRecencyDecayD(ageDays: number, halfLifeDays: number = PRACTICE_HALF_LIFE_DAYS): number {
  if (!Number.isFinite(ageDays) || !Number.isFinite(halfLifeDays) || halfLifeDays <= 0) return 0;
  return 0.5 ** (Math.max(0, ageDays) / halfLifeDays);
}

export interface AnswerWeightFactors {
  sourceWeightS: number;
  mrReliabilityR: number;
  qualityMultiplierQ: number;
  decayD: number;
}

/** w = S x R x Q x D, clamped to [0, 1]. */
export const computeAnswerEffectiveWeight = ({ sourceWeightS, mrReliabilityR, qualityMultiplierQ, decayD }: AnswerWeightFactors): number =>
  clamp(sourceWeightS * mrReliabilityR * qualityMultiplierQ * decayD, 0, 1);

/* -------------------------------------------------------------------------- */
/* MR reliability R                                                           */
/* -------------------------------------------------------------------------- */

export const MR_RELIABILITY_PRIOR = 0.7;
export const MR_RELIABILITY_MIN = 0.2;
export const MR_RELIABILITY_MAX = 1;
/** Rolling evidence window of the recompute engine. */
export const MR_RELIABILITY_WINDOW_DAYS = 60;

/**
 * Rate penalties use `count / (visits + RATE_PSEUDO_VISITS)`, so one bad form out of one visit cannot sink an MR,
 * while a habit across many visits does. Proof bonuses and joint-visit outcomes are per event, capped.
 */
const RATE_PSEUDO_VISITS = 5;
const RATE_PENALTY_WEIGHTS = { clone: 0.5, speedTap: 0.4, contradiction: 0.25, cv2: 0.45, clockTamper: 0.4 } as const;
const JOINT_DISPUTED_PENALTY = { perEvent: 0.1, cap: 0.3 } as const;
/**
 * A mock-location fix is deliberate spoofing, not noise: it costs per event and is never diluted by clean visits, so
 * a repeat spoofer reaches the 0.20 floor within three visits.
 */
const MOCK_GPS_PENALTY = { perEvent: 0.2, cap: 0.6 } as const;
const PROOF_BONUSES = {
  chemistCorroborated: { perEvent: 0.03, cap: 0.15 },
  pobVerified: { perEvent: 0.02, cap: 0.06 },
  jointVerified: { perEvent: 0.05, cap: 0.15 },
} as const;

export interface MrReliabilitySignals {
  /** MET doctor visit logs + MET chemist audits in the window, minus mock-GPS visits (they never dilute a penalty). */
  totalVisitsEvaluated: number;
  /** AQ-3 speed taps (doctor forms and chemist audits). */
  speedTapCount: number;
  /** AQ-1 cloned doctor forms. */
  cloneCount: number;
  /** Doctor forms carrying a CROSS_VISIT_CONFLICT contradiction (CX_4 / CX_7). SOFT_NUDGE codes never count. */
  contradictionCount: number;
  /** Doctor claims quarantined by the CV-2 chemist cross-check. */
  cv2MismatchCount: number;
  /** Doctor prescription claims a clean chemist prescription check (RCPA) agrees with. */
  chemistCorroboratedCount: number;
  /** Clean chemist POB attributed to doctors, or dispensing-doctor POB with clinic stock recorded (never quarantined). */
  pobVerifiedCount: number;
  /** Clean joint visits the ASM confirmed in person, within the configured radius (VERIFIED). */
  jointVerifiedCount: number;
  /**
   * Joint visits the ASM disputed as fake (ASM_DISPUTED). An ASM who confirmed from afar (ASM_AWAY_CONFIRMED), could
   * not attend (SOLO_FALLBACK) or let the window lapse (EXPIRED_SOLO) leaves a neutral solo visit: never counted here.
   */
  jointDisputedCount: number;
  /** Visits submitted with a mock-location GPS fix (MOCK_GPS_DETECTED; always quarantined). */
  mockGpsCount: number;
  /** Doctor forms and chemist audits stamped in the future or submitted before they were opened (CLOCK_SKEW_FUTURE / CLOCK_NEGATIVE_DURATION). */
  clockTamperCount: number;
}

export interface MrReliabilityBreakdown {
  prior: number;
  evidenceVisits: number;
  penalties: {
    speedTap: number;
    clone: number;
    contradiction: number;
    cv2: number;
    clockTamper: number;
    jointDisputed: number;
    mockGps: number;
  };
  bonuses: { chemistCorroborated: number; pobVerified: number; jointVerified: number };
  unclampedR: number;
}

const count = (value: number) => (Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0);
const capped = (events: number, rule: { perEvent: number; cap: number }) => Math.min(rule.cap, events * rule.perEvent);

export function computeMrReliabilityR(signals: MrReliabilitySignals): { reliabilityR: number; breakdown: MrReliabilityBreakdown } {
  const visits = count(signals.totalVisitsEvaluated);
  const rate = (events: number) => count(events) / (visits + RATE_PSEUDO_VISITS);

  const penalties = {
    speedTap: round(RATE_PENALTY_WEIGHTS.speedTap * rate(signals.speedTapCount), 3),
    clone: round(RATE_PENALTY_WEIGHTS.clone * rate(signals.cloneCount), 3),
    contradiction: round(RATE_PENALTY_WEIGHTS.contradiction * rate(signals.contradictionCount), 3),
    cv2: round(RATE_PENALTY_WEIGHTS.cv2 * rate(signals.cv2MismatchCount), 3),
    clockTamper: round(RATE_PENALTY_WEIGHTS.clockTamper * rate(signals.clockTamperCount), 3),
    jointDisputed: round(capped(count(signals.jointDisputedCount), JOINT_DISPUTED_PENALTY), 3),
    mockGps: round(capped(count(signals.mockGpsCount), MOCK_GPS_PENALTY), 3),
  };
  const bonuses = {
    chemistCorroborated: round(capped(count(signals.chemistCorroboratedCount), PROOF_BONUSES.chemistCorroborated), 3),
    pobVerified: round(capped(count(signals.pobVerifiedCount), PROOF_BONUSES.pobVerified), 3),
    jointVerified: round(capped(count(signals.jointVerifiedCount), PROOF_BONUSES.jointVerified), 3),
  };
  const sum = (values: Record<string, number>) => Object.values(values).reduce((total, value) => total + value, 0);
  const unclampedR = round(MR_RELIABILITY_PRIOR - sum(penalties) + sum(bonuses), 3);

  return {
    reliabilityR: round(clamp(unclampedR, MR_RELIABILITY_MIN, MR_RELIABILITY_MAX), 3),
    breakdown: { prior: MR_RELIABILITY_PRIOR, evidenceVisits: visits, penalties, bonuses, unclampedR },
  };
}

/* -------------------------------------------------------------------------- */
/* Doctor profiles + hysteresis                                               */
/* -------------------------------------------------------------------------- */

export const PROFILE_ENTER_SCORE = 60;
export const PROFILE_ENTER_LEAD = 15;
export const PROFILE_KEEP_SCORE = 45;
export const PROFILE_OVERTAKE_LEAD = 15;
export const PROFILE_SECONDARY_SCORE = 45;
export const PROFILE_MIN_STAGES = 2;
export const PROFILE_MIN_EFFECTIVE_ANSWERS = 6;
const ESTABLISHED_MIN_STAGES = 5;
const ESTABLISHED_MIN_ANSWERS = 15;
/**
 * Shrinkage in each profile's score denominator (in units of w). Thin or low-trust evidence cannot reach the enter
 * score, and a profile fades as its answers decay.
 */
const PROFILE_SCORE_SHRINKAGE = 0.5;

export type DoctorProfileScores = Readonly<Record<DoctorProfile, number>>;

export interface WeightedAnswer {
  questionCode: string;
  optionCode: string;
  /** w = S x R x Q x D (see `computeAnswerEffectiveWeight`). */
  effectiveWeight: number;
  /** Days since the answer was captured; the most recent answer of a question drives tier and stage. */
  ageDays: number;
  qualityMultiplierQ?: number;
  isQuarantined?: boolean;
}

export type ChemistRcpaReading = "REGULARLY" | "SOMETIMES" | "NOT_SEEN";

/** Non-answer evidence for tier and stage (recent MET logs and chemist audits). */
export interface DoctorEvidenceSignals {
  /** Highest evidence ladder (0..4) on a recent clean MET visit. */
  maxEvidenceLadder: number | null;
  samplesGiven: boolean;
  /** The latest chemist prescription check for this doctor (DONT_KNOW readings are ignored). */
  latestRcpa: ChemistRcpaReading | null;
  /** POB attributed to this doctor by a chemist, or dispensing POB. */
  hasPob: boolean;
}

export const NO_DOCTOR_EVIDENCE: DoctorEvidenceSignals = { maxEvidenceLadder: null, samplesGiven: false, latestRcpa: null, hasPob: false };

export interface PreviousProfileSnapshot {
  primaryProfile: DoctorProfile | null;
}

export interface DoctorProfileComputation {
  scores: DoctorProfileScores;
  primaryProfile: DoctorProfile | null;
  secondaryProfile: DoctorProfile | null;
  confidence: ProfileConfidence;
  hysteresisState: ProfileHysteresisState;
  tier: DoctorTier;
  dravyaStage: DravyaRelationshipStage;
  effectiveAnswerCount: number;
  distinctStageCount: number;
  totalEffectiveWeight: number;
}

/** An answer that may carry evidence: observed, not quarantined, Q > 0, w > 0, on a profiling question. */
const isEffective = (answer: WeightedAnswer): boolean =>
  answer.isQuarantined !== true &&
  (answer.qualityMultiplierQ ?? 1) > 0 &&
  answer.effectiveWeight > 0 &&
  answer.optionCode !== NOT_OBSERVED_OPTION_CODE &&
  profileSignalsFor(answer.questionCode, answer.optionCode) !== undefined;

const zeroScores = (): Record<DoctorProfile, number> =>
  Object.fromEntries(DOCTOR_PROFILES.map((profile) => [profile, 0])) as Record<DoctorProfile, number>;

/** The strongest signal each profile can earn on each question, over every option of that question. */
const PROFILE_CEILING_BY_QUESTION: ReadonlyMap<string, ProfileSignals> = new Map(
  Object.entries(PROFILE_SIGNAL_MATRIX).map(([questionCode, options]) => {
    const ceiling: Partial<Record<DoctorProfile, number>> = {};
    for (const signals of Object.values(options)) {
      for (const profile of DOCTOR_PROFILES) {
        const value = signals[profile];
        if (value !== undefined && value > (ceiling[profile] ?? 0)) ceiling[profile] = value;
      }
    }
    return [questionCode, ceiling];
  }),
);

/**
 * Independent per-profile normalization:
 *   score(p) = 100 x sum(w x s_p(chosen option)) / (sum(w x max_o s_p(o)) + shrinkage)
 * i.e. how much of what p could have earned on the questions actually answered, p did earn. Profiles never share a
 * denominator, so a doctor can hold a strong primary and a strong secondary at once (scores need not sum to 100).
 */
function profileScores(answers: readonly WeightedAnswer[]): Record<DoctorProfile, number> {
  const earned = zeroScores();
  const possible = zeroScores();
  for (const answer of answers) {
    const signals = profileSignalsFor(answer.questionCode, answer.optionCode) ?? {};
    const ceiling = PROFILE_CEILING_BY_QUESTION.get(answer.questionCode) ?? {};
    for (const profile of DOCTOR_PROFILES) {
      earned[profile] += answer.effectiveWeight * (signals[profile] ?? 0);
      possible[profile] += answer.effectiveWeight * (ceiling[profile] ?? 0);
    }
  }
  const scores = zeroScores();
  for (const profile of DOCTOR_PROFILES) {
    scores[profile] = round(clamp((100 * earned[profile]) / (possible[profile] + PROFILE_SCORE_SHRINKAGE), 0, 100), 1);
  }
  return scores;
}

/** Profiles by score, highest first; ties keep the canonical order. */
export const rankProfiles = (scores: DoctorProfileScores): DoctorProfile[] =>
  [...DOCTOR_PROFILES].sort((a, b) => scores[b] - scores[a] || DOCTOR_PROFILES.indexOf(a) - DOCTOR_PROFILES.indexOf(b));

export interface HysteresisDecision {
  primaryProfile: DoctorProfile | null;
  secondaryProfile: DoctorProfile | null;
  hysteresisState: ProfileHysteresisState;
}

/**
 * Stability rules:
 * - enter: the leader scores >= 60 and leads the runner-up by >= 15;
 * - keep: the current primary stays unless it drops below 45 or a rival leads it by >= 15 (then the enter rule
 *   decides afresh);
 * - secondary: the best non-primary profile scoring >= 45 (only alongside a primary).
 * Without sufficient data there is no primary at all.
 */
export function applyProfileHysteresis(
  scores: DoctorProfileScores,
  previousPrimary: DoctorProfile | null,
  sufficientData: boolean,
): HysteresisDecision {
  const ranked = rankProfiles(scores);
  let primary: DoctorProfile | null = null;

  if (sufficientData) {
    const keepsPrevious =
      previousPrimary !== null &&
      scores[previousPrimary] >= PROFILE_KEEP_SCORE &&
      !ranked.some((rival) => rival !== previousPrimary && scores[rival] - scores[previousPrimary] >= PROFILE_OVERTAKE_LEAD);
    if (keepsPrevious) {
      primary = previousPrimary;
    } else {
      const [leader, runnerUp] = ranked as [DoctorProfile, DoctorProfile];
      if (scores[leader] >= PROFILE_ENTER_SCORE && scores[leader] - scores[runnerUp] >= PROFILE_ENTER_LEAD) primary = leader;
    }
  }

  const secondary = primary === null ? null : (ranked.find((p) => p !== primary && scores[p] >= PROFILE_SECONDARY_SCORE) ?? null);
  let hysteresisState: ProfileHysteresisState;
  if (previousPrimary === null) hysteresisState = primary === null ? "NONE" : "ENTERED";
  else if (primary === null) hysteresisState = "DROPPED";
  else hysteresisState = primary === previousPrimary ? "RETAINED" : "SWITCHED";

  return { primaryProfile: primary, secondaryProfile: secondary, hysteresisState };
}

/* -------------------------------------------------------------------------- */
/* Tier + Dravya relationship stage                                           */
/* -------------------------------------------------------------------------- */

type RxStatus = "REGULAR" | "OCCASIONAL" | "NONE" | "STOPPED";

/** Prescription claims, in the order a later stage overrides an earlier one at equal age. */
const RX_CLAIMS: ReadonlyArray<readonly [string, Readonly<Record<string, RxStatus>>]> = [
  ["V3_Q5", { YES_REGULARLY: "REGULAR", YES_OCCASIONALLY: "OCCASIONAL", NEVER_PRESCRIBED: "NONE", USED_TO_STOPPED: "STOPPED" }],
  ["V6_Q5", { ALREADY_PRESCRIBING: "OCCASIONAL" }],
  ["V7_Q4", { ALREADY_PRESCRIBING: "OCCASIONAL" }],
  ["V9_Q3", { REGULAR_PRESCRIBER: "REGULAR", OCCASIONAL_PRESCRIBER: "OCCASIONAL", PROSPECT_NOT_PRESCRIBING: "NONE", STOPPED_OR_REFUSED: "STOPPED" }],
];

const VOLUME_POINTS: Readonly<Record<string, number>> = { VERY_HIGH_100_PLUS: 3, HIGH_50_100: 2, MODERATE_20_50: 1, LOW_UNDER_20: 0 };
const UNKNOWN_VOLUME_POINTS = 1;
const STAGE_POINTS: Readonly<Record<DravyaRelationshipStage, number>> = {
  UNAWARE: 0,
  AWARE: 0,
  TRIALING: 1,
  ADOPTING: 2,
  ADVOCATE: 2,
  AT_RISK: 0,
};
const TIER_A_POINTS = 4;
const TIER_B_POINTS = 1;

/** The most recent effective answer of each question. */
function latestAnswers(answers: readonly WeightedAnswer[]): Map<string, WeightedAnswer> {
  const latest = new Map<string, WeightedAnswer>();
  for (const answer of answers) {
    const current = latest.get(answer.questionCode);
    if (current === undefined || answer.ageDays < current.ageDays) latest.set(answer.questionCode, answer);
  }
  return latest;
}

function latestRxStatus(latest: ReadonlyMap<string, WeightedAnswer>): RxStatus | null {
  let best: { status: RxStatus; ageDays: number } | null = null;
  for (const [questionCode, statuses] of RX_CLAIMS) {
    const answer = latest.get(questionCode);
    const status = answer === undefined ? undefined : statuses[answer.optionCode];
    if (answer === undefined || status === undefined) continue;
    if (best === null || answer.ageDays <= best.ageDays) best = { status, ageDays: answer.ageDays };
  }
  return best?.status ?? null;
}

export function deriveDravyaStage(answers: readonly WeightedAnswer[], evidence: DoctorEvidenceSignals): DravyaRelationshipStage {
  const effective = answers.filter(isEffective);
  const latest = latestAnswers(effective);
  const option = (questionCode: string) => latest.get(questionCode)?.optionCode;
  const rx = latestRxStatus(latest);
  const prescribing = rx === "REGULAR" || rx === "OCCASIONAL";
  const ladder = evidence.maxEvidenceLadder ?? 0;

  if (rx === "STOPPED" || (prescribing && evidence.latestRcpa === "NOT_SEEN") || (!prescribing && option("V6_Q1") === "NEGATIVE")) {
    return "AT_RISK";
  }
  if (rx === "REGULAR" && evidence.latestRcpa === "REGULARLY") return "ADVOCATE";
  if (prescribing || evidence.latestRcpa === "REGULARLY" || evidence.latestRcpa === "SOMETIMES" || evidence.hasPob) return "ADOPTING";
  if (
    evidence.samplesGiven ||
    ladder >= 3 ||
    ["POSITIVE", "NEUTRAL_AVERAGE", "NOT_USED_YET"].includes(option("V6_Q1") ?? "") ||
    option("V6_Q5") === "READY_TO_TRY" ||
    option("V7_Q4") === "AGREES_READILY"
  ) {
    return "TRIALING";
  }
  if (ladder >= 1 || effective.length > 0) return "AWARE";
  return "UNAWARE";
}

/** Volume (V2_Q1) + relationship stage + a committed / sampled ladder + chemist-seen regular prescriptions. */
export function deriveDoctorTier(answers: readonly WeightedAnswer[], stage: DravyaRelationshipStage, evidence: DoctorEvidenceSignals): DoctorTier {
  const volume = latestAnswers(answers.filter(isEffective)).get("V2_Q1")?.optionCode;
  const points =
    (volume === undefined ? UNKNOWN_VOLUME_POINTS : (VOLUME_POINTS[volume] ?? UNKNOWN_VOLUME_POINTS)) +
    STAGE_POINTS[stage] +
    ((evidence.maxEvidenceLadder ?? 0) >= 3 ? 1 : 0) +
    (evidence.latestRcpa === "REGULARLY" ? 1 : 0);
  if (points >= TIER_A_POINTS) return "A";
  return points >= TIER_B_POINTS ? "B" : "C";
}

/* -------------------------------------------------------------------------- */
/* Full computation                                                           */
/* -------------------------------------------------------------------------- */

export function scoreDoctorProfiles(
  weightedAnswers: readonly WeightedAnswer[],
  previousSnapshot?: PreviousProfileSnapshot | null,
  evidence: DoctorEvidenceSignals = NO_DOCTOR_EVIDENCE,
): DoctorProfileComputation {
  const effective = weightedAnswers.filter(isEffective);
  const distinctStageCount = new Set(effective.map((a) => stageOfQuestionCode(a.questionCode))).size;
  const sufficientData = distinctStageCount >= PROFILE_MIN_STAGES && effective.length >= PROFILE_MIN_EFFECTIVE_ANSWERS;

  const scores = profileScores(effective);
  const decision = applyProfileHysteresis(scores, previousSnapshot?.primaryProfile ?? null, sufficientData);

  let confidence: ProfileConfidence = "INSUFFICIENT_DATA";
  if (sufficientData) {
    const established =
      decision.primaryProfile !== null && distinctStageCount >= ESTABLISHED_MIN_STAGES && effective.length >= ESTABLISHED_MIN_ANSWERS;
    confidence = established ? "ESTABLISHED" : "EMERGING";
  }

  const dravyaStage = deriveDravyaStage(effective, evidence);
  return {
    scores,
    ...decision,
    confidence,
    tier: deriveDoctorTier(effective, dravyaStage, evidence),
    dravyaStage,
    effectiveAnswerCount: effective.length,
    distinctStageCount,
    totalEffectiveWeight: round(effective.reduce((total, a) => total + a.effectiveWeight, 0), 3),
  };
}
