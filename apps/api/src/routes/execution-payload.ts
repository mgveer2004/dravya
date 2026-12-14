import {
  ChemistAuditExecutionSchema,
  DidNotMeetDetailsSchema,
  DoctorVisitExecutionSchema,
  type ChemistAuditExecution,
  type DidNotMeetDetails,
  type DoctorVisitExecution,
} from "@dravya/shared";
import { recordChemistAudit, recordChemistDidNotMeet } from "./chemist-audit-execution.ts";
import { recordDoctorDidNotMeet, recordDoctorVisit } from "./doctor-visit-execution.ts";
import type { ExecutionCtx, ExecutionVisit } from "./execution-store.ts";
import type { TargetRow } from "./field-closing.ts";

/**
 * Step 4.5 forms ride on a VISIT_SUBMISSION payload under these keys. The shared VISIT_SUBMISSION schema is strict
 * and predates them, so they are lifted off the raw item here, validated with their own shared schemas, and the rest
 * of the item is validated unchanged. Legacy payloads (none of these keys) pass straight through.
 */
export const EXECUTION_KEYS = {
  doctorVisit: "doctorVisitExecution",
  chemistAudit: "chemistAuditExecution",
  didNotMeet: "didNotMeetDetails",
} as const;

export type VisitExecution = {
  doctorVisit?: DoctorVisitExecution;
  chemistAudit?: ChemistAuditExecution;
  didNotMeet?: DidNotMeetDetails;
};

export type SplitItem = { ok: true; item: unknown; execution: VisitExecution } | { ok: false };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Other event types keep their keys, so the strict item schema still rejects a form sent on the wrong event. */
export function splitVisitExecution(raw: unknown): SplitItem {
  if (!isRecord(raw) || raw.event_type !== "VISIT_SUBMISSION" || !isRecord(raw.payload)) {
    return { ok: true, item: raw, execution: {} };
  }
  const {
    [EXECUTION_KEYS.doctorVisit]: doctorVisit,
    [EXECUTION_KEYS.chemistAudit]: chemistAudit,
    [EXECUTION_KEYS.didNotMeet]: didNotMeet,
    ...payload
  } = raw.payload;

  const execution: VisitExecution = {};
  if (doctorVisit !== undefined) {
    const parsed = DoctorVisitExecutionSchema.safeParse(doctorVisit);
    if (!parsed.success) return { ok: false };
    execution.doctorVisit = parsed.data;
  }
  if (chemistAudit !== undefined) {
    const parsed = ChemistAuditExecutionSchema.safeParse(chemistAudit);
    if (!parsed.success) return { ok: false };
    execution.chemistAudit = parsed.data;
  }
  if (didNotMeet !== undefined) {
    const parsed = DidNotMeetDetailsSchema.safeParse(didNotMeet);
    if (!parsed.success) return { ok: false };
    execution.didNotMeet = parsed.data;
  }
  return { ok: true, item: { ...raw, payload }, execution };
}

/** A doctor form only on a met DOCTOR target, a chemist form only on a met CHEMIST target, Did Not Meet details only when not met. */
export function executionFits(targetType: TargetRow["target_type"], met: boolean, execution: VisitExecution): boolean {
  if (execution.doctorVisit && (!met || targetType !== "DOCTOR")) return false;
  if (execution.chemistAudit && (!met || targetType !== "CHEMIST")) return false;
  if (execution.didNotMeet && met) return false;
  return true;
}

/** Runs after the visit row is written (never on a replay), inside the same sync item savepoint. */
export async function recordVisitExecution(ctx: ExecutionCtx, visit: ExecutionVisit, execution: VisitExecution): Promise<void> {
  if (execution.doctorVisit) await recordDoctorVisit(ctx, visit, execution.doctorVisit);
  if (execution.chemistAudit) await recordChemistAudit(ctx, visit, execution.chemistAudit);
  if (execution.didNotMeet) {
    if (visit.target.target_type === "DOCTOR") await recordDoctorDidNotMeet(ctx, visit, execution.didNotMeet);
    else await recordChemistDidNotMeet(ctx, visit, execution.didNotMeet);
  }
}
