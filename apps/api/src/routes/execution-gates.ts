import { NOT_OBSERVED_OPTION_CODE } from "@dravya/shared";

/**
 * Pure Step 4.5 quality rules shared by the doctor and chemist ingestion paths. A gate never rejects or deletes a
 * visit: it lowers the quality multiplier Q and records why.
 */

export const QUALITY_REASONS = {
  SPEED_ENTRY: "AQ_3_SPEED_ENTRY",
  CLONED_ANSWERS: "AQ_1_CLONED_ANSWERS",
  VISIT_9_DISPUTE: "VISIT_9_DISPUTE",
  CHEMIST_CONTRADICTION: "CV_2_CHEMIST_CONTRADICTION",
  MOCK_GPS: "MOCK_GPS_DETECTED",
  CLOCK_SKEW_FUTURE: "CLOCK_SKEW_FUTURE",
  CLOCK_NEGATIVE_DURATION: "CLOCK_NEGATIVE_DURATION",
  STAGE_OUT_OF_SEQUENCE: "STAGE_OUT_OF_SEQUENCE",
} as const;

/** Same tolerance as OCCURRED_AT_IN_FUTURE: a device clock may run up to 5 minutes ahead of the server. */
export const CLOCK_SKEW_TOLERANCE_MS = 5 * 60_000;
/** A physically impossible form timestamp caps Q like a speed tap. */
export const CLOCK_TAMPER_Q = 0.3;

export type FormClockCheck = { futureDated: boolean; negativeDuration: boolean };

/**
 * The two impossible form clocks: stamped beyond the server's now (+ tolerance), or submitted before it was opened.
 * A past timestamp (offline sync) or a long duration (waiting-room draft) is legitimate and never flagged.
 */
export function checkFormClock(form: { formOpenedAt: string; formSubmittedAt: string }, serverNowMs: number): FormClockCheck {
  const opened = Date.parse(form.formOpenedAt);
  const submitted = Date.parse(form.formSubmittedAt);
  const limit = serverNowMs + CLOCK_SKEW_TOLERANCE_MS;
  return { futureDated: opened > limit || submitted > limit, negativeDuration: submitted < opened };
}

/**
 * AQ-3: the form clock runs from the first opening of the visit sheet to the Submit tap. A doctor profiling form
 * (Core Block + 5 answers, about 19 required taps) under 20 s, or a chemist audit (about 7 required taps) under 10 s,
 * leaves roughly a second per tap and no time to read: a speed tap. A fast honest MR filling from memory stays above.
 */
export const DOCTOR_SPEED_TAP_SECONDS = 20;
export const CHEMIST_SPEED_TAP_SECONDS = 10;
export const SPEED_TAP_Q = 0.3;
/** A contradiction halves Q on the affected answers. */
export const CONTRADICTION_Q_FACTOR = 0.5;
/** A CROSS_VISIT_CONFLICT is only held against a prior answer this recent (by real visit time). */
export const CROSS_VISIT_LOOKBACK_DAYS = 90;
const MS_PER_DAY = 86_400_000;

/** The latest trusted answer to one question before the current visit: who gave it and when the visit happened. */
export type PriorAnswer = { optionCode: string; mrId: string; answeredAtMs: number };

/**
 * The prior answers a CX conflict may be raised against: the current MR's own, from the last CROSS_VISIT_LOOKBACK_DAYS
 * before this visit. Another MR's answer (territory split, handover, reliever) or an old one is a changed doctor or a
 * different reading, not this MR contradicting themselves. A question whose latest answer is out never falls back to an
 * older one.
 */
export function ownRecentAnswers(
  history: Readonly<Record<string, PriorAnswer>>,
  current: { mrId: string; occurredAtMs: number },
): Record<string, string> {
  const since = current.occurredAtMs - CROSS_VISIT_LOOKBACK_DAYS * MS_PER_DAY;
  return Object.fromEntries(
    Object.entries(history)
      .filter(([, prior]) => prior.mrId === current.mrId && prior.answeredAtMs >= since)
      .map(([code, prior]) => [code, prior.optionCode]),
  );
}

/** Whole seconds between opening and submitting the form (never negative). */
export const formDurationSec = (form: { formOpenedAt: string; formSubmittedAt: string }) =>
  Math.max(0, Math.round((Date.parse(form.formSubmittedAt) - Date.parse(form.formOpenedAt)) / 1000));

/** Q stored in numeric(4, 3) columns. */
export const roundQ = (q: number) => Math.round(q * 1000) / 1000;

/** One submission's stage answers by question code: the option and the free text typed beside it ("" when none). */
export type CloneAnswerSet = Readonly<Record<string, { optionCode: string; otherText: string }>>;

/** A stage with fewer questions than this is never compared. Every stage has 5 today. */
export const CLONE_MIN_OBSERVED_ANSWERS = 4;

/** Free text compared ignoring case, padding and repeated spaces. */
export const normalizeFreeText = (text: string | null | undefined): string => (text ?? "").trim().toLowerCase().replace(/\s+/g, " ");

const freeTextSignature = (set: CloneAnswerSet, codes: readonly string[]): string =>
  codes
    .map((code) => [code, normalizeFreeText(set[code]!.otherText)] as const)
    .filter(([, text]) => text.length > 0)
    .map(([code, text]) => `${code}=${text}`)
    .join("\n");

/**
 * AQ-1 pair rule (symmetric): every question of the stage is observed on both sides and carries the same option,
 * and the two forms do not both carry free text that differs. A NOT_OBSERVED answer is never a match.
 */
export function isClonedAnswerSet(current: CloneAnswerSet, other: CloneAnswerSet): boolean {
  const codes = Object.keys(current);
  if (codes.length < CLONE_MIN_OBSERVED_ANSWERS || codes.length !== Object.keys(other).length) return false;
  for (const code of codes) {
    const option = current[code]!.optionCode;
    if (option === NOT_OBSERVED_OPTION_CODE || other[code]?.optionCode !== option) return false;
  }
  const mine = freeTextSignature(current, codes);
  const theirs = freeTextSignature(other, codes);
  return mine === "" || theirs === "" || mine === theirs;
}

/**
 * AQ-1 group rule: the earlier submissions to quarantine with the current one. An earlier form is taken only when it
 * clones the current form and at least one other earlier form that does too, so a group needs three forms that all
 * clone each other. Every form of such a group ends quarantined whatever order they arrive in; a coincidental pair
 * never does.
 */
export function findCloneGroup(current: CloneAnswerSet, earlier: ReadonlyArray<{ id: string; answers: CloneAnswerSet }>): string[] {
  const matches = earlier.filter((row) => isClonedAnswerSet(current, row.answers));
  return matches.filter((row) => matches.some((peer) => peer !== row && isClonedAnswerSet(row.answers, peer.answers))).map((row) => row.id);
}
