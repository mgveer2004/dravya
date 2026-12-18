import {
  DID_NOT_MEET_REASON_LABELS,
  NEXT_STEP_AGREED_VALUES,
  SHELF_STOCK_STATUSES,
  TIME_SPENT_VALUES,
  WRITES_DRAVYA_VALUES,
  type ChemistAuditSummaryInput,
  type CoreVisitSummaryInput,
  type NextStepAgreed,
  type ShelfStockStatus,
  type TimeSpent,
  type VisitSummaryOutcome,
  type WritesDravya,
} from "@dravya/shared";

/**
 * Database rows -> plain-English summary inputs, shared by the single-day EOD report and the territory handover
 * recaps. Only Part 1 / audit columns ever reach these mappers.
 */

/** A doctor visit row: the closing `visits` record plus its Step 4.5 form (all form columns NULL without one). */
export type DoctorSummaryRow = {
  visit_status: string;
  dnm_reason_code: string | null;
  dnm_reason: string | null;
  time_spent: string | null;
  doctor_action: number | null;
  products_discussed: unknown;
  samples: unknown;
  pob_amount_inr: number | null;
  next_step: string | null;
};

export type ChemistSummaryRow = {
  visit_status: string;
  dnm_reason_code: string | null;
  dnm_reason: string | null;
  shelf_stocks: unknown;
  rcpa: unknown;
  /** Selected by the EOD report only; the handover recaps leave it out, so their summaries skip the POB sentence. */
  pob_amount_inr?: number | null;
};

export type SampleRow = { product_id: string; product_name: string; units: number };

const oneOf = <T extends string>(values: readonly T[], value: unknown): T | null =>
  typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : null;

const jsonArray = (value: unknown): unknown[] => {
  const parsed = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  return Array.isArray(parsed) ? parsed : [];
};

export const outcomeOf = (visitStatus: string): VisitSummaryOutcome => (visitStatus === "DID_NOT_MEET" ? "DID_NOT_MEET" : "MET");

export const isoOf = (value: unknown): string => new Date(value as string | Date).toISOString();

/** A form's reason code + note; a legacy visit's free text (or bare reason code) when there is no form. */
function didNotMeetOf(code: string | null, reason: string | null) {
  if (code) return { didNotMeetReasonCode: code, didNotMeetNote: reason };
  if (reason && reason in DID_NOT_MEET_REASON_LABELS) return { didNotMeetReasonCode: reason, didNotMeetNote: null };
  return { didNotMeetReasonCode: null, didNotMeetNote: reason };
}

export const samplesOf = (value: unknown): SampleRow[] =>
  jsonArray(value).flatMap((item) => {
    const s = item as Partial<SampleRow>;
    const units = Number(s.units);
    return typeof s.product_id === "string" && typeof s.product_name === "string" && Number.isInteger(units) && units > 0
      ? [{ product_id: s.product_id, product_name: s.product_name, units }]
      : [];
  });

export function doctorSummaryInput(row: DoctorSummaryRow, doctorName: string | null): CoreVisitSummaryInput {
  const outcome = outcomeOf(row.visit_status);
  if (outcome === "DID_NOT_MEET") return { outcome, doctorName, ...didNotMeetOf(row.dnm_reason_code, row.dnm_reason) };
  return {
    outcome,
    doctorName,
    timeSpent: oneOf<TimeSpent>(TIME_SPENT_VALUES, row.time_spent),
    evidenceLadder: row.doctor_action === null ? null : Number(row.doctor_action),
    productsDiscussed: jsonArray(row.products_discussed).filter((name): name is string => typeof name === "string"),
    samples: samplesOf(row.samples).map((s) => ({ productName: s.product_name, units: s.units })),
    pobAmountInr: row.pob_amount_inr === null ? null : Number(row.pob_amount_inr),
    nextStep: oneOf<NextStepAgreed>(NEXT_STEP_AGREED_VALUES, row.next_step),
  };
}

export function chemistSummaryInput(row: ChemistSummaryRow, chemistName: string | null): ChemistAuditSummaryInput {
  const outcome = outcomeOf(row.visit_status);
  if (outcome === "DID_NOT_MEET") return { outcome, chemistName, ...didNotMeetOf(row.dnm_reason_code, row.dnm_reason) };
  return {
    outcome,
    chemistName,
    shelfStocks: jsonArray(row.shelf_stocks).flatMap((item) => {
      const s = item as { product_name?: unknown; status?: unknown; shelf_units?: unknown };
      const status = oneOf<ShelfStockStatus>(SHELF_STOCK_STATUSES, s.status);
      if (typeof s.product_name !== "string" || status === null) return [];
      return [{ productName: s.product_name, status, shelfUnits: s.shelf_units === null || s.shelf_units === undefined ? null : Number(s.shelf_units) }];
    }),
    rcpa: jsonArray(row.rcpa).flatMap((item) => {
      const r = item as { doctor_name?: unknown; writes_dravya?: unknown };
      const writesDravya = oneOf<WritesDravya>(WRITES_DRAVYA_VALUES, r.writes_dravya);
      return writesDravya === null ? [] : [{ doctorName: typeof r.doctor_name === "string" ? r.doctor_name : null, writesDravya }];
    }),
    ...(row.pob_amount_inr === undefined ? {} : { pobAmountInr: row.pob_amount_inr === null ? null : Number(row.pob_amount_inr) }),
  };
}
