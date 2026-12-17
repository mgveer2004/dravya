import { z } from "zod";
import { FormTimestampSchema, PobAmountInrSchema, PrivateNoteSchema, ShelfStockListSchema } from "./execution-common.ts";

/**
 * Step 4.5 chemist visit execution: the Core Audit plus the conditional Launch Survey. Strict objects only.
 * Whether a chemist is independent (so `linkedDoctorRcpa` may be empty), and whether the doctors / products /
 * survey belong to the caller's territory, is checked server-side.
 */

export const LINKED_DOCTOR_RCPA_MAX_ROWS = 50;
export const BRAND_NAME_MAX_LENGTH = 120;

export const WRITES_DRAVYA_VALUES = ["REGULARLY", "SOMETIMES", "NOT_SEEN", "DONT_KNOW"] as const;
export const WritesDravyaSchema = z.enum(WRITES_DRAVYA_VALUES);
export type WritesDravya = z.infer<typeof WritesDravyaSchema>;

/** What the chemist sees of one linked doctor's Dravya prescriptions. */
export const LinkedDoctorRcpaSchema = z.strictObject({
  doctorId: z.uuid(),
  writesDravya: WritesDravyaSchema,
});
export type LinkedDoctorRcpa = z.output<typeof LinkedDoctorRcpaSchema>;

export const COMPETITOR_ISSUES = ["NONE", "STOCK_OUT", "PRICE_HIKE", "SLOW_MOVING"] as const;
export const CompetitorIssueSchema = z.enum(COMPETITOR_ISSUES);
export type CompetitorIssue = z.infer<typeof CompetitorIssueSchema>;

export const DRAVYA_COUNTER_ISSUES = ["NONE", "DISTRIBUTOR_DELAY", "SUBSTITUTION_REQUEST"] as const;
export const DravyaCounterIssueSchema = z.enum(DRAVYA_COUNTER_ISSUES);
export type DravyaCounterIssue = z.infer<typeof DravyaCounterIssueSchema>;

export const CATEGORY_MOVEMENTS = ["FAST_MOVING", "MODERATE", "SLOW", "NO_DEMAND"] as const;
export const CategoryMovementSchema = z.enum(CATEGORY_MOVEMENTS);
export type CategoryMovement = z.infer<typeof CategoryMovementSchema>;

export const SALES_DRIVERS = ["DOCTOR_RX", "CHEMIST_PUSH", "BOTH"] as const;
export const SalesDriverSchema = z.enum(SALES_DRIVERS);
export type SalesDriver = z.infer<typeof SalesDriverSchema>;

export const STOCKING_INTERESTS = ["READY_NOW", "IF_DOCTOR_PRESCRIBES", "NEEDS_SCHEME", "NOT_INTERESTED"] as const;
export const StockingInterestSchema = z.enum(STOCKING_INTERESTS);
export type StockingInterest = z.infer<typeof StockingInterestSchema>;

/** The conditional Launch Survey answered once per chemist for an active survey in their area. */
export const LaunchSurveyResponseSchema = z.strictObject({
  surveyId: z.uuid(),
  categoryMovement: CategoryMovementSchema,
  leadingBrand: z.string().trim().min(1).max(BRAND_NAME_MAX_LENGTH),
  salesDriver: SalesDriverSchema,
  stockingInterest: StockingInterestSchema,
});
export type LaunchSurveyResponse = z.output<typeof LaunchSurveyResponseSchema>;

/**
 * `formSubmittedAt` earlier than `formOpenedAt` is accepted, as on the doctor form: the server stores a zero duration
 * and flags the audit (CLOCK_NEGATIVE_DURATION) instead of trapping it on the phone.
 */
export const ChemistAuditExecutionSchema = z
  .strictObject({
    /** Empty only for an independent chemist (no linked doctors); the server enforces that. */
    linkedDoctorRcpa: z
      .array(LinkedDoctorRcpaSchema)
      .max(LINKED_DOCTOR_RCPA_MAX_ROWS)
      .refine((rows) => new Set(rows.map((r) => r.doctorId)).size === rows.length, {
        message: "A doctor can appear only once in the prescription check",
      }),
    /** A catalog preset or a typed "Other" brand name. */
    topCompetitorBrand: z.string().trim().min(1).max(BRAND_NAME_MAX_LENGTH),
    competitorIssue: CompetitorIssueSchema,
    shelfStocks: ShelfStockListSchema.min(1),
    dravyaCounterIssue: DravyaCounterIssueSchema,
    pobAmountInr: PobAmountInrSchema.optional(),
    /** Which linked doctor(s) drove the Point of Business; needs `pobAmountInr`. */
    pobAttributedDoctorIds: z
      .array(z.uuid())
      .max(LINKED_DOCTOR_RCPA_MAX_ROWS)
      .refine((ids) => new Set(ids).size === ids.length, { message: "A doctor can be credited only once" })
      .optional(),
    launchSurveyResponse: LaunchSurveyResponseSchema.optional(),
    privateNote: PrivateNoteSchema.optional(),
    formOpenedAt: FormTimestampSchema,
    formSubmittedAt: FormTimestampSchema,
  })
  .refine((a) => a.pobAttributedDoctorIds === undefined || a.pobAmountInr !== undefined, {
    path: ["pobAttributedDoctorIds"],
    message: "Doctors can be credited only when a Point of Business amount is entered",
  });
export type ChemistAuditExecution = z.output<typeof ChemistAuditExecutionSchema>;
