import type { DeviceClock } from "./adapters";
import { TrackerInputError } from "./engine";
import { visitSubmissionToOutboxItem } from "./outbox-mappers";
import type { TrackerRuntime } from "./runtime";
import type { SniperEvaluation } from "./sniper";
import type { LocationPing, ResolveOutcome } from "./types";

export type PassedSniperRun = { evaluation: Extract<SniperEvaluation, { allowed: true }>; fix: LocationPing | null };

export type ResolutionRuntime = Pick<TrackerRuntime, "readTracking" | "submitEntityResolution">;

/**
 * Records a passed submit: the VISIT_SUBMISSION row (Sniper / watermark GPS proof, arrival, time on site) commits in
 * the same SQLite transaction as the engine step that finishes the entity. A met visit takes the Sniper Ping's mode
 * (ON_SITE / SUBMITTED_VIA_WATERMARK); a Did Not Meet keeps that proof under DID_NOT_MEET.
 */
export async function commitVisitResolution(
  runtime: ResolutionRuntime,
  clock: DeviceClock,
  input: { entityId: string; outcome: ResolveOutcome; run: PassedSniperRun; didNotMeetReason?: string },
): Promise<void> {
  const { state } = await runtime.readTracking();
  if (!state || state.status !== "TRACKING") throw new TrackerInputError("ROUTE_ENDED", "The route has ended.");
  const item = visitSubmissionToOutboxItem({
    state,
    entityId: input.entityId,
    outcome: input.outcome,
    evaluation: input.run.evaluation,
    fix: input.run.fix,
    didNotMeetReason: input.didNotMeetReason,
    now: clock.now(),
  });
  await runtime.submitEntityResolution(input.entityId, input.outcome, [item]);
}
