import { z } from "zod";
import { type Question, type QuestionCode, type VisitStage } from "./question-bank-types.ts";
import { VISIT_1_QUESTIONS, VISIT_2_QUESTIONS, VISIT_3_QUESTIONS } from "./question-bank-visits-1-3.ts";
import { VISIT_4_QUESTIONS, VISIT_5_QUESTIONS, VISIT_6_QUESTIONS } from "./question-bank-visits-4-6.ts";
import { VISIT_7_QUESTIONS, VISIT_8_QUESTIONS, VISIT_9_QUESTIONS } from "./question-bank-visits-7-9.ts";

export * from "./question-bank-types.ts";

/**
 * The 9-Visit Doctor Question Bank (Step 4.5): 45 questions, five per visit (`V1_Q1` .. `V9_Q5`).
 * Every question ends with a `NOT_OBSERVED` option. Plain English only, with a short explanation on every option.
 * Any change to wording or option codes needs a new `QUESTION_BANK_VERSION`.
 */
export const QUESTION_BANK_VERSION = "v1" as const;
export const QuestionBankVersionSchema = z.literal(QUESTION_BANK_VERSION);

export const VISIT_STAGE_TITLES: Readonly<Record<VisitStage, string>> = {
  1: "Who Is This Doctor?",
  2: "What Does Their Practice Look Like?",
  3: "What Do They Prescribe Now?",
  4: "How Does This Doctor Decide?",
  5: "What Is Blocking Them?",
  6: "How Did the Trial Go?",
  7: "What Will Make Them Switch?",
  8: "How Do We Stay Connected?",
  9: "Final Verification and Handover",
};

export const QUESTION_BANK: readonly Question[] = [
  ...VISIT_1_QUESTIONS,
  ...VISIT_2_QUESTIONS,
  ...VISIT_3_QUESTIONS,
  ...VISIT_4_QUESTIONS,
  ...VISIT_5_QUESTIONS,
  ...VISIT_6_QUESTIONS,
  ...VISIT_7_QUESTIONS,
  ...VISIT_8_QUESTIONS,
  ...VISIT_9_QUESTIONS,
];

/** Every valid question code, in bank order. */
export const QUESTION_CODES = QUESTION_BANK.map((question) => question.code) as readonly QuestionCode[];

const QUESTIONS_BY_CODE: ReadonlyMap<string, Question> = new Map(QUESTION_BANK.map((question) => [question.code, question]));

/** The five questions of a visit stage (1 to 9), in order. Any other stage (e.g. 10) has none. */
export const getQuestionsForStage = (stage: number): readonly Question[] =>
  QUESTION_BANK.filter((question) => question.visitStage === stage);

export const getQuestionByCode = (code: string): Question | undefined => QUESTIONS_BY_CODE.get(code);

export const QuestionCodeSchema = z.string().refine((code) => QUESTIONS_BY_CODE.has(code), {
  message: "Unknown question code",
});

/**
 * V3_Q1 competitor presets come from the product catalog (`defaultCompetitors`). The app sends one as
 * `PRESET:<brand name>`; the server checks the brand against the catalog.
 */
export const COMPETITOR_PRESET_PREFIX = "PRESET:";
export const COMPETITOR_PRESET_NAME_MAX_LENGTH = 120;

export const toCompetitorPresetOptionCode = (brandName: string) => `${COMPETITOR_PRESET_PREFIX}${brandName.trim()}`;

export const isCompetitorPresetOptionCode = (optionCode: string) =>
  optionCode.startsWith(COMPETITOR_PRESET_PREFIX) &&
  optionCode.slice(COMPETITOR_PRESET_PREFIX.length).trim().length > 0 &&
  optionCode.length <= COMPETITOR_PRESET_PREFIX.length + COMPETITOR_PRESET_NAME_MAX_LENGTH;

/** True when `optionCode` is one of the question's fixed options, or a dynamic competitor preset where allowed. */
export const isValidOptionCode = (question: Question, optionCode: string): boolean =>
  question.options.some((option) => option.code === optionCode) ||
  (question.usesDynamicCompetitorPresets === true && isCompetitorPresetOptionCode(optionCode));

/**
 * How much each answer source counts as evidence when the profile is built.
 * `NOT_OBSERVED` answers carry no weight.
 */
export const QUESTION_SOURCE_WEIGHTS = {
  SAW_MYSELF: 0.9,
  DOCTOR_SAID: 0.8,
  CHEMIST_STAFF: 0.7,
  MY_IMPRESSION: 0.4,
  NOT_OBSERVED: 0.0,
} as const;

export const ANSWER_SOURCE_TAGS = ["SAW_MYSELF", "DOCTOR_SAID", "CHEMIST_STAFF", "MY_IMPRESSION", "NOT_OBSERVED"] as const;
export const AnswerSourceTagSchema = z.enum(ANSWER_SOURCE_TAGS);
export type AnswerSourceTag = z.infer<typeof AnswerSourceTagSchema>;
/** The four tags a real (non-`NOT_OBSERVED`) answer must carry. */
export type RealAnswerSourceTag = Exclude<AnswerSourceTag, "NOT_OBSERVED">;
