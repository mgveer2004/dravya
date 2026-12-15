import type { ChemistAuditExecution, DidNotMeetDetails, DoctorVisitExecution, VisitSubmissionPayload } from "@dravya/shared";
import { recordChemistAudit, recordChemistDidNotMeet } from "./chemist-audit-execution.ts";
import { recordDoctorDidNotMeet, recordDoctorVisit } from "./doctor-visit-execution.ts";
import type { ExecutionCtx, ExecutionVisit } from "./execution-store.ts";
import type { TargetRow } from "./field-closing.ts";

/**
 * Step 4.5 forms are optional fields on the shared VISIT_SUBMISSION payload. SyncItemSchema validates them.
 * Legacy payloads that omit the keys produce an empty execution and stay valid.
 */
export type VisitExecution = {
  doctorVisit?: DoctorVisitExecution;
  chemistAudit?: ChemistAuditExecution;
  didNotMeet?: DidNotMeetDetails;
};

/** Reads the forms SyncItemSchema already accepted. Missing keys are a legacy visit. */
export function visitExecutionOf(payload: VisitSubmissionPayload): VisitExecution {
  const execution: VisitExecution = {};
  if (payload.doctorVisitExecution) execution.doctorVisit = payload.doctorVisitExecution;
  if (payload.chemistAuditExecution) execution.chemistAudit = payload.chemistAuditExecution;
  if (payload.didNotMeetDetails) execution.didNotMeet = payload.didNotMeetDetails;
  return execution;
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
