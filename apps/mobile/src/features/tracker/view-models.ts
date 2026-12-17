import { EOD_NOTE_MAX_LENGTH, EOD_NOTE_MIN_LENGTH, isPastIstRouteDate, type VisitOutcomeStatus } from "@dravya/shared";
import type { RoutePlan } from "../../api/read-models";
import { getCurrentIstDateString } from "../../utils/ist-date";
import { projectElapsedMs, projectWallMs } from "./clock";
import { arrivalRadiusM, MAX_COARSE_ACCURACY_M, type TrackerConfig } from "./config";
import { distanceToPinM } from "./geo";
import { LOCATION_REQUIRED_MESSAGE, ROUTE_ALREADY_ENDED_MESSAGE } from "./runtime";
import { SNIPER_MESSAGES, type SniperBlockCode, type SniperEvaluation } from "./sniper";
import { allStopsPermanentlyFinished, divertedEntities, getActiveStop, isSelectableStop, unresolvedEntities } from "./state-queries";
import {
  entityDisplayName,
  facilityOf,
  pinLabel,
  PIN_KIND_LABEL,
  pinTypesLabel,
  stopDetail,
  stopFacility,
  stopLabel,
  targetsById,
  type TargetsById,
} from "./stop-labels";
import type { LatLng, PinKind, TrackerEvent, TrackerState, TrackerStop } from "./types";

/**
 * Live Route screen view-models (Master Guide §5–§11, §15). Pure: every label, tone and enabled flag the route
 * screen, Modal Hub and End Route modal render is decided here from TrackerState + TrackerConfig (+ the route plan for
 * clinic names), so React components only lay things out.
 */

export { SNIPER_MESSAGES };
export { entityDisplayName, formatStopTargetLabel } from "./stop-labels";

export const TRACKER_COPY = {
  locationRequired: LOCATION_REQUIRED_MESSAGE,
  routeAlreadyEnded: ROUTE_ALREADY_ENDED_MESSAGE,
  notificationsHidden: "Notifications are off, so the route status notification may stay hidden. Tracking still works.",
  leftWithoutSubmit: "Visit auto-diverted due to leaving location.",
  eodReassurance: "Unfinished planned stops will close as end-of-day with no Red Alert.",
  eodNoteLabel: "End-of-day note for your ASM *",
  eodNotePlaceholder: "Write at least 5 characters about today's visits, doctor feedback, or anything your ASM should know…",
  eodNoteCaption: "Your ASM receives this note together with all doctor questionnaires and chemist stock checks from today.",
  eodNoteReady: "Ready to send to your ASM",
  endRouteHint: "Tap End Route to stop tracking.",
  doctorLocked: "Walk to door to unlock",
  chemistLocked: "Walk to counter to unlock",
  pinMissing: "No saved pin for this visit. Divert the stop to move on.",
  dwellFinishing: "Unlocking…",
  formUnlocked: "Form Unlocked",
  verifying: "Verifying doorstep location…",
  visitSubmitted: "Visit Submitted",
  visitSubmittedWatermark: "Visit Submitted (Watermark)",
  didNotMeetSubmitted: "Did Not Meet Submitted",
  didNotMeetSubmittedWatermark: "Did Not Meet Submitted (Watermark)",
  divertReassurance: "Already submitted visits stay saved, and you can revisit this stop later today.",
  goBlocked: "Finish or divert your current stop first",
  switchLocked: "Finish or divert your current stop to switch targets",
  adHocHelper: "Showing approved active doctors & chemists in your assigned areas",
} as const;

export const arrivedCopy = (label: string) => `Arrived at ${label}.`;
export const headingToCopy = (label: string) => `Heading to ${label}`;
export const dwellingCopy = (remainingSec: number) => `Standing at doorstep… ${remainingSec}…`;

/** Subset of the shared Badge tones, so a view-model tone can be handed straight to <Badge>. */
export type PillTone = "neutral" | "brand" | "success" | "warning" | "danger" | "info";
export type Pill = { label: string; tone: PillTone };

/** Past this age at an ARRIVED stop the last fix is treated as "Indoor" (the phone sleeps when GPS dies inside). */
export const GPS_INDOOR_STALE_MS = 120_000;

export const RESOLVED_BADGES: Readonly<Record<VisitOutcomeStatus, Pill>> = {
  ON_SITE: { label: "Visit Submitted", tone: "success" },
  SUBMITTED_VIA_WATERMARK: { label: "Visit Submitted", tone: "success" },
  DID_NOT_MEET: { label: "Did Not Meet", tone: "info" },
  LEFT_WITHOUT_SUBMIT: { label: "Auto-diverted (left location)", tone: "danger" },
  MR_DIVERTED: { label: "Diverted", tone: "warning" },
  EOD_AUTO_DIVERT: { label: "Closed at end of day", tone: "neutral" },
};

/* -------------------------------------------------------------------------- */
/* Shared helpers                                                             */
/* -------------------------------------------------------------------------- */

export function formatDistance(meters: number): string {
  return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`;
}

export const directionsUrl = (point: LatLng): string =>
  `https://www.google.com/maps/dir/?api=1&destination=${point.lat},${point.lng}&travelmode=driving`;

/** 1-based position of the stop on today's route. */
export function stopNumberOf(state: TrackerState, stopId: string): number {
  return state.stops.findIndex((stop) => stop.stopId === stopId) + 1;
}

/** Nearest located pin of the stop from the last fix; null without a fix or a located pin. */
function nearestDistanceM(state: TrackerState, stop: TrackerStop): number | null {
  const fix = state.lastFix;
  if (!fix) return null;
  const distances = stop.pins.map((pin) => distanceToPinM(fix, pin)).filter((d): d is number => d !== null);
  return distances.length > 0 ? Math.min(...distances) : null;
}

/**
 * Achieved doorstep watermark distance (meters) for one pin on the stop.
 * Uses the sharp doorstep watermark fix when captured; falls back to the pin's last distance or live fix distance.
 */
export function pinWatermarkDistanceM(state: TrackerState, stop: TrackerStop, pinId: string): number | null {
  const pin = stop.pins.find((candidate) => candidate.pinId === pinId) ?? null;
  const pinState = state.pins[pinId];
  const watermarkDist = pin && pinState?.watermark ? distanceToPinM(pinState.watermark, pin) : null;
  if (watermarkDist !== null) return watermarkDist;
  if (pinState?.lastDistanceM != null) return pinState.lastDistanceM;
  return pin && state.lastFix ? distanceToPinM(state.lastFix, pin) : null;
}

/* -------------------------------------------------------------------------- */
/* Stop categories and GO                                                     */
/* -------------------------------------------------------------------------- */

export type MapPinCategory = "ACTIVE_ARMED" | "UPCOMING_PLANNED" | "DIVERTED_REVISIT" | "COMPLETED";

const CATEGORY_SUBLABEL: Readonly<Record<MapPinCategory, string>> = {
  ACTIVE_ARMED: "Active",
  UPCOMING_PLANNED: "Planned",
  DIVERTED_REVISIT: "Skipped",
  COMPLETED: "Done",
};

const activeStopOf = (state: TrackerState): TrackerStop | null => (state.status === "TRACKING" ? getActiveStop(state) : null);

/** Armed now · has an MR_DIVERTED visit GO can reopen · still untouched · every visit final. */
export function stopCategory(stop: TrackerStop, activeStopId: string | null): MapPinCategory {
  if (stop.stopId === activeStopId) return "ACTIVE_ARMED";
  if (divertedEntities(stop).length > 0) return "DIVERTED_REVISIT";
  if (unresolvedEntities(stop).length > 0) return "UPCOMING_PLANNED";
  return "COMPLETED";
}

/** Why GO is refused right now (ARRIVED at a stop with unfinished visits, engine CANNOT_SWITCH_WHILE_ARRIVED); null = allowed. */
export function switchLockReason(state: TrackerState): string | null {
  const active = activeStopOf(state);
  return active?.status === "ARRIVED" && unresolvedEntities(active).length > 0 ? TRACKER_COPY.goBlocked : null;
}

const isGoTarget = (category: MapPinCategory) => category === "UPCOMING_PLANNED" || category === "DIVERTED_REVISIT";

function finishedTone(stop: TrackerStop): PillTone {
  if (stop.entities.some((entity) => entity.outcome === "LEFT_WITHOUT_SUBMIT")) return "danger";
  return stop.status === "COMPLETED" ? "success" : "warning";
}

const CATEGORY_TONE: Readonly<Record<Exclude<MapPinCategory, "COMPLETED">, PillTone>> = {
  ACTIVE_ARMED: "brand",
  UPCOMING_PLANNED: "neutral",
  DIVERTED_REVISIT: "warning",
};

const categoryTone = (stop: TrackerStop, category: MapPinCategory): PillTone => (category === "COMPLETED" ? finishedTone(stop) : CATEGORY_TONE[category]);

/* -------------------------------------------------------------------------- */
/* Live Route screen                                                          */
/* -------------------------------------------------------------------------- */

export type LiveRoutePhase = "EN_ROUTE" | "ARRIVED" | "ALL_STOPS_DONE" | "ENDED";

/**
 * What the bottom sheet shows: the armed stop · skipped stops the MR can still GO back to (never "All Stops
 * Completed" while one is left) · every visit final · the ended route.
 */
export type RouteSheetMode = "ACTIVE_STOP" | "REVISIT_SKIPPED" | "ALL_DONE" | "ENDED";

export function resolveRouteSheetMode(state: TrackerState): RouteSheetMode {
  if (state.status === "ENDED") return "ENDED";
  if (activeStopOf(state)) return "ACTIVE_STOP";
  return allStopsPermanentlyFinished(state) ? "ALL_DONE" : "REVISIT_SKIPPED";
}

export type MapPinDescriptor = {
  key: string;
  pinId: string;
  stopId: string;
  stopNumber: number;
  kind: PinKind;
  category: MapPinCategory;
  latitude: number;
  longitude: number;
  /** The armed arrival circle (platform radius); null for every disarmed pin. */
  radiusM: number | null;
  /** Finished pins: success, or danger when someone was left without submit, or warning when diverted / closed EOD. */
  tone: PillTone;
  /** Concise name on the map pill: `Dr. Ananya Sharma`, `City Care Hospital`. */
  label: string;
  /** `Active` · `Planned` · `Skipped` · `Done`. */
  sublabel: string;
  /** Preview card line: `Front Door · Sharma Clinic`. */
  detail: string;
  distanceLabel: string | null;
  isAdHoc: boolean;
  /** 1-tap GO from the pin preview is possible right now. */
  canGoNow: boolean;
  /** Set when this pin is a GO target but the MR first has to finish or divert the arrived stop. */
  goBlockedReason: string | null;
};

export type GpsIndicator = Pill & { kind: "SEARCHING" | "FIX" | "INDOOR" };

export type StopEntityView = {
  entityId: string;
  name: string;
  typeLabel: string;
  isChemist: boolean;
  resolved: boolean;
  facility: string | null;
  /** The resolved badge, or `To visit` while open. */
  status: Pill;
};

export type ActiveStopView = {
  stopId: string;
  number: number;
  /** Real target name (`Dr. Ananya Sharma`, `City Care Hospital`). */
  title: string;
  /** `1 of 3`, or `Ad-hoc` for a stop the MR added. */
  progressLabel: string;
  isAdHoc: boolean;
  arrived: boolean;
  entities: StopEntityView[];
  /** `Within 120m` once arrived inside the circle, else `340 m away`. */
  distanceLabel: string | null;
  facility: string | null;
  address: string | null;
  /** `Front Door` · `Main Gate + Chemist counter`. */
  pinTypes: string;
  /** First located pin: the Directions target. */
  directions: LatLng | null;
};

export type StopOverviewRow = {
  stopId: string;
  number: number;
  title: string;
  detail: string;
  status: Pill;
  active: boolean;
  category: MapPinCategory;
  isAdHoc: boolean;
  /** GO is allowed right now (a planned or skipped stop while nothing blocks switching). */
  canGo: boolean;
};

export type LiveRouteViewModel = {
  phase: LiveRoutePhase;
  sheetMode: RouteSheetMode;
  statusPill: Pill;
  gps: GpsIndicator;
  jointVisitDay: boolean;
  visitCompleteEnabled: boolean;
  visitCompleteLabel: string;
  /** Formal divert is allowed before and after arrival, whenever a stop is active. */
  divertEnabled: boolean;
  activeStop: ActiveStopView | null;
  pins: MapPinDescriptor[];
  /** Camera targets: the active stop's located pins (every pin when no stop is active). */
  focus: LatLng[];
  userFix: LatLng | null;
  stops: StopOverviewRow[];
  /** REVISIT_SKIPPED panel: skipped stops first, then any other stop GO can still arm. */
  revisitStops: StopOverviewRow[];
  /** Today's Stops banner + disabled GO while ARRIVED with unfinished visits. */
  switchLockReason: string | null;
};

function resolveGps(state: TrackerState, config: TrackerConfig, nowMonotonicMs: number, arrived: boolean): GpsIndicator {
  const fix = state.lastFix;
  if (!fix) return { kind: "SEARCHING", label: "Searching", tone: "neutral" };
  const stale = projectWallMs(state.clock, nowMonotonicMs) - fix.timestampMs > GPS_INDOOR_STALE_MS;
  if (fix.accuracyM > MAX_COARSE_ACCURACY_M || (arrived && stale)) return { kind: "INDOOR", label: "Indoor", tone: "warning" };
  return { kind: "FIX", label: `GPS ${Math.round(fix.accuracyM)}m`, tone: fix.accuracyM <= config.accuracyBarM ? "success" : "warning" };
}

function statusPillFor(state: TrackerState, active: TrackerStop | null, targets: TargetsById): Pill {
  if (state.status === "ENDED") return { label: "Route ended", tone: "neutral" };
  if (active) {
    const label = stopLabel(active, targets);
    return active.status === "ARRIVED" ? { label: `Arrived · ${label}`, tone: "success" } : { label: `Driving · ${label}`, tone: "brand" };
  }
  if (allStopsPermanentlyFinished(state)) return { label: "All visits completed", tone: "success" };
  const revisitable = state.stops.filter(isSelectableStop).length;
  return { label: `Skipped stops · ${revisitable} to revisit`, tone: "warning" };
}

function overviewStatus(stop: TrackerStop, category: MapPinCategory): Pill {
  switch (category) {
    case "ACTIVE_ARMED":
      return stop.status === "ARRIVED" ? { label: "Arrived", tone: "success" } : { label: "Active", tone: "brand" };
    case "DIVERTED_REVISIT":
      return { label: "Skipped", tone: "warning" };
    case "UPCOMING_PLANNED":
      return { label: "Planned", tone: "neutral" };
    case "COMPLETED":
      if (stop.status === "EOD_AUTO_DIVERT") return { label: "Closed end of day", tone: "neutral" };
      return finishedTone(stop) === "danger" ? { label: "Left location", tone: "danger" } : { label: "Completed", tone: "success" };
  }
}

const OPEN_ENTITY: Pill = { label: "To visit", tone: "neutral" };

function entityViews(stop: TrackerStop, targets: TargetsById): StopEntityView[] {
  return stop.entities.map((entity) => {
    const isChemist = entity.targetType === "CHEMIST";
    const linked = isChemist && (entity.isLinkedChemist || targets.get(entity.entityId)?.is_linked_chemist === true);
    return {
      entityId: entity.entityId,
      name: entityDisplayName(entity),
      typeLabel: linked ? "Linked chemist" : isChemist ? "Chemist" : "Doctor",
      isChemist,
      resolved: entity.outcome !== null,
      facility: facilityOf(entity, targets),
      status: entity.outcome ? RESOLVED_BADGES[entity.outcome] : OPEN_ENTITY,
    };
  });
}

function pinDetail(stop: TrackerStop, pinId: string, kind: PinKind, label: string, targets: TargetsById): string {
  const onPin = stop.entities.filter((entity) => entity.pinId === pinId);
  const facility = onPin.map((entity) => facilityOf(entity, targets)).find((name) => name !== null) ?? null;
  const doctors = onPin.filter((entity) => entity.targetType === "DOCTOR").length;
  const extra = facility === label ? (doctors > 1 ? `${doctors} doctors` : null) : facility;
  return [PIN_KIND_LABEL[kind], extra].filter((part): part is string => !!part).join(" · ");
}

function activeStopView(state: TrackerState, active: TrackerStop, radiusM: number, targets: TargetsById): ActiveStopView {
  const number = stopNumberOf(state, active.stopId);
  const arrived = active.status === "ARRIVED";
  const distance = nearestDistanceM(state, active);
  const firstLocated = active.pins.find((pin) => pin.location)?.location ?? null;
  const address = active.entities.map((entity) => targets.get(entity.entityId)?.address?.trim()).find((value) => !!value) ?? null;
  return {
    stopId: active.stopId,
    number,
    title: stopLabel(active, targets),
    progressLabel: active.isAdHoc ? "Ad-hoc" : `${number} of ${state.stops.length}`,
    isAdHoc: active.isAdHoc,
    arrived,
    entities: entityViews(active, targets),
    distanceLabel: distance === null ? null : arrived && distance <= radiusM ? `Within ${radiusM}m` : `${formatDistance(distance)} away`,
    facility: stopFacility(active, targets),
    address,
    pinTypes: pinTypesLabel(active),
    directions: firstLocated ? { lat: firstLocated.lat, lng: firstLocated.lng } : null,
  };
}

export function buildLiveRouteViewModel(
  state: TrackerState,
  config: TrackerConfig,
  nowMonotonicMs: number,
  plan: RoutePlan | null = null,
): LiveRouteViewModel {
  const targets = targetsById(plan);
  const active = activeStopOf(state);
  const tracking = state.status === "TRACKING";
  const radiusM = arrivalRadiusM(config, state.platform);
  const phase: LiveRoutePhase =
    state.status === "ENDED" ? "ENDED" : !active ? "ALL_STOPS_DONE" : active.status === "ARRIVED" ? "ARRIVED" : "EN_ROUTE";
  const lockReason = switchLockReason(state);
  const fix = state.lastFix;

  const pins: MapPinDescriptor[] = state.stops.flatMap((stop, index) => {
    const category = stopCategory(stop, active?.stopId ?? null);
    const goTarget = tracking && isGoTarget(category);
    return stop.pins.flatMap((pin) => {
      if (!pin.location) return [];
      const label = pinLabel(stop, pin.pinId, targets);
      const distance = fix ? distanceToPinM(fix, pin) : null;
      return [
        {
          key: `${stop.stopId}:${pin.pinId}`,
          pinId: pin.pinId,
          stopId: stop.stopId,
          stopNumber: index + 1,
          kind: pin.kind,
          category,
          latitude: pin.location.lat,
          longitude: pin.location.lng,
          radiusM: category === "ACTIVE_ARMED" ? radiusM : null,
          tone: categoryTone(stop, category),
          label,
          sublabel: CATEGORY_SUBLABEL[category],
          detail: pinDetail(stop, pin.pinId, pin.kind, label, targets),
          distanceLabel: distance === null ? null : `${formatDistance(distance)} away`,
          isAdHoc: stop.isAdHoc,
          canGoNow: goTarget && lockReason === null,
          goBlockedReason: goTarget ? lockReason : null,
        },
      ];
    });
  });

  const stops: StopOverviewRow[] = state.stops.map((stop, index) => {
    const category = stopCategory(stop, active?.stopId ?? null);
    return {
      stopId: stop.stopId,
      number: index + 1,
      title: stopLabel(stop, targets),
      detail: stopDetail(stop, targets),
      status: overviewStatus(stop, category),
      active: category === "ACTIVE_ARMED",
      category,
      isAdHoc: stop.isAdHoc,
      canGo: tracking && isGoTarget(category) && lockReason === null,
    };
  });

  const activePins = pins.filter((pin) => pin.category === "ACTIVE_ARMED");

  return {
    phase,
    sheetMode: resolveRouteSheetMode(state),
    statusPill: statusPillFor(state, active, targets),
    gps: resolveGps(state, config, nowMonotonicMs, phase === "ARRIVED"),
    jointVisitDay: plan?.is_joint_visit_day === true,
    visitCompleteEnabled: phase === "ARRIVED",
    visitCompleteLabel: phase === "ARRIVED" ? "Visit Complete" : `Within ${radiusM}m to unlock`,
    divertEnabled: active !== null,
    activeStop: active ? activeStopView(state, active, radiusM, targets) : null,
    pins,
    focus: (activePins.length > 0 ? activePins : pins).map((pin) => ({ lat: pin.latitude, lng: pin.longitude })),
    userFix: fix ? { lat: fix.lat, lng: fix.lng } : null,
    stops,
    revisitStops: [
      ...stops.filter((row) => row.category === "DIVERTED_REVISIT"),
      ...stops.filter((row) => row.category === "UPCOMING_PLANNED"),
    ],
    switchLockReason: tracking ? lockReason : null,
  };
}

export type StopSection = { key: MapPinCategory; title: string; rows: StopOverviewRow[] };

const SECTION_ORDER: readonly { key: MapPinCategory; title: string }[] = [
  { key: "ACTIVE_ARMED", title: "Active now" },
  { key: "UPCOMING_PLANNED", title: "Planned" },
  { key: "DIVERTED_REVISIT", title: "Skipped · revisit" },
  { key: "COMPLETED", title: "Completed" },
];

/** Today's Stops sections in a fixed order (route order inside each); empty sections are dropped. */
export function groupStopRows(rows: readonly StopOverviewRow[]): StopSection[] {
  return SECTION_ORDER.map((section) => ({ ...section, rows: rows.filter((row) => row.category === section.key) })).filter((section) => section.rows.length > 0);
}

/* -------------------------------------------------------------------------- */
/* Target-pick divert                                                         */
/* -------------------------------------------------------------------------- */

export type DivertTargetOption = {
  stopId: string;
  label: string;
  detail: string;
  /** PLANNED: untouched · SKIPPED: diverted earlier, GO reopens it. */
  kind: "PLANNED" | "SKIPPED";
  badge: Pill;
  isAdHoc: boolean;
};

export type DivertTargets = {
  options: DivertTargetOption[];
  /** The next untouched planned stop (what the engine arms when no target is picked), else null. */
  defaultStopId: string | null;
  /** "Decide later" is offered only when no planned stop is left (otherwise the engine arms the next one anyway). */
  allowNoTarget: boolean;
};

/** Every other stop the divert can hand over to: untouched planned stops first, then skipped ones (route order in each). */
export function buildDivertTargetOptions(state: TrackerState, plan: RoutePlan | null = null): DivertTargets {
  const targets = targetsById(plan);
  const candidates = state.stops.filter((stop) => stop.stopId !== state.activeStopId && isSelectableStop(stop));
  const option = (stop: TrackerStop, kind: DivertTargetOption["kind"]): DivertTargetOption => ({
    stopId: stop.stopId,
    label: stopLabel(stop, targets),
    detail: stopDetail(stop, targets),
    kind,
    badge: kind === "PLANNED" ? { label: "Planned", tone: "neutral" } : { label: "Skipped", tone: "warning" },
    isAdHoc: stop.isAdHoc,
  });
  const planned = candidates.filter((stop) => divertedEntities(stop).length === 0).map((stop) => option(stop, "PLANNED"));
  const skipped = candidates.filter((stop) => divertedEntities(stop).length > 0).map((stop) => option(stop, "SKIPPED"));
  return { options: [...planned, ...skipped], defaultStopId: planned[0]?.stopId ?? null, allowNoTarget: planned.length === 0 };
}

export const divertCtaLabel = (target: Pick<DivertTargetOption, "label"> | null): string => (target ? `Divert & Go to ${target.label}` : "Confirm Divert");

/* -------------------------------------------------------------------------- */
/* Modal Hub                                                                  */
/* -------------------------------------------------------------------------- */

export type HubRowState = "LOCKED" | "DWELLING" | "UNLOCKED" | "RESOLVED";

export type HubRow = {
  entityId: string;
  pinId: string;
  name: string;
  typeLabel: string;
  isChemist: boolean;
  /** Clinic name, else address, from today's plan. */
  facility: string | null;
  state: HubRowState;
  /** LOCKED: unlock instruction · DWELLING: live countdown · UNLOCKED: "Form Unlocked" · RESOLVED: the badge label. */
  message: string;
  /** LOCKED only: live distance to this entity's own pin. */
  distanceLabel: string | null;
  /** Closest / achieved doorstep watermark distance in meters (null if unavailable). */
  watermarkDistanceM: number | null;
  /** DWELLING only. */
  remainingSec: number | null;
  /** 0..1 while dwelling, 1 once unlocked, null otherwise. */
  progress: number | null;
  badge: Pill | null;
  /** Log Visit + Did Not Meet. */
  actionsEnabled: boolean;
};

export type ModalHubViewModel = {
  stopId: string | null;
  stopNumber: number | null;
  title: string;
  rows: HubRow[];
  /** Drives the Divert Remaining footer; false once every entity on the stop is finished. */
  hasUnresolvedEntities: boolean;
};

const EMPTY_HUB: ModalHubViewModel = { stopId: null, stopNumber: null, title: "", rows: [], hasUnresolvedEntities: false };

export function buildModalHubViewModel(
  state: TrackerState,
  config: TrackerConfig,
  nowMonotonicMs: number,
  plan: RoutePlan | null = null,
): ModalHubViewModel {
  const stop = activeStopOf(state);
  if (!stop) return EMPTY_HUB;
  const targets = targetsById(plan);
  const elapsedNow = projectElapsedMs(state.clock, nowMonotonicMs);
  const dwellMs = config.doorstepDwellSec * 1000;
  const views = new Map(entityViews(stop, targets).map((view) => [view.entityId, view]));

  const rows = stop.entities.map((entity): HubRow => {
    const view = views.get(entity.entityId)!;
    const pin = stop.pins.find((candidate) => candidate.pinId === entity.pinId) ?? null;
    const pinState = state.pins[entity.pinId];
    const target = targets.get(entity.entityId);
    const base = {
      entityId: entity.entityId,
      pinId: entity.pinId,
      name: view.name,
      typeLabel: view.typeLabel,
      isChemist: view.isChemist,
      facility: view.facility || target?.address?.trim() || null,
      distanceLabel: null,
      watermarkDistanceM: pinWatermarkDistanceM(state, stop, entity.pinId),
      remainingSec: null,
      progress: null,
      actionsEnabled: false,
    };

    if (entity.outcome !== null) {
      const badge = RESOLVED_BADGES[entity.outcome];
      return { ...base, state: "RESOLVED", message: badge.label, badge };
    }
    if (pinState?.dwellUnlocked) {
      return { ...base, state: "UNLOCKED", message: TRACKER_COPY.formUnlocked, progress: 1, badge: { label: TRACKER_COPY.formUnlocked, tone: "success" }, actionsEnabled: true };
    }
    if (stop.status === "ARRIVED" && pinState?.dwellStartedAt) {
      const elapsed = Math.max(0, elapsedNow - pinState.dwellStartedAt.elapsedMs);
      const remainingSec = Math.max(0, Math.ceil((dwellMs - elapsed) / 1000));
      return {
        ...base,
        state: "DWELLING",
        message: remainingSec > 0 ? dwellingCopy(remainingSec) : TRACKER_COPY.dwellFinishing,
        remainingSec,
        progress: dwellMs > 0 ? Math.min(1, elapsed / dwellMs) : 1,
        badge: null,
      };
    }
    const distance = pin && state.lastFix ? distanceToPinM(state.lastFix, pin) : null;
    const message = !pin?.location ? TRACKER_COPY.pinMissing : view.isChemist ? TRACKER_COPY.chemistLocked : TRACKER_COPY.doctorLocked;
    return { ...base, state: "LOCKED", message, distanceLabel: distance === null ? null : `${formatDistance(distance)} away`, badge: null };
  });

  return {
    stopId: stop.stopId,
    stopNumber: stopNumberOf(state, stop.stopId),
    title: stopLabel(stop, targets),
    rows,
    hasUnresolvedEntities: unresolvedEntities(stop).length > 0,
  };
}

/**
 * "Dr. One done — heading to Dr. Two" once the stop the hub (or divert) was opened for is no longer the active one;
 * "… is next at this gate" when the next stop shares the Main Gate the MR is already standing at.
 */
export function buildStopAdvanceMessage(state: TrackerState | null, previousStopId: string, plan: RoutePlan | null = null): string | null {
  if (!state || state.status !== "TRACKING" || state.activeStopId === previousStopId) return null;
  const previous = state.stops.find((stop) => stop.stopId === previousStopId);
  if (!previous) return null;
  const targets = targetsById(plan);
  const head = `${stopLabel(previous, targets)} ${previous.status === "MR_DIVERTED" ? "diverted" : "done"}`;
  const next = getActiveStop(state);
  if (next?.status === "ARRIVED") return `${head} — ${stopLabel(next, targets)} is next at this gate`;
  if (next) return `${head} — heading to ${stopLabel(next, targets)}`;
  return allStopsPermanentlyFinished(state) ? `${head} — all visits completed` : `${head} — revisit a skipped stop or End Route`;
}

/* -------------------------------------------------------------------------- */
/* Live feedback (toasts, Red Alert banner)                                   */
/* -------------------------------------------------------------------------- */

export type TrackerFeedback =
  | { kind: "ARRIVED"; message: string }
  | { kind: "LEFT_WITHOUT_SUBMIT"; message: string; entityNames: string[] };

/** What the MR is told about one engine transition. Several LEFT_WITHOUT_SUBMIT rows collapse into one Red Alert. */
export function deriveTrackerFeedback(events: readonly TrackerEvent[], state: TrackerState | null): TrackerFeedback[] {
  if (!state) return [];
  const feedback: TrackerFeedback[] = [];
  const left: string[] = [];
  for (const event of events) {
    if (event.type === "ARRIVED") {
      const stop = state.stops.find((candidate) => candidate.stopId === event.stopId);
      if (stop) feedback.push({ kind: "ARRIVED", message: arrivedCopy(stopLabel(stop)) });
    }
    if (event.type === "LEFT_WITHOUT_SUBMIT") {
      const entity = state.stops.flatMap((stop) => stop.entities).find((candidate) => candidate.entityId === event.entityId);
      if (entity) left.push(entityDisplayName(entity));
    }
  }
  if (left.length > 0) feedback.push({ kind: "LEFT_WITHOUT_SUBMIT", message: TRACKER_COPY.leftWithoutSubmit, entityNames: left });
  return feedback;
}

/* -------------------------------------------------------------------------- */
/* End Route                                                                  */
/* -------------------------------------------------------------------------- */

export type RouteSummaryCounts = {
  /** Every doctor / chemist on today's route. */
  planned: number;
  /** ON_SITE + SUBMITTED_VIA_WATERMARK. */
  submitted: number;
  didNotMeet: number;
  /** Formal MR_DIVERTED. */
  diverted: number;
  leftWithoutSubmit: number;
  /** Already closed as EOD_AUTO_DIVERT (after End Route). */
  endOfDay: number;
  /** Still open: End Route closes these as EOD_AUTO_DIVERT, with no Red Alert. */
  remainingToAutoClose: number;
};

export function buildEndRouteSummary(state: TrackerState): RouteSummaryCounts {
  const counts: RouteSummaryCounts = { planned: 0, submitted: 0, didNotMeet: 0, diverted: 0, leftWithoutSubmit: 0, endOfDay: 0, remainingToAutoClose: 0 };
  for (const entity of state.stops.flatMap((stop) => stop.entities)) {
    counts.planned += 1;
    switch (entity.outcome) {
      case "ON_SITE":
      case "SUBMITTED_VIA_WATERMARK":
        counts.submitted += 1;
        break;
      case "DID_NOT_MEET":
        counts.didNotMeet += 1;
        break;
      case "MR_DIVERTED":
        counts.diverted += 1;
        break;
      case "LEFT_WITHOUT_SUBMIT":
        counts.leftWithoutSubmit += 1;
        break;
      case "EOD_AUTO_DIVERT":
        counts.endOfDay += 1;
        break;
      case null:
        counts.remainingToAutoClose += 1;
        break;
    }
  }
  return counts;
}

export type EodNoteValidation = { trimmedLength: number; minLength: number; isValid: boolean; helperText: string };

/** Live progress for the mandatory ASM day note (the engine refuses End Route below the same minimum). */
export function validateEodNote(note: string): EodNoteValidation {
  const trimmedLength = note.trim().length;
  const base = { trimmedLength, minLength: EOD_NOTE_MIN_LENGTH };
  if (trimmedLength > EOD_NOTE_MAX_LENGTH) return { ...base, isValid: false, helperText: `Keep your note under ${EOD_NOTE_MAX_LENGTH} characters` };
  if (trimmedLength < EOD_NOTE_MIN_LENGTH) return { ...base, isValid: false, helperText: `${trimmedLength} / ${EOD_NOTE_MIN_LENGTH} characters minimum` };
  return { ...base, isValid: true, helperText: TRACKER_COPY.eodNoteReady };
}

/* -------------------------------------------------------------------------- */
/* Sniper Ping copy                                                           */
/* -------------------------------------------------------------------------- */

export type SniperPurpose = "VISIT" | "DID_NOT_MEET";

export type SniperOutcomeCopy =
  | { kind: "SUCCESS"; title: string }
  | { kind: "BLOCKED"; code: SniperBlockCode; title: string; message: string; canRetry: boolean };

const BLOCK_TITLES: Readonly<Record<SniperBlockCode, string>> = {
  NOT_ACTIVE: "This visit is closed",
  DWELL_LOCKED: "Form still locked",
  TOO_FAR: "Too far from the doorstep",
  WATERMARK_EXPIRED: "Watermark expired",
};

/** Exact Master Guide copy for a Sniper Ping result. Hard blocks keep their message verbatim. */
export function sniperOutcomeCopy(evaluation: SniperEvaluation, purpose: SniperPurpose): SniperOutcomeCopy {
  if (!evaluation.allowed) {
    return { kind: "BLOCKED", code: evaluation.code, title: BLOCK_TITLES[evaluation.code], message: evaluation.reason, canRetry: evaluation.code !== "NOT_ACTIVE" };
  }
  const watermark = evaluation.mode === "SUBMITTED_VIA_WATERMARK";
  if (purpose === "DID_NOT_MEET") return { kind: "SUCCESS", title: watermark ? TRACKER_COPY.didNotMeetSubmittedWatermark : TRACKER_COPY.didNotMeetSubmitted };
  return { kind: "SUCCESS", title: watermark ? TRACKER_COPY.visitSubmittedWatermark : TRACKER_COPY.visitSubmitted };
}

/* -------------------------------------------------------------------------- */
/* Reasons (Did Not Meet, Formal Divert)                                      */
/* -------------------------------------------------------------------------- */

export const OTHER_REASON = "Other";
export const DIVERT_REASONS = ["Clinic Closed", "Doctor Unavailable", "Doctor Refused", "Road / Access Issue", OTHER_REASON] as const;
/** Keeps "<chip>: <note>" well under the 500-character payload cap. */
export const REASON_NOTE_MAX_LENGTH = 300;

export type ReasonResult = { ok: true; reason: string } | { ok: false; error: string };

/** A chip is required; "Other" also requires a note. An optional note on any other chip is appended to it. */
export function composeReason(choice: string | null, note: string): ReasonResult {
  const trimmed = note.trim();
  if (!choice) return { ok: false, error: "Pick a reason." };
  if (choice === OTHER_REASON) return trimmed ? { ok: true, reason: trimmed } : { ok: false, error: "Add a short note for Other." };
  return { ok: true, reason: trimmed ? `${choice}: ${trimmed}` : choice };
}

/* -------------------------------------------------------------------------- */
/* Home                                                                       */
/* -------------------------------------------------------------------------- */

export type RouteTrackingStatus = "OPEN" | "ENDED" | null;

/**
 * Whether today's plan is being tracked on this phone right now (Resume Active Route) or was ended here.
 * A session whose IST day is already over is not an open route, so Home does not offer Resume for it.
 */
export function routeTrackingStatus(state: TrackerState | null, planId: string | null, todayIst?: string): RouteTrackingStatus {
  if (!state || !planId || state.routePlanId !== planId) return null;
  if (todayIst && isPastIstRouteDate(getCurrentIstDateString(new Date(state.startedAtMs)), todayIst)) return null;
  return state.status === "TRACKING" ? "OPEN" : "ENDED";
}
