import { VISIT_OUTCOME_STATUSES, type VisitOutcomeStatus } from "@dravya/shared";
import type { RoutePlan, RouteTarget } from "../../api/read-models";
import type { PinKind, StopStatus, TrackerEntity, TrackerPin, TrackerStop } from "./types";

/** Doctors who joined a hospital reuse its gate pin verbatim, so equal coordinates identify one physical gate. */
const COORD_DECIMALS = 6;

const isOutcome = (status: string): status is VisitOutcomeStatus => (VISIT_OUTCOME_STATUSES as readonly string[]).includes(status);

function pinKindOf(target: RouteTarget): PinKind {
  if (target.target_type === "CHEMIST") return "CHEMIST";
  return target.facility_type === "MAIN_GATE" ? "MAIN_GATE" : "FRONT_DOOR";
}

function pinOf(target: RouteTarget): TrackerPin {
  const kind = pinKindOf(target);
  const location = target.latitude !== null && target.longitude !== null ? { lat: target.latitude, lng: target.longitude } : null;
  const pinId =
    kind === "MAIN_GATE" && location
      ? `MAIN_GATE:${location.lat.toFixed(COORD_DECIMALS)},${location.lng.toFixed(COORD_DECIMALS)}`
      : `${kind}:${target.doctor_id ?? target.chemist_id ?? target.id}`;
  return { pinId, kind, location };
}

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
        return { entityId: target.id, targetType: target.target_type, name: target.name, pinId: pin.pinId, outcome, resolvedAtMs: null };
      });
      const finished = entities.every((entity) => entity.outcome !== null);
      return {
        stopId: stop.id,
        sequence: stop.sequence,
        status: finished ? closedStopStatus(stop.status) : "PLANNED",
        arrivedAt: null,
        pins: [...pins.values()],
        entities,
      };
    });
}
