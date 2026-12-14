import {
  ChemistAuditExecutionSchema,
  detectDoctorContradictions,
  DidNotMeetDetailsSchema,
  DoctorVisitExecutionSchema,
  formatOptionDisplay,
  getQuestionsForStage,
  NOT_OBSERVED_OPTION_CODE,
  QUESTION_BANK,
  QUESTION_BANK_VERSION,
  VISIT_STAGE_TITLES,
  type ChemistAuditExecution,
  type DidNotMeetDetails,
  type DoctorContradiction,
  type DoctorContradictionInput,
  type DoctorVisitExecution,
  type Question,
  type QuestionOption,
  type VisitStage,
} from "@dravya/shared";
import type { z } from "zod";

/**
 * Pure Step 4.5 visit-form engine. No React Native imports: node:test runs this file directly.
 * Soft nudges never block a submit; the payload builders are what accept or reject a form.
 */

export type VisitFormError = { path: string; message: string };

export type ValidationResult<T> = { ok: true; payload: T } | { ok: false; errors: VisitFormError[] };

/** A contradiction warning. `blocksSubmit` is always false: the MR can still commit the visit. */
export type DoctorSoftNudge = DoctorContradiction & { readonly blocksSubmit: false };

export type DoctorAnswerDraft = {
  questionCode: string;
  optionCode: string;
  sourceTag?: string;
  otherText?: string;
  capturedWhatsappNumber?: string;
};

/** The open doctor form, without the submit stamp. Dispensing fields are kept here and stripped at build time. */
export type DoctorVisitDraft = {
  visitStage: number;
  timeSpent: string;
  evidenceLadder: number;
  productsDetailedIds: readonly string[];
  samplesGiven?: readonly { productId: string; units: number }[];
  nextStepAgreed: string;
  dispensingClinicStock?: readonly { productId: string; status: string; shelfUnits?: number | null }[];
  dispensingPobAmountInr?: number;
  answers: readonly DoctorAnswerDraft[];
  visit9Confirmation?: { agreesWithProposedProfile?: boolean; disputeReason?: string };
  privateNote?: string;
  formOpenedAt: string;
};

export type ChemistAuditDraft = Omit<ChemistAuditExecution, "formSubmittedAt">;

export type DidNotMeetDraft = { category: string; reasonCode: string; note?: string };

type ZodIssues = { issues: readonly { path: readonly PropertyKey[]; message: string }[] };

export function toVisitFormErrors(error: ZodIssues): VisitFormError[] {
  return error.issues.map((issue) => ({
    path: issue.path.map((part) => String(part)).join("."),
    message: issue.message,
  }));
}

function finish<T>(schema: z.ZodType<T>, value: unknown): ValidationResult<T> {
  const parsed = schema.safeParse(value);
  return parsed.success ? { ok: true, payload: parsed.data } : { ok: false, errors: toVisitFormErrors(parsed.error) };
}

/** Next profiling stage. 0 opens Visit 1; 9 opens the post-handover visit (10); 10 stays at 10. */
export function resolveDoctorNextVisitStage(completedVisitStage: number): number {
  return Math.min(10, Math.max(1, completedVisitStage + 1));
}

/** Title of a profiling visit (1–9). Stage 10 and anything outside the bank have none. */
export function visitStageTitle(stage: number): string | null {
  if (!Number.isInteger(stage) || stage < 1 || stage > 9) return null;
  return VISIT_STAGE_TITLES[stage as VisitStage];
}

export type StageOptionView = QuestionOption & { display: string };

/** The five questions of a profiling stage, each option already formatted as `Label (explanation)`. */
export function questionsForStage(stage: number): readonly (Question & { options: readonly StageOptionView[] })[] {
  return getQuestionsForStage(stage).map((question) => ({
    ...question,
    options: question.options.map((option) => ({ ...option, display: formatOptionDisplay(option) })),
  }));
}

export function isKnownQuestionCode(code: string): boolean {
  return QUESTION_BANK.some((question) => question.code === code);
}

/**
 * The first survey that covers the chemist's area and has not already been answered for this shop.
 * `null` when none apply or this chemist is already in `completedChemistIds`.
 */
export function getApplicableLaunchSurvey<T extends { areaIds: readonly string[]; completedChemistIds: readonly string[] }>(
  surveys: readonly T[],
  chemistId: string,
  chemistAreaId: string,
): T | null {
  return surveys.find((survey) => survey.areaIds.includes(chemistAreaId) && !survey.completedChemistIds.includes(chemistId)) ?? null;
}

/** User-facing yellow warnings (CX_CORE_TIME, CX_6, CX_8, and the rest). None of them block the submit. */
export function evaluateDoctorSoftNudges(input: DoctorContradictionInput): DoctorSoftNudge[] {
  return detectDoctorContradictions(input).map((warning) => ({ ...warning, blocksSubmit: false }));
}

/**
 * A NOT_OBSERVED choice carries the NOT_OBSERVED source tag and nothing else.
 * A real answer keeps its source tag; omitting it fails validation.
 */
function normalizeDoctorAnswer(answer: DoctorAnswerDraft): Record<string, unknown> {
  if (answer.optionCode === NOT_OBSERVED_OPTION_CODE) {
    return { questionCode: answer.questionCode, optionCode: NOT_OBSERVED_OPTION_CODE, sourceTag: "NOT_OBSERVED" };
  }
  const normalized: Record<string, unknown> = { questionCode: answer.questionCode, optionCode: answer.optionCode };
  if (answer.sourceTag !== undefined && answer.sourceTag.length > 0) normalized.sourceTag = answer.sourceTag;
  if (answer.otherText !== undefined && answer.otherText.trim().length > 0) normalized.otherText = answer.otherText.trim();
  if (answer.capturedWhatsappNumber !== undefined && answer.capturedWhatsappNumber.trim().length > 0) {
    normalized.capturedWhatsappNumber = answer.capturedWhatsappNumber.trim();
  }
  return normalized;
}

/**
 * Point of Business for a doctor lives only on `dispensingPobAmountInr`, and only for a dispensing doctor.
 * Clinic stock is the same gate. Everyone else has those fields removed before validation.
 */
function dispensingFields(draft: DoctorVisitDraft, isDispensingDoctor: boolean): Record<string, unknown> {
  if (!isDispensingDoctor) return {};
  const fields: Record<string, unknown> = {};
  if (draft.dispensingClinicStock !== undefined) fields.dispensingClinicStock = draft.dispensingClinicStock;
  if (draft.dispensingPobAmountInr !== undefined) fields.dispensingPobAmountInr = draft.dispensingPobAmountInr;
  return fields;
}

export function buildValidatedDoctorPayload(
  draft: DoctorVisitDraft,
  options: { isDispensingDoctor: boolean; formSubmittedAt: string },
): ValidationResult<DoctorVisitExecution> {
  return finish(DoctorVisitExecutionSchema, {
    questionBankVersion: QUESTION_BANK_VERSION,
    visitStage: draft.visitStage,
    timeSpent: draft.timeSpent,
    evidenceLadder: draft.evidenceLadder,
    productsDetailedIds: [...draft.productsDetailedIds],
    samplesGiven: draft.samplesGiven ? draft.samplesGiven.map((row) => ({ productId: row.productId, units: row.units })) : [],
    nextStepAgreed: draft.nextStepAgreed,
    ...dispensingFields(draft, options.isDispensingDoctor),
    answers: draft.answers.map(normalizeDoctorAnswer),
    ...(draft.visit9Confirmation !== undefined ? { visit9Confirmation: draft.visit9Confirmation } : {}),
    ...(draft.privateNote !== undefined ? { privateNote: draft.privateNote } : {}),
    formOpenedAt: draft.formOpenedAt,
    formSubmittedAt: options.formSubmittedAt,
  });
}

export function buildValidatedDidNotMeetPayload(draft: DidNotMeetDraft): ValidationResult<DidNotMeetDetails> {
  const candidate = draft.note === undefined ? { category: draft.category, reasonCode: draft.reasonCode } : draft;
  return finish(DidNotMeetDetailsSchema, candidate);
}

/** Chemist Point of Business stays on `pobAmountInr` (its only source). `formSubmittedAt` is stamped here. */
export function buildValidatedChemistPayload(
  draft: ChemistAuditDraft,
  options: { formSubmittedAt: string },
): ValidationResult<ChemistAuditExecution> {
  return finish(ChemistAuditExecutionSchema, { ...draft, formSubmittedAt: options.formSubmittedAt });
}
