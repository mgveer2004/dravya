import { z } from "zod";

/**
 * Types and builders for the 9-Visit Doctor Question Bank (Step 4.5, `QUESTION_BANK_VERSION = "v1"`).
 * Pure and dependency-free apart from Zod enums, so the mobile app and the API read the exact same questions.
 */

export const VISIT_STAGES = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
export type VisitStage = (typeof VISIT_STAGES)[number];

export const QUESTION_ORDERS = [1, 2, 3, 4, 5] as const;
export type QuestionOrder = (typeof QUESTION_ORDERS)[number];

/** Every question slot: `V1_Q1` .. `V9_Q5` (45 in total). */
export type QuestionCode = `V${VisitStage}_Q${QuestionOrder}`;

/**
 * OBSERVABLE: something the Medical Representative can see or verify.
 * BEHAVIOUR: how the doctor acts or decides (feeds profiling).
 * JUDGEMENT: tone and Medical Representative accuracy only; never moves the doctor's profile or tier.
 */
export const QUESTION_CATEGORIES = ["OBSERVABLE", "BEHAVIOUR", "JUDGEMENT"] as const;
export const QuestionCategorySchema = z.enum(QUESTION_CATEGORIES);
export type QuestionCategory = z.infer<typeof QuestionCategorySchema>;

export interface QuestionOption {
  code: string;
  /** Plain-English choice text. */
  label: string;
  /** Short plain-English explanation; the app shows it in brackets after the label. */
  hint: string;
  /** The Medical Representative may type a short free-text note with this choice. */
  allowsOtherText?: boolean;
  /** Choosing this option asks the Medical Representative to capture the doctor's WhatsApp number. */
  capturesWhatsapp?: boolean;
}

export interface Question {
  code: QuestionCode;
  visitStage: VisitStage;
  order: QuestionOrder;
  category: QuestionCategory;
  prompt: string;
  /** Always ends with the `NOT_OBSERVED` option. */
  options: readonly QuestionOption[];
  /** The app prepends competitor brand presets (from the product catalog) to `options`. */
  usesDynamicCompetitorPresets?: boolean;
  /** Label for an optional free-text note accepted with any real (non-`NOT_OBSERVED`) answer. */
  optionalOtherTextPrompt?: string;
}

export const NOT_OBSERVED_OPTION_CODE = "NOT_OBSERVED";

export const NOT_OBSERVED_OPTION: QuestionOption = {
  code: NOT_OBSERVED_OPTION_CODE,
  label: "Not observed / Cannot confirm yet",
  hint: "Select this if you did not see or hear enough to answer honestly",
};

/** Builds one option (`hint` is the short explanation shown in brackets). */
export const option = (
  code: string,
  label: string,
  hint: string,
  flags: { allowsOtherText?: true; capturesWhatsapp?: true } = {},
): QuestionOption => ({ code, label, hint, ...flags });

/** Text the app shows for an option: the label followed by its explanation in brackets. */
export const formatOptionDisplay = (o: Pick<QuestionOption, "label" | "hint">) => `${o.label} (${o.hint})`;

/** Builds a question; the `NOT_OBSERVED` option is always appended so no question can ever omit it. */
export const defineQuestion = (
  code: QuestionCode,
  category: QuestionCategory,
  prompt: string,
  options: readonly QuestionOption[],
  extras: Pick<Question, "usesDynamicCompetitorPresets" | "optionalOtherTextPrompt"> = {},
): Question => ({
  code,
  visitStage: Number(code.slice(1, 2)) as VisitStage,
  order: Number(code.slice(4, 5)) as QuestionOrder,
  category,
  prompt,
  options: [...options, NOT_OBSERVED_OPTION],
  ...extras,
});
