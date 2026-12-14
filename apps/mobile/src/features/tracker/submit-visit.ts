import {
  ChemistAuditExecutionSchema,
  DidNotMeetDetailsSchema,
  DoctorVisitExecutionSchema,
  type ChemistAuditExecution,
  type DidNotMeetDetails,
  type DoctorVisitExecution,
} from "@dravya/shared";
import type { z } from "zod";
import { advanceDoctorCompletedStage, markLaunchSurveyChemistCompleted } from "../../storage/visit-bundle-cache";
import { deleteVisitDraft } from "../../storage/visit-drafts";
import { toVisitFormErrors, type VisitFormError } from "../visits/execution-engine";
import type { DeviceClock } from "./adapters";
import { TrackerInputError } from "./engine";
import { visitSubmissionToOutboxItem } from "./outbox-mappers";
import type { TrackerRuntime } from "./runtime";
import type { SniperEvaluation } from "./sniper";
import type { LocationPing, ResolveOutcome, TrackerEntity, TrackerState } from "./types";

export type PassedSniperRun = { evaluation: Extract<SniperEvaluation, { allowed: true }>; fix: LocationPing | null };

export type ResolutionRuntime = Pick<TrackerRuntime, "readTracking" | "submitEntityResolution">;

export class VisitExecutionInputError extends Error {
  readonly errors: readonly VisitFormError[];

  constructor(message: string, errors: readonly VisitFormError[] = []) {
    super(message);
    this.name = "VisitExecutionInputError";
    this.errors = errors;
  }
}

export type VisitResolutionInput = {
  entityId: string;
  outcome: ResolveOutcome;
  run: PassedSniperRun;
  didNotMeetReason?: string;
  doctorVisitExecution?: DoctorVisitExecution;
  chemistAuditExecution?: ChemistAuditExecution;
  didNotMeetDetails?: DidNotMeetDetails;
};

function parseForm<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new VisitExecutionInputError(`${label} is not a valid visit form`, toVisitFormErrors(parsed.error));
  return parsed.data;
}

function findEntity(state: TrackerState, entityId: string): TrackerEntity | undefined {
  for (const stop of state.stops) {
    const entity = stop.entities.find((candidate) => candidate.entityId === entityId);
    if (entity) return entity;
  }
  return undefined;
}

/**
 * Records a passed submit: the VISIT_SUBMISSION row (Sniper / watermark GPS proof, arrival, time on site) commits in
 * the same SQLite transaction as the engine step that finishes the entity. A met visit takes the Sniper Ping's mode
 * (ON_SITE / SUBMITTED_VIA_WATERMARK); a Did Not Meet keeps that proof under DID_NOT_MEET.
 *
 * When a Step 4.5 form is attached, that same transaction also deletes the crash-safe draft, advances the local
 * doctor stage for a profiling MET (not a Visit 9 dispute, not Did Not Meet), and remembers a chemist launch survey.
 */
export async function commitVisitResolution(runtime: ResolutionRuntime, clock: DeviceClock, input: VisitResolutionInput): Promise<void> {
  const { state } = await runtime.readTracking();
  if (!state || state.status !== "TRACKING") throw new TrackerInputError("ROUTE_ENDED", "The route has ended.");

  const doctorVisitExecution = input.doctorVisitExecution
    ? parseForm(DoctorVisitExecutionSchema, input.doctorVisitExecution, "Doctor visit")
    : undefined;
  const chemistAuditExecution = input.chemistAuditExecution
    ? parseForm(ChemistAuditExecutionSchema, input.chemistAuditExecution, "Chemist audit")
    : undefined;
  const didNotMeetDetails = input.didNotMeetDetails
    ? parseForm(DidNotMeetDetailsSchema, input.didNotMeetDetails, "Did Not Meet")
    : undefined;

  const attached = [doctorVisitExecution, chemistAuditExecution, didNotMeetDetails].filter((value) => value !== undefined);
  if (attached.length > 1) throw new VisitExecutionInputError("A visit submission carries only one execution form");
  if (didNotMeetDetails && input.outcome !== "DID_NOT_MEET") {
    throw new VisitExecutionInputError("Did Not Meet details belong on a Did Not Meet visit");
  }
  if ((doctorVisitExecution || chemistAuditExecution) && input.outcome === "DID_NOT_MEET") {
    throw new VisitExecutionInputError("A Did Not Meet visit does not carry a met-visit form");
  }

  const entity = findEntity(state, input.entityId);
  if (doctorVisitExecution && entity?.targetType !== "DOCTOR") {
    throw new VisitExecutionInputError("A doctor form can only be submitted for a doctor");
  }
  if (chemistAuditExecution && entity?.targetType !== "CHEMIST") {
    throw new VisitExecutionInputError("A chemist audit can only be submitted for a chemist");
  }

  const didNotMeetReason = input.didNotMeetReason ?? (didNotMeetDetails ? (didNotMeetDetails.note ?? didNotMeetDetails.reasonCode) : undefined);
  const item = visitSubmissionToOutboxItem({
    state,
    entityId: input.entityId,
    outcome: input.outcome,
    evaluation: input.run.evaluation,
    fix: input.run.fix,
    didNotMeetReason,
    doctorVisitExecution,
    chemistAuditExecution,
    didNotMeetDetails,
    now: clock.now(),
  });

  const doctorStage =
    doctorVisitExecution &&
    input.outcome !== "DID_NOT_MEET" &&
    entity?.targetType === "DOCTOR" &&
    entity.subjectId &&
    doctorVisitExecution.visitStage >= 1 &&
    doctorVisitExecution.visitStage <= 9 &&
    doctorVisitExecution.visit9Confirmation?.agreesWithProposedProfile !== false
      ? { doctorId: entity.subjectId, visitStage: doctorVisitExecution.visitStage }
      : null;
  const surveyResponse = chemistAuditExecution?.launchSurveyResponse;
  const surveyMark =
    surveyResponse && input.outcome !== "DID_NOT_MEET" && entity?.targetType === "CHEMIST" && entity.subjectId
      ? { surveyId: surveyResponse.surveyId, chemistId: entity.subjectId }
      : null;

  await runtime.submitEntityResolution(input.entityId, input.outcome, [item], async (db) => {
    await deleteVisitDraft(db, { routePlanId: state.routePlanId, entityId: input.entityId });
    if (doctorStage) await advanceDoctorCompletedStage(db, doctorStage.doctorId, doctorStage.visitStage);
    if (surveyMark) await markLaunchSurveyChemistCompleted(db, surveyMark.surveyId, surveyMark.chemistId);
  });
}
