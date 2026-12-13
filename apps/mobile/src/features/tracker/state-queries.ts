import type { TrackerEntity, TrackerPin, TrackerState, TrackerStop } from "./types";

export const getActiveStop = (state: TrackerState): TrackerStop | null =>
  state.activeStopId === null ? null : (state.stops.find((stop) => stop.stopId === state.activeStopId) ?? null);

export const isResolved = (entity: TrackerEntity): boolean => entity.outcome !== null;

export const unresolvedEntities = (stop: TrackerStop): TrackerEntity[] => stop.entities.filter((entity) => !isResolved(entity));

export const unresolvedOnPin = (stop: TrackerStop, pinId: string): TrackerEntity[] =>
  stop.entities.filter((entity) => entity.pinId === pinId && !isResolved(entity));

export const findPin = (stop: TrackerStop, pinId: string): TrackerPin | null => stop.pins.find((pin) => pin.pinId === pinId) ?? null;
