/**
 * Doctor answer contradiction detector (Step 4.5). Pure and dependency-free. The API runs it on every met doctor
 * form: CROSS_VISIT_CONFLICT codes lower Q, SOFT_NUDGE codes become silent manager coaching notes. The MR never sees
 * either.
 *
 * Rules look at the historical answers merged with the current form (current wins), but a rule only fires when
 * the current form touches one of its questions, so an old conflict is not repeated on every later visit.
 */

export const CONTRADICTION_CODES = [
  "CX_1",
  "CX_2",
  "CX_3",
  "CX_4",
  "CX_5",
  "CX_6",
  "CX_7",
  "CX_8",
  "CX_CORE_TIME",
] as const;
export type ContradictionCode = (typeof CONTRADICTION_CODES)[number];

/**
 * SOFT_NUDGE: a plausible-but-odd combination. Stored on the answer's conflict_codes with zero penalty (Q, quarantine,
 * R and KPIs untouched) and shown only to managers as an EOD coaching note. CROSS_VISIT_CONFLICT: two answers that
 * cannot both be true; the server halves Q on the current answers and counts it toward R (same MR, recent prior
 * answer only; see recordDoctorVisit).
 */
export type ContradictionSeverity = "SOFT_NUDGE" | "CROSS_VISIT_CONFLICT";

export interface DoctorContradiction {
  code: ContradictionCode;
  questionCodes: readonly string[];
  message: string;
  severity: ContradictionSeverity;
}

export interface DoctorContradictionInput {
  /** `questionCode -> optionCode` answered on the form being filled in. */
  currentAnswers: Readonly<Record<string, string>>;
  /** `questionCode -> optionCode` from earlier visits. */
  historicalAnswers: Readonly<Record<string, string>>;
  coreBlock: {
    timeSpent: string;
    evidenceLadder: number;
    /** True when the doctor has any earlier Point of Business or samples on record. */
    hasPobOrSamplesHistory: boolean;
  };
  hasDoctorWhatsappNumber: boolean;
}

interface Rule {
  code: ContradictionCode;
  questionCodes: readonly string[];
  severity: ContradictionSeverity;
  message: string;
  /** `answer(code)` returns the merged option for a question; `input` carries the core block and flags. */
  applies: (answer: (code: string) => string | undefined, input: DoctorContradictionInput) => boolean;
}

const RULES: readonly Rule[] = [
  {
    code: "CX_1",
    questionCodes: ["V2_Q1", "V4_Q3"],
    severity: "SOFT_NUDGE",
    message:
      "This doctor sees more than 100 patients a day but gave you five minutes or more. Please double-check both answers.",
    applies: (answer) => answer("V2_Q1") === "VERY_HIGH_100_PLUS" && answer("V4_Q3") === "FIVE_PLUS_MIN",
  },
  {
    code: "CX_2",
    questionCodes: ["V1_Q5", "V5_Q5"],
    severity: "SOFT_NUDGE",
    message:
      "The doctor was completely dismissive at Visit 1 but now seems very interested, with no samples or Point of Business on record. Please confirm this change.",
    applies: (answer, input) =>
      answer("V1_Q5") === "COMPLETELY_DISMISSIVE" &&
      answer("V5_Q5") === "VERY_INTERESTED" &&
      !input.coreBlock.hasPobOrSamplesHistory,
  },
  {
    code: "CX_3",
    questionCodes: ["V3_Q5", "V6_Q1"],
    severity: "SOFT_NUDGE",
    message:
      "The doctor writes Dravya regularly, but no samples were given and there is no Point of Business on record. Please check both answers.",
    applies: (answer, input) =>
      answer("V3_Q5") === "YES_REGULARLY" && answer("V6_Q1") === "NO_SAMPLES_GIVEN" && !input.coreBlock.hasPobOrSamplesHistory,
  },
  {
    code: "CX_4",
    questionCodes: ["V2_Q5", "V3_Q3"],
    severity: "CROSS_VISIT_CONFLICT",
    message: "The doctor is very loyal to current companies but also switches brands easily. Please check both answers.",
    applies: (answer) => answer("V2_Q5") === "VERY_LOYAL" && answer("V3_Q3") === "SWITCHES_EASILY",
  },
  {
    code: "CX_5",
    questionCodes: ["V5_Q1", "V3_Q2"],
    severity: "SOFT_NUDGE",
    message:
      "Patients are not price-sensitive, yet the doctor mostly writes low-cost or salt-name medicines. Please check both answers.",
    applies: (answer) =>
      answer("V5_Q1") === "LOW" && (answer("V3_Q2") === "MOSTLY_GENERICS" || answer("V3_Q2") === "SALT_NAME_ONLY"),
  },
  {
    code: "CX_6",
    questionCodes: ["V8_Q4", "V8_Q5"],
    severity: "SOFT_NUDGE",
    message: "The doctor is clearly warming up to you, but the conversation is tense or difficult. Please check both answers.",
    applies: (answer) => answer("V8_Q4") === "CLEARLY_WARMING_UP" && answer("V8_Q5") === "TENSE_DIFFICULT",
  },
  {
    code: "CX_7",
    questionCodes: ["V7_Q4", "V9_Q3"],
    severity: "CROSS_VISIT_CONFLICT",
    message:
      "At Visit 7 the doctor was already writing Dravya, but now the doctor is marked as not prescribing yet. Please confirm.",
    applies: (answer) => answer("V7_Q4") === "ALREADY_PRESCRIBING" && answer("V9_Q3") === "PROSPECT_NOT_PRESCRIBING",
  },
  {
    code: "CX_8",
    questionCodes: ["V8_Q1"],
    severity: "SOFT_NUDGE",
    message: "You chose WhatsApp, but there is no WhatsApp number on file for this doctor. Please capture the number.",
    applies: (answer, input) => answer("V8_Q1") === "WHATSAPP" && !input.hasDoctorWhatsappNumber,
  },
  {
    // Visit 4 only: V4_Q3 must be on the current form, so a Visit 5+ Core Block is never compared with an old answer.
    code: "CX_CORE_TIME",
    questionCodes: ["V4_Q3"],
    severity: "SOFT_NUDGE",
    message:
      "You spent under one minute with the doctor today, but the doctor usually gives five minutes or more. Please check the time spent.",
    applies: (_answer, input) => input.coreBlock.timeSpent === "UNDER_1_MIN" && input.currentAnswers.V4_Q3 === "FIVE_PLUS_MIN",
  },
];

/** The codes the server penalises (Q x 0.5 and the R contradiction count). */
export const CROSS_VISIT_CONFLICT_CODES: readonly ContradictionCode[] = RULES.filter(
  (rule) => rule.severity === "CROSS_VISIT_CONFLICT",
).map((rule) => rule.code);

/** The zero-penalty codes: recorded on conflict_codes and surfaced only as manager coaching notes. */
export const SOFT_NUDGE_CODES: readonly ContradictionCode[] = RULES.filter((rule) => rule.severity === "SOFT_NUDGE").map(
  (rule) => rule.code,
);

/**
 * The rule behind a stored code, or null for anything else found on conflict_codes (e.g. CV_2_CHEMIST_CONTRADICTION).
 */
export const contradictionRuleOf = (code: string): Omit<DoctorContradiction, "questionCodes"> | null => {
  const rule = RULES.find((candidate) => candidate.code === code);
  return rule ? { code: rule.code, message: rule.message, severity: rule.severity } : null;
};

export const detectDoctorContradictions = (input: DoctorContradictionInput): DoctorContradiction[] => {
  const merged: Record<string, string> = { ...input.historicalAnswers, ...input.currentAnswers };
  const answer = (code: string): string | undefined => merged[code];

  const found: DoctorContradiction[] = [];
  for (const rule of RULES) {
    const touchesCurrentForm = rule.questionCodes.some((code) => input.currentAnswers[code] !== undefined);
    if (touchesCurrentForm && rule.applies(answer, input)) {
      found.push({ code: rule.code, questionCodes: rule.questionCodes, message: rule.message, severity: rule.severity });
    }
  }
  return found;
};
