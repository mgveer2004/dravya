import { VISIT_OUTCOME_STATUSES, type VisitOutcomeStatus } from "@dravya/shared";
import type { RoutePlan, RouteTarget } from "../../api/read-models";
import type { AdHocStopInput, AdHocSubject, LatLng, PinKind, StopStatus, TrackerEntity, TrackerPin, TrackerStop } from "./types";

/** Doctors who joined a hospital reuse its gate pin verbatim, so equal coordinates identify one physical gate. */
const COORD_DECIMALS = 6;

const isOutcome = (status: string): status is VisitOutcomeStatus => (VISIT_OUTCOME_STATUSES as readonly string[]).includes(status);

function pinKindOf(target: RouteTarget): PinKind {
  if (target.target_type === "CHEMIST") return "CHEMIST";
  return target.facility_type === "MAIN_GATE" ? "MAIN_GATE" : "FRONT_DOOR";
}

const locationOf = (lat: number | null, lng: number | null): LatLng | null => (lat !== null && lng !== null ? { lat, lng } : null);

function buildPin(kind: PinKind, location: LatLng | null, subjectKey: string): TrackerPin {
  const pinId =
    kind === "MAIN_GATE" && location
      ? `MAIN_GATE:${location.lat.toFixed(COORD_DECIMALS)},${location.lng.toFixed(COORD_DECIMALS)}`
      : `${kind}:${subjectKey}`;
  return { pinId, kind, location };
}

const pinOf = (target: RouteTarget): TrackerPin =>
  buildPin(pinKindOf(target), locationOf(target.latitude, target.longitude), target.doctor_id ?? target.chemist_id ?? target.id);

function closedStopStatus(serverStatus: string): StopStatus {
  return serverStatus === "MR_DIVERTED" || serverStatus === "EOD_AUTO_DIVERT" ? serverStatus : "COMPLETED";
}

/** The route's stops in sequence order, with targets the server already closed carried over as resolved. */
export function buildTrackerStops(plan: RoutePlan): TrackerStop[] {
  return [...plan.stops]
    .sort((a, b) => a.sequence - b.sequence)
    .filter((stop) => stop.targets.length > 0)
    .map((stop) => {
      const pins = new Map<string, TrackerPin>();
      const entities: TrackerEntity[] = stop.targets.map((target) => {
        const pin = pinOf(target);
        if (!pins.has(pin.pinId)) pins.set(pin.pinId, pin);
        const outcome = isOutcome(target.status) ? target.status : null;
        return {
          entityId: target.id,
          targetType: target.target_type,
          name: target.name,
          pinId: pin.pinId,
          outcome,
          resolvedAtMs: null,
          subjectId: target.doctor_id ?? target.chemist_id,
          facilityName: target.clinic_name,
          isLinkedChemist: target.is_linked_chemist,
          reopenedFrom: null,
        };
      });
      const finished = entities.every((entity) => entity.outcome !== null);
      return {
        stopId: stop.id,
        sequence: stop.sequence,
        status: finished ? closedStopStatus(stop.status) : "PLANNED",
        arrivedAt: null,
        pins: [...pins.values()],
        entities,
        isAdHoc: stop.origin === "MR_AD_HOC",
      };
    });
}

/** The ad-hoc doctor (and its linked chemist), appended after the last stop with sequence = last + 1. */
export function buildAdHocStop(input: AdHocStopInput, stops: readonly TrackerStop[]): TrackerStop {
  const members: { targetId: string; entity: AdHocSubject; isLinkedChemist: boolean }[] = [
    { targetId: input.targetId, entity: input.entity, isLinkedChemist: false },
    ...(input.linkedChemist ? [{ ...input.linkedChemist, isLinkedChemist: true }] : []),
  ];
  const pins = new Map<string, TrackerPin>();
  const entities: TrackerEntity[] = members.map(({ targetId, entity, isLinkedChemist }) => {
    const kind: PinKind = entity.entityType === "CHEMIST" ? "CHEMIST" : entity.pinType === "MAIN_GATE" ? "MAIN_GATE" : "FRONT_DOOR";
    const pin = buildPin(kind, locationOf(entity.lat, entity.lng), entity.entityId);
    if (!pins.has(pin.pinId)) pins.set(pin.pinId, pin);
    return {
      entityId: targetId,
      targetType: entity.entityType,
      name: entity.name,
      pinId: pin.pinId,
      outcome: null,
      resolvedAtMs: null,
      subjectId: entity.entityId,
      facilityName: entity.facilityName,
      isLinkedChemist,
      reopenedFrom: null,
    };
  });
  return {
    stopId: input.stopId,
    sequence: Math.max(0, ...stops.map((stop) => stop.sequence)) + 1,
    status: "PLANNED",
    arrivedAt: null,
    pins: [...pins.values()],
    entities,
    isAdHoc: true,
  };
}
