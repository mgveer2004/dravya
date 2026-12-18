import { z } from "zod";
import { VisitSummaryOutcomeSchema } from "./eod-report.ts";

/**
 * Territory handover recaps (migration 0024): the last visits to one doctor / chemist, by any MR, for whoever holds
 * the territory now.
 *
 *   GET /api/doctors/:id/visit-recaps?limit=    all roles; 404 outside the caller's read scope of GET /api/doctors/:id
 *   GET /api/chemists/:id/visit-recaps?limit=   all roles; 404 outside the caller's read scope of GET /api/chemists/:id
 *
 * Newest first, at most VISIT_RECAP_MAX_LIMIT rows. Each recap is a plain-English summary only: no profiling answers,
 * conflict codes, quarantine reasons, quality multipliers, GPS or MR reliability signals.
 */
export const VISIT_RECAP_MAX_LIMIT = 8;

export const VisitRecapsQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(VISIT_RECAP_MAX_LIMIT).default(VISIT_RECAP_MAX_LIMIT),
});
export type VisitRecapsQuery = z.output<typeof VisitRecapsQuerySchema>;

export const DoctorVisitRecapSchema = z.strictObject({
  visit_id: z.uuid(),
  occurred_at: z.iso.datetime(),
  outcome: VisitSummaryOutcomeSchema,
  core_summary: z.string().min(1),
  /** The visiting MR's private note: it stays with the doctor when the Area changes hands. */
  private_note: z.string().nullable(),
});
export type DoctorVisitRecap = z.infer<typeof DoctorVisitRecapSchema>;

export const DoctorVisitRecapsResponseSchema = z.strictObject({
  doctor_id: z.uuid(),
  doctor_name: z.string(),
  micro_area_name: z.string().nullable(),
  total_returned: z.number().int().min(0).max(VISIT_RECAP_MAX_LIMIT),
  recaps: z.array(DoctorVisitRecapSchema).max(VISIT_RECAP_MAX_LIMIT),
});
export type DoctorVisitRecapsResponse = z.infer<typeof DoctorVisitRecapsResponseSchema>;

export const ChemistVisitRecapSchema = z.strictObject({
  visit_id: z.uuid(),
  occurred_at: z.iso.datetime(),
  outcome: VisitSummaryOutcomeSchema,
  audit_summary: z.string().min(1),
});
export type ChemistVisitRecap = z.infer<typeof ChemistVisitRecapSchema>;

export const ChemistVisitRecapsResponseSchema = z.strictObject({
  chemist_id: z.uuid(),
  chemist_name: z.string(),
  micro_area_name: z.string().nullable(),
  total_returned: z.number().int().min(0).max(VISIT_RECAP_MAX_LIMIT),
  recaps: z.array(ChemistVisitRecapSchema).max(VISIT_RECAP_MAX_LIMIT),
});
export type ChemistVisitRecapsResponse = z.infer<typeof ChemistVisitRecapsResponseSchema>;
