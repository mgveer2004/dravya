import { z } from "zod";
import { VisitSubmissionStatusSchema } from "./visits.ts";

/**
 * Single-day EOD detail on GET /api/reports/mr-summary (`eod_detail`). Present only when `from` = `to` and the
 * report is about one MR: the MR's own day, or a manager's `?mrId=`. Every list is bounded by that one route day.
 *
 *   MR caller        2nd-person summaries; never `profiling_summary`.
 *   Manager caller   3rd-person summaries; `profiling_summary` on V1–V9 doctor visits (ASM, RBM, SM and CEO).
 *
 * Doctor POB is a rupee amount (Dispensing Doctors only), so the bag carries rupee totals, not POB units.
 */

const eodDateSchema = z.iso.date();
const count = z.number().int().nonnegative();

export const EOD_ROUTE_STATUSES = ["NOT_STARTED", "IN_PROGRESS", "COMPLETED", "AUTO_CLOSED", "NO_ROUTE"] as const;
export const EodRouteStatusSchema = z.enum(EOD_ROUTE_STATUSES);
export type EodRouteStatus = z.infer<typeof EodRouteStatusSchema>;

export const VISIT_SUMMARY_OUTCOMES = ["MET", "DID_NOT_MEET"] as const;
export const VisitSummaryOutcomeSchema = z.enum(VISIT_SUMMARY_OUTCOMES);

/**
 * The route day. AUTO_CLOSED: the 11:30 PM IST job ended it (an end stamp at or after 23:30 IST on the route date).
 * `area_names`: Areas of the route's doctors / chemists the caller can see, else the MR's current Areas.
 */
export const EodDayHeaderSchema = z.strictObject({
  date: eodDateSchema,
  area_names: z.array(z.string()),
  route_plan_id: z.uuid().nullable(),
  route_status: EodRouteStatusSchema,
  started_at: z.iso.datetime().nullable(),
  ended_at: z.iso.datetime().nullable(),
  eod_note: z.string().nullable(),
});
export type EodDayHeader = z.infer<typeof EodDayHeaderSchema>;

/** Closing records of the route day by outcome; `chemists_audited` counts met chemist visits. */
export const EodDayKpisSchema = z.strictObject({
  doctors_met: count,
  doctors_did_not_meet: count,
  chemists_audited: count,
  chemists_did_not_meet: count,
});
export type EodDayKpis = z.infer<typeof EodDayKpisSchema>;

export const BagProductTotalSchema = z.strictObject({
  product_id: z.uuid(),
  product_name: z.string(),
  total_units: z.number().int().positive(),
});

/** Samples summed per product over the day's met doctor forms (sorted by product name), and the day's POB rupees. */
export const EodBagRollupSchema = z.strictObject({
  samples: z.array(BagProductTotalSchema),
  pob: z.strictObject({
    doctor_total_inr: count,
    chemist_total_inr: count,
  }),
});
export type EodBagRollup = z.infer<typeof EodBagRollupSchema>;

export const ProfilingSummaryItemSchema = z.strictObject({
  question_code: z.string(),
  question: z.string(),
  answer: z.string(),
});

export const EodDoctorVisitSchema = z.strictObject({
  visit_id: z.uuid(),
  /** Null for a Did Not Meet (or legacy) visit that has no Step 4.5 form. */
  visit_log_id: z.uuid().nullable(),
  doctor_id: z.uuid(),
  /** Null only when the doctor is no longer visible to the caller. */
  doctor_name: z.string().nullable(),
  micro_area_name: z.string().nullable(),
  outcome: VisitSummaryOutcomeSchema,
  visit_status: VisitSubmissionStatusSchema,
  occurred_at: z.iso.datetime(),
  core_summary: z.string().min(1),
  private_note: z.string().nullable(),
  /** Manager callers only; never present for an MR. Empty for Visit 10+ and for Did Not Meet. */
  profiling_summary: z.array(ProfilingSummaryItemSchema).optional(),
});
export type EodDoctorVisit = z.infer<typeof EodDoctorVisitSchema>;

export const EodChemistAuditSchema = z.strictObject({
  visit_id: z.uuid(),
  audit_id: z.uuid().nullable(),
  chemist_id: z.uuid(),
  chemist_name: z.string().nullable(),
  micro_area_name: z.string().nullable(),
  outcome: VisitSummaryOutcomeSchema,
  visit_status: VisitSubmissionStatusSchema,
  occurred_at: z.iso.datetime(),
  audit_summary: z.string().min(1),
});
export type EodChemistAudit = z.infer<typeof EodChemistAuditSchema>;

export const EodDetailSchema = z.strictObject({
  day_header: EodDayHeaderSchema,
  day_kpis: EodDayKpisSchema,
  bag_rollup: EodBagRollupSchema,
  /** Oldest first. */
  doctor_visits: z.array(EodDoctorVisitSchema),
  /** Oldest first. */
  chemist_audits: z.array(EodChemistAuditSchema),
});
export type EodDetail = z.infer<typeof EodDetailSchema>;
