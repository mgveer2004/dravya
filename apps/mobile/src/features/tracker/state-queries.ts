import type { TrackerEntity, TrackerPin, TrackerState, TrackerStop } from "./types";

export const getActiveStop = (state: TrackerState): TrackerStop | null =>
  state.activeStopId === null ? null : (state.stops.find((stop) => stop.stopId === state.activeStopId) ?? null);

export const isResolved = (entity: TrackerEntity): boolean => entity.outcome !== null;

export const unresolvedEntities = (stop: TrackerStop): TrackerEntity[] => stop.entities.filter((entity) => !isResolved(entity));

export const unresolvedOnPin = (stop: TrackerStop, pinId: string): TrackerEntity[] =>
  stop.entities.filter((entity) => entity.pinId === pinId && !isResolved(entity));

export const findPin = (stop: TrackerStop, pinId: string): TrackerPin | null => stop.pins.find((pin) => pin.pinId === pinId) ?? null;

export const divertedEntities = (stop: TrackerStop): TrackerEntity[] => stop.entities.filter((entity) => entity.outcome === "MR_DIVERTED");

/** GO can arm this stop: it still has an unresolved entity, or an MR_DIVERTED one the MR may go back to. */
export const isSelectableStop = (stop: TrackerStop): boolean => unresolvedEntities(stop).length > 0 || divertedEntities(stop).length > 0;

/** Some stop (planned or ad-hoc) still has an untouched, unresolved entity. */
export const hasPendingStops = (state: TrackerState): boolean => state.stops.some((stop) => unresolvedEntities(stop).length > 0);

/** Some stop has an MR_DIVERTED entity that GO can reopen. */
export const hasRevisitableDivertedStops = (state: TrackerState): boolean => state.stops.some((stop) => divertedEntities(stop).length > 0);

/** Every entity is final (ON_SITE, SUBMITTED_VIA_WATERMARK, DID_NOT_MEET, LEFT_WITHOUT_SUBMIT): nothing pending, nothing to revisit. */
export const allStopsPermanentlyFinished = (state: TrackerState): boolean => !hasPendingStops(state) && !hasRevisitableDivertedStops(state);

/** The stop where this doctor / chemist already is on today's route. */
export function findSubjectOnRoute(state: TrackerState, subjectId: string): { stop: TrackerStop; entity: TrackerEntity } | null {
  for (const stop of state.stops) {
    const entity = stop.entities.find((candidate) => candidate.subjectId === subjectId);
    if (entity) return { stop, entity };
  }
  return null;
}
