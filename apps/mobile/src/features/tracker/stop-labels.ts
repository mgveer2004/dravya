import type { RoutePlan, RouteTarget } from "../../api/read-models";
import type { PinKind, TrackerEntity, TrackerPin, TrackerStop } from "./types";

/**
 * Human labels for stops and pins: the doctor / chemist / hospital names the MR recognises, never "Stop 3". Pure, so
 * the status pill, map pills, sheets and toasts all name a stop the same way.
 */

export type TargetsById = ReadonlyMap<string, RouteTarget>;

const NO_TARGETS: TargetsById = new Map();

export const targetsById = (plan: RoutePlan | null): TargetsById =>
  new Map((plan?.stops ?? []).flatMap((stop) => stop.targets.map((target) => [target.id, target] as const)));

export const PIN_KIND_LABEL: Readonly<Record<PinKind, string>> = { FRONT_DOOR: "Front Door", MAIN_GATE: "Main Gate", CHEMIST: "Chemist counter" };

export const entityDisplayName = (entity: TrackerEntity): string =>
  entity.name?.trim() || (entity.targetType === "CHEMIST" ? "Unnamed chemist" : "Unnamed doctor");

/** Clinic / hospital name: carried on the entity since Pass 3.5A, else today's plan (rows saved before it). */
export const facilityOf = (entity: TrackerEntity, targets: TargetsById = NO_TARGETS): string | null =>
  entity.facilityName?.trim() || targets.get(entity.entityId)?.clinic_name?.trim() || null;

/** Two or more doctors on one Main Gate pin read as their hospital; otherwise the first name (+N for the others). */
function labelFor(entities: readonly TrackerEntity[], pins: readonly TrackerPin[], targets: TargetsById): string {
  const first = entities[0];
  if (!first) return "Stop";
  const gatePinIds = new Set(pins.filter((pin) => pin.kind === "MAIN_GATE").map((pin) => pin.pinId));
  const gateDoctors = entities.filter((entity) => entity.targetType === "DOCTOR" && gatePinIds.has(entity.pinId));
  if (gateDoctors.length > 1) {
    const hospital = gateDoctors.map((entity) => facilityOf(entity, targets)).find((name) => name !== null);
    if (hospital) return hospital;
  }
  const extra = entities.length - 1;
  return extra > 0 ? `${entityDisplayName(first)} +${extra}` : entityDisplayName(first);
}

export const stopLabel = (stop: TrackerStop, targets: TargetsById = NO_TARGETS): string => labelFor(stop.entities, stop.pins, targets);

/** `Dr. Ananya Sharma` · `Dr. Vikram Rao +1` · `City Care Hospital` (a multi-doctor Main Gate). */
export const formatStopTargetLabel = (stop: TrackerStop, plan: RoutePlan | null = null): string => stopLabel(stop, targetsById(plan));

/** The name on one map pin: only the doctors / chemist standing at that pin. */
export const pinLabel = (stop: TrackerStop, pinId: string, targets: TargetsById = NO_TARGETS): string =>
  labelFor(
    stop.entities.filter((entity) => entity.pinId === pinId),
    stop.pins,
    targets,
  );

/** `Front Door` · `Main Gate + Chemist counter`. */
export const pinTypesLabel = (stop: TrackerStop): string => [...new Set(stop.pins.map((pin) => PIN_KIND_LABEL[pin.kind]))].join(" + ");

/** First non-empty facility name of the stop. */
export const stopFacility = (stop: TrackerStop, targets: TargetsById = NO_TARGETS): string | null =>
  stop.entities.map((entity) => facilityOf(entity, targets)).find((name) => name !== null) ?? null;

/**
 * Secondary line under a stop label: every name when several people share the stop, else `facility · pin type`.
 * The facility is skipped when it already is the label (a Main Gate hospital).
 */
export function stopDetail(stop: TrackerStop, targets: TargetsById = NO_TARGETS): string {
  if (stop.entities.length > 1) return stop.entities.map(entityDisplayName).join(", ");
  const facility = stopFacility(stop, targets);
  return [facility !== stopLabel(stop, targets) ? facility : null, pinTypesLabel(stop)].filter((part): part is string => !!part).join(" · ");
}
