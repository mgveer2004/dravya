import { z } from "zod";
import { FormTimestampSchema, PobAmountInrSchema, PrivateNoteSchema, ShelfStockListSchema } from "./execution-common.ts";
import {
  AnswerSourceTagSchema,
  NOT_OBSERVED_OPTION_CODE,
  QuestionBankVersionSchema,
  getQuestionByCode,
  getQuestionsForStage,
  isValidOptionCode,
} from "./question-bank.ts";

export * from "./execution-common.ts";

/**
 * Step 4.5 doctor visit execution: the Doctor Core Block plus the five answers of the visit stage, and the
 * upgraded Did Not Meet details. Every object is strict (unknown keys are rejected). Whether the doctor is a
 * Dispensing Doctor, and whether products / samples belong to the Medical Representative's catalog, is checked
 * server-side; the shapes here only enforce what the form itself can guarantee.
 */

/** Stages 1 to 9 are the profiling visits; stage 10 is every visit after the handover (no profiling questions). */
export const PROFILING_VISIT_STAGE_MAX = 9;
export const POST_HANDOVER_VISIT_STAGE = 10;

export const TIME_SPENT_VALUES = ["UNDER_1_MIN", "ONE_TO_THREE_MIN", "THREE_TO_FIVE_MIN", "OVER_5_MIN"] as const;
export const TimeSpentSchema = z.enum(TIME_SPENT_VALUES);
export type TimeSpent = z.infer<typeof TimeSpentSchema>;

/** 0 = Cut short / Refused, 1 = Received, 2 = Engaged, 3 = Sampled, 4 = Committed. */
export const EvidenceLadderSchema = z.number().int().min(0).max(4);
export type EvidenceLadder = z.output<typeof EvidenceLadderSchema>;

export const NEXT_STEP_AGREED_VALUES = ["FOLLOW_UP_VISIT", "TRIAL_CHECK", "SEND_WHATSAPP_MATERIAL", "CME_INVITE", "NONE"] as const;
export const NextStepAgreedSchema = z.enum(NEXT_STEP_AGREED_VALUES);
export type NextStepAgreed = z.infer<typeof NextStepAgreedSchema>;

export const PRODUCTS_DETAILED_MAX = 3;
export const SAMPLE_UNITS_MAX = 500;
export const SAMPLES_GIVEN_MAX_ROWS = 20;

export const SampleGivenSchema = z.strictObject({
  productId: z.uuid(),
  units: z.number().int().min(1).max(SAMPLE_UNITS_MAX),
});
export type SampleGiven = z.output<typeof SampleGivenSchema>;

/* -------------------------------------------------------------------------- */
/* Stage answers                                                              */
/* -------------------------------------------------------------------------- */

export const OTHER_TEXT_MAX_LENGTH = 200;
export const OTHER_OPTION_CODE = "OTHER";
export const OTHER_TEXT_MIN_LENGTH = 2;

const whatsappNumberSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9 -]{5,17}[0-9]$/, "Invalid WhatsApp number");

/**
 * One answered question. `sourceTag` says how the Medical Representative knows the answer.
 * - `NOT_OBSERVED` and the `NOT_OBSERVED` source tag always go together.
 * - Every real answer carries SAW_MYSELF, DOCTOR_SAID, CHEMIST_STAFF or MY_IMPRESSION.
 * - Option codes must belong to the question (V3_Q1 also accepts a `PRESET:<brand>` competitor preset).
 */
export const DoctorAnswerSchema = z
  .strictObject({
    questionCode: z.string().trim().min(1).max(16),
    optionCode: z.string().trim().min(1).max(160),
    sourceTag: AnswerSourceTagSchema,
    otherText: z.string().trim().min(1).max(OTHER_TEXT_MAX_LENGTH).optional(),
    capturedWhatsappNumber: whatsappNumberSchema.optional(),
  })
  .superRefine((answer, ctx) => {
    const question = getQuestionByCode(answer.questionCode);
    if (question === undefined) {
      ctx.addIssue({ code: "custom", path: ["questionCode"], message: "Unknown question code" });
      return;
    }
    if (!isValidOptionCode(question, answer.optionCode)) {
      ctx.addIssue({ code: "custom", path: ["optionCode"], message: `Unknown option for ${question.code}` });
      return;
    }

    const notObserved = answer.optionCode === NOT_OBSERVED_OPTION_CODE;
    if (notObserved && answer.sourceTag !== "NOT_OBSERVED") {
      ctx.addIssue({ code: "custom", path: ["sourceTag"], message: "A NOT_OBSERVED answer must use the NOT_OBSERVED source tag" });
    }
    if (!notObserved && answer.sourceTag === "NOT_OBSERVED") {
      ctx.addIssue({
        code: "custom",
        path: ["sourceTag"],
        message: "Say how you know: SAW_MYSELF, DOCTOR_SAID, CHEMIST_STAFF or MY_IMPRESSION",
      });
    }
    if (notObserved) {
      if (answer.otherText !== undefined) {
        ctx.addIssue({ code: "custom", path: ["otherText"], message: "A NOT_OBSERVED answer carries no extra text" });
      }
      if (answer.capturedWhatsappNumber !== undefined) {
        ctx.addIssue({ code: "custom", path: ["capturedWhatsappNumber"], message: "A NOT_OBSERVED answer carries no WhatsApp number" });
      }
      return;
    }

    const chosen = question.options.find((o) => o.code === answer.optionCode);
    const textAllowed = chosen?.allowsOtherText === true || question.optionalOtherTextPrompt !== undefined;
    if (answer.otherText !== undefined && !textAllowed) {
      ctx.addIssue({ code: "custom", path: ["otherText"], message: "This option does not accept extra text" });
    }
    if (answer.optionCode === OTHER_OPTION_CODE && (answer.otherText ?? "").length < OTHER_TEXT_MIN_LENGTH) {
      ctx.addIssue({ code: "custom", path: ["otherText"], message: "Please type the name for \"Other\"" });
    }
    if (answer.capturedWhatsappNumber !== undefined && chosen?.capturesWhatsapp !== true) {
      ctx.addIssue({ code: "custom", path: ["capturedWhatsappNumber"], message: "A WhatsApp number is only captured with the WhatsApp option" });
    }
  });
export type DoctorAnswer = z.output<typeof DoctorAnswerSchema>;

/** Stage 1 to 9: exactly the five questions of that stage, once each. Stage 10: no profiling answers. */
const validateStageAnswers = (visitStage: number, answers: readonly DoctorAnswer[], ctx: z.core.$RefinementCtx) => {
  const expected = getQuestionsForStage(visitStage).map((q) => q.code as string);
  const seen = new Set<string>();
  answers.forEach((answer, index) => {
    if (seen.has(answer.questionCode)) {
      ctx.addIssue({ code: "custom", path: ["answers", index, "questionCode"], message: "A question can be answered only once" });
    } else if (!expected.includes(answer.questionCode) && getQuestionByCode(answer.questionCode) !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["answers", index, "questionCode"],
        message: `${answer.questionCode} does not belong to visit stage ${visitStage}`,
      });
    }
    seen.add(answer.questionCode);
  });
  const missing = expected.filter((code) => !seen.has(code));
  if (missing.length > 0) {
    ctx.addIssue({ code: "custom", path: ["answers"], message: `Missing answers for: ${missing.join(", ")}` });
  }
};

/* -------------------------------------------------------------------------- */
/* Doctor visit execution                                                     */
/* -------------------------------------------------------------------------- */

export const Visit9ConfirmationSchema = z.strictObject({
  agreesWithProposedProfile: z.boolean().optional(),
  disputeReason: z.string().trim().min(1).max(OTHER_TEXT_MAX_LENGTH).optional(),
});
export type Visit9Confirmation = z.output<typeof Visit9ConfirmationSchema>;

/**
 * The form of a met doctor visit.
 * - `productsDetailedIds`: at most 3; at least 1 once the evidence ladder is above 0 (Cut short / Refused).
 * - `dispensingClinicStock` and `dispensingPobAmountInr` are for Dispensing Doctors only (the server rejects them
 *   for anyone else); Point of Business for a doctor is recorded in this single field.
 * - `answers`: see `DoctorAnswerSchema`; the set must match the visit stage exactly.
 * - `formSubmittedAt` earlier than `formOpenedAt` is accepted: the server stores a zero duration and flags the visit
 *   (CLOCK_NEGATIVE_DURATION) instead of dropping it.
 */
export const DoctorVisitExecutionSchema = z
  .strictObject({
    questionBankVersion: QuestionBankVersionSchema,
    visitStage: z.number().int().min(1).max(POST_HANDOVER_VISIT_STAGE),
    timeSpent: TimeSpentSchema,
    evidenceLadder: EvidenceLadderSchema,
    productsDetailedIds: z
      .array(z.uuid())
      .max(PRODUCTS_DETAILED_MAX)
      .refine((ids) => new Set(ids).size === ids.length, { message: "A product can be detailed only once" }),
    samplesGiven: z
      .array(SampleGivenSchema)
      .max(SAMPLES_GIVEN_MAX_ROWS)
      .refine((rows) => new Set(rows.map((r) => r.productId)).size === rows.length, {
        message: "A product can appear only once in the samples given",
      }),
    nextStepAgreed: NextStepAgreedSchema,
    dispensingClinicStock: ShelfStockListSchema.optional(),
    dispensingPobAmountInr: PobAmountInrSchema.optional(),
    answers: z.array(DoctorAnswerSchema).max(5),
    visit9Confirmation: Visit9ConfirmationSchema.optional(),
    privateNote: PrivateNoteSchema.optional(),
    formOpenedAt: FormTimestampSchema,
    formSubmittedAt: FormTimestampSchema,
  })
  .superRefine((form, ctx) => {
    if (form.evidenceLadder > 0 && form.productsDetailedIds.length < 1) {
      ctx.addIssue({
        code: "custom",
        path: ["productsDetailedIds"],
        message: "Pick at least one product you detailed (only a cut short or refused visit may have none)",
      });
    }
    if (form.visitStage <= PROFILING_VISIT_STAGE_MAX) {
      validateStageAnswers(form.visitStage, form.answers, ctx);
    } else if (form.answers.length > 0) {
      ctx.addIssue({ code: "custom", path: ["answers"], message: "Visits after the handover carry no profiling answers" });
    }
    if (form.visit9Confirmation !== undefined && form.visitStage !== PROFILING_VISIT_STAGE_MAX) {
      ctx.addIssue({ code: "custom", path: ["visit9Confirmation"], message: "Only Visit 9 carries the handover confirmation" });
    }
  });
export type DoctorVisitExecution = z.output<typeof DoctorVisitExecutionSchema>;

/* -------------------------------------------------------------------------- */
/* Did Not Meet                                                               */
/* -------------------------------------------------------------------------- */

export const DID_NOT_MEET_CATEGORIES = ["NOT_AVAILABLE", "MET_STAFF_ONLY", "REFUSED_TO_MEET"] as const;
export const DidNotMeetCategorySchema = z.enum(DID_NOT_MEET_CATEGORIES);
export type DidNotMeetCategory = z.infer<typeof DidNotMeetCategorySchema>;

/** Reason codes the app offers; the schema accepts any well-formed code so the list can grow without a new contract. */
export const DID_NOT_MEET_REASON_CODES = [
  "DOCTOR_IN_SURGERY",
  "ON_LEAVE",
  "CLINIC_CLOSED",
  "EMERGENCY",
  "MET_STAFF_ONLY",
  "DOCTOR_REFUSED",
  "SHOP_CLOSED",
  "OWNER_AWAY",
  "OTHER",
] as const;

export const DID_NOT_MEET_NOTE_MAX_LENGTH = 200;
export const DID_NOT_MEET_OTHER_NOTE_MIN_LENGTH = 3;

export const DidNotMeetDetailsSchema = z
  .strictObject({
    category: DidNotMeetCategorySchema,
    reasonCode: z.string().trim().regex(/^[A-Z][A-Z0-9_]{1,39}$/, "Invalid reason code"),
    note: z.string().trim().min(1).max(DID_NOT_MEET_NOTE_MAX_LENGTH).optional(),
  })
  .refine((d) => d.reasonCode !== "OTHER" || (d.note?.length ?? 0) >= DID_NOT_MEET_OTHER_NOTE_MIN_LENGTH, {
    path: ["note"],
    message: `Please write at least ${DID_NOT_MEET_OTHER_NOTE_MIN_LENGTH} characters when the reason is "Other"`,
  });
export type DidNotMeetDetails = z.output<typeof DidNotMeetDetailsSchema>;
