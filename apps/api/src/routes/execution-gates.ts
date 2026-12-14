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
} as const;

/** AQ-3: a doctor profiling form under 40 s, or a chemist audit under 15 s, is a speed tap. */
export const DOCTOR_SPEED_TAP_SECONDS = 40;
export const CHEMIST_SPEED_TAP_SECONDS = 15;
export const SPEED_TAP_Q = 0.3;
/** A contradiction halves Q on the affected answers. */
export const CONTRADICTION_Q_FACTOR = 0.5;

/** Whole seconds between opening and submitting the form (never negative). */
export const formDurationSec = (form: { formOpenedAt: string; formSubmittedAt: string }) =>
  Math.max(0, Math.round((Date.parse(form.formSubmittedAt) - Date.parse(form.formOpenedAt)) / 1000));

/** Q stored in numeric(4, 3) columns. */
export const roundQ = (q: number) => Math.round(q * 1000) / 1000;

/**
 * AQ-1: two same-stage submissions are clones when all 5 option codes match, or 4 of 5 match and the one
 * difference is a NOT_OBSERVED answer on either side.
 */
export function isClonedAnswerSet(current: Readonly<Record<string, string>>, other: Readonly<Record<string, string>>): boolean {
  const codes = Object.keys(current);
  if (codes.length === 0) return false;
  const differing = codes.filter((code) => other[code] !== current[code]);
  if (differing.length === 0) return true;
  if (differing.length > 1 || codes.length - differing.length < 4) return false;
  const code = differing[0]!;
  return current[code] === NOT_OBSERVED_OPTION_CODE || other[code] === NOT_OBSERVED_OPTION_CODE;
}
