import type { VisitOutcomeStatus } from "@dravya/shared";
import type { RoutePlan, RouteTarget } from "../../api/read-models";
import { projectElapsedMs, projectWallMs } from "./clock";
import { arrivalRadiusM, MAX_COARSE_ACCURACY_M, type TrackerConfig } from "./config";
import { distanceToPinM } from "./geo";
import { LOCATION_REQUIRED_MESSAGE, ROUTE_ALREADY_ENDED_MESSAGE } from "./runtime";
import { SNIPER_MESSAGES, type SniperBlockCode, type SniperEvaluation } from "./sniper";
import { allStopsPermanentlyFinished, getActiveStop, unresolvedEntities } from "./state-queries";
import type { LatLng, PinKind, StopStatus, TrackerEntity, TrackerEvent, TrackerState, TrackerStop } from "./types";

/**
 * Live Route screen view-models (Master Guide §5–§11, §15). Pure: every label, tone and enabled flag the route
 * screen, Modal Hub and End Route modal render is decided here from TrackerState + TrackerConfig (+ the route plan for
 * clinic names), so React components only lay things out.
 */

export { SNIPER_MESSAGES };

export const TRACKER_COPY = {
  locationRequired: LOCATION_REQUIRED_MESSAGE,
  routeAlreadyEnded: ROUTE_ALREADY_ENDED_MESSAGE,
  notificationsHidden: "Notifications are off, so the route status notification may stay hidden. Tracking still works.",
  leftWithoutSubmit: "Visit auto-diverted due to leaving location.",
  eodReassurance: "Unfinished stops will close as end-of-day with no Red Alert.",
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
  divertReassurance: "Visits already submitted or marked Did Not Meet on this stop stay saved. Only the remaining visits close as Diverted.",
} as const;

export const arrivedCopy = (stopNumber: number) => `Arrived at Stop ${stopNumber}.`;
export const dwellingCopy = (remainingSec: number) => `Standing at doorstep… ${remainingSec}…`;

/** Subset of the shared Badge tones, so a view-model tone can be handed straight to <Badge>. */
export type PillTone = "neutral" | "brand" | "success" | "warning" | "danger" | "info";
export type Pill = { label: string; tone: PillTone };

/** Past this age at an ARRIVED stop the last fix is treated as "Indoor" (the phone sleeps when GPS dies inside). */
export const GPS_INDOOR_STALE_MS = 120_000;

const FINISHED: ReadonlySet<StopStatus> = new Set(["COMPLETED", "MR_DIVERTED", "EOD_AUTO_DIVERT"]);
export const isStopFinished = (stop: TrackerStop): boolean => FINISHED.has(stop.status);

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

/** 1-based position of the stop on today's route (the number the MR sees everywhere). */
export function stopNumberOf(state: TrackerState, stopId: string): number {
  return state.stops.findIndex((stop) => stop.stopId === stopId) + 1;
}

const targetsById = (plan: RoutePlan | null): Map<string, RouteTarget> =>
  new Map((plan?.stops ?? []).flatMap((stop) => stop.targets.map((target) => [target.id, target] as const)));

export const entityDisplayName = (entity: TrackerEntity): string =>
  entity.name?.trim() || (entity.targetType === "CHEMIST" ? "Unnamed chemist" : "Unnamed doctor");

function stopTitle(stop: TrackerStop, targets: Map<string, RouteTarget>): string {
  const first = stop.entities[0];
  if (!first) return "Stop";
  const clinic = targets.get(first.entityId)?.clinic_name?.trim();
  if (clinic) return clinic;
  const extra = stop.entities.length - 1;
  return extra > 0 ? `${entityDisplayName(first)} +${extra}` : entityDisplayName(first);
}

/** Nearest located pin of the stop from the last fix; null without a fix or a located pin. */
function nearestDistanceM(state: TrackerState, stop: TrackerStop): number | null {
  const fix = state.lastFix;
  if (!fix) return null;
  const distances = stop.pins.map((pin) => distanceToPinM(fix, pin)).filter((d): d is number => d !== null);
  return distances.length > 0 ? Math.min(...distances) : null;
}

/* -------------------------------------------------------------------------- */
/* Live Route screen                                                          */
/* -------------------------------------------------------------------------- */

export type LiveRoutePhase = "EN_ROUTE" | "ARRIVED" | "ALL_STOPS_DONE" | "ENDED";
export type MapPinCategory = "ACTIVE_ARMED" | "UPCOMING_DISARMED" | "COMPLETED";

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
  title: string;
};

export type GpsIndicator = Pill & { kind: "SEARCHING" | "FIX" | "INDOOR" };

export type StopEntityView = { entityId: string; name: string; typeLabel: string; isChemist: boolean; resolved: boolean };

export type ActiveStopView = {
  stopId: string;
  number: number;
  title: string;
  arrived: boolean;
  entities: StopEntityView[];
  distanceLabel: string | null;
  /** First located pin: the Directions target. */
  directions: LatLng | null;
};

export type StopOverviewRow = { stopId: string; number: number; title: string; detail: string; status: Pill; active: boolean };

export type LiveRouteViewModel = {
  phase: LiveRoutePhase;
  progressLabel: string;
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
};

function resolveGps(state: TrackerState, config: TrackerConfig, nowMonotonicMs: number, arrived: boolean): GpsIndicator {
  const fix = state.lastFix;
  if (!fix) return { kind: "SEARCHING", label: "Searching", tone: "neutral" };
  const stale = projectWallMs(state.clock, nowMonotonicMs) - fix.timestampMs > GPS_INDOOR_STALE_MS;
  if (fix.accuracyM > MAX_COARSE_ACCURACY_M || (arrived && stale)) return { kind: "INDOOR", label: "Indoor", tone: "warning" };
  return { kind: "FIX", label: `GPS ${Math.round(fix.accuracyM)}m`, tone: fix.accuracyM <= config.accuracyBarM ? "success" : "warning" };
}

function finishedTone(stop: TrackerStop): PillTone {
  if (stop.entities.some((entity) => entity.outcome === "LEFT_WITHOUT_SUBMIT")) return "danger";
  return stop.status === "COMPLETED" ? "success" : "warning";
}

function overviewStatus(stop: TrackerStop, active: boolean): Pill {
  if (active) return stop.status === "ARRIVED" ? { label: "Arrived", tone: "success" } : { label: "Active", tone: "brand" };
  switch (stop.status) {
    case "COMPLETED":
      return finishedTone(stop) === "danger" ? { label: "Left location", tone: "danger" } : { label: "Completed", tone: "success" };
    case "MR_DIVERTED":
      return { label: "Diverted", tone: "warning" };
    case "EOD_AUTO_DIVERT":
      return { label: "Closed end of day", tone: "neutral" };
    default:
      return { label: "Upcoming", tone: "neutral" };
  }
}

function entityViews(stop: TrackerStop, targets: Map<string, RouteTarget>): StopEntityView[] {
  return stop.entities.map((entity) => {
    const isChemist = entity.targetType === "CHEMIST";
    const linked = isChemist && targets.get(entity.entityId)?.is_linked_chemist === true;
    return {
      entityId: entity.entityId,
      name: entityDisplayName(entity),
      typeLabel: linked ? "Linked chemist" : isChemist ? "Chemist" : "Doctor",
      isChemist,
      resolved: entity.outcome !== null,
    };
  });
}

export function buildLiveRouteViewModel(
  state: TrackerState,
  config: TrackerConfig,
  nowMonotonicMs: number,
  plan: RoutePlan | null = null,
): LiveRouteViewModel {
  const targets = targetsById(plan);
  const active = state.status === "TRACKING" ? getActiveStop(state) : null;
  const total = state.stops.length;
  const finishedCount = state.stops.filter(isStopFinished).length;
  const radiusM = arrivalRadiusM(config, state.platform);
  const phase: LiveRoutePhase =
    state.status === "ENDED" ? "ENDED" : !active ? "ALL_STOPS_DONE" : active.status === "ARRIVED" ? "ARRIVED" : "EN_ROUTE";
  const activeNumber = active ? stopNumberOf(state, active.stopId) : 0;

  const progressLabel = active ? `Stop ${activeNumber} of ${total}` : `${finishedCount} of ${total} stops done`;
  const statusPill: Pill =
    phase === "EN_ROUTE"
      ? { label: `Driving to Stop ${activeNumber}`, tone: "info" }
      : phase === "ARRIVED"
        ? { label: `Arrived at Stop ${activeNumber}`, tone: "success" }
        : phase === "ALL_STOPS_DONE"
          ? { label: "All Stops Completed", tone: "success" }
          : { label: "Route Ended", tone: "neutral" };

  const pins: MapPinDescriptor[] = state.stops.flatMap((stop, index) => {
    const isActive = stop.stopId === active?.stopId;
    const category: MapPinCategory = isActive ? "ACTIVE_ARMED" : isStopFinished(stop) ? "COMPLETED" : "UPCOMING_DISARMED";
    const tone: PillTone = category === "COMPLETED" ? finishedTone(stop) : category === "ACTIVE_ARMED" ? "brand" : "neutral";
    const title = `Stop ${index + 1} · ${stopTitle(stop, targets)}`;
    return stop.pins.flatMap((pin) =>
      pin.location
        ? [
            {
              key: `${stop.stopId}:${pin.pinId}`,
              pinId: pin.pinId,
              stopId: stop.stopId,
              stopNumber: index + 1,
              kind: pin.kind,
              category,
              latitude: pin.location.lat,
              longitude: pin.location.lng,
              radiusM: isActive ? radiusM : null,
              tone,
              title,
            },
          ]
        : [],
    );
  });

  const activePins = pins.filter((pin) => pin.category === "ACTIVE_ARMED");
  const distance = active ? nearestDistanceM(state, active) : null;
  const firstLocated = active?.pins.find((pin) => pin.location)?.location ?? null;

  return {
    phase,
    progressLabel,
    statusPill,
    gps: resolveGps(state, config, nowMonotonicMs, phase === "ARRIVED"),
    jointVisitDay: plan?.is_joint_visit_day === true,
    visitCompleteEnabled: phase === "ARRIVED",
    visitCompleteLabel: phase === "ARRIVED" ? "Visit Complete" : `Move within ${radiusM}m to unlock`,
    divertEnabled: active !== null,
    activeStop: active
      ? {
          stopId: active.stopId,
          number: activeNumber,
          title: stopTitle(active, targets),
          arrived: active.status === "ARRIVED",
          entities: entityViews(active, targets),
          distanceLabel: distance === null ? null : `${formatDistance(distance)} away`,
          directions: firstLocated ? { lat: firstLocated.lat, lng: firstLocated.lng } : null,
        }
      : null,
    pins,
    focus: (activePins.length > 0 ? activePins : pins).map((pin) => ({ lat: pin.latitude, lng: pin.longitude })),
    userFix: state.lastFix ? { lat: state.lastFix.lat, lng: state.lastFix.lng } : null,
    stops: state.stops.map((stop, index) => ({
      stopId: stop.stopId,
      number: index + 1,
      title: stopTitle(stop, targets),
      detail: entityViews(stop, targets)
        .map((entity) => entity.name)
        .join(", "),
      status: overviewStatus(stop, stop.stopId === active?.stopId),
      active: stop.stopId === active?.stopId,
    })),
  };
}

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
  const stop = state.status === "TRACKING" ? getActiveStop(state) : null;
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
      facility: target?.clinic_name?.trim() || target?.address?.trim() || null,
      distanceLabel: null,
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
    title: stopTitle(stop, targets),
    rows,
    hasUnresolvedEntities: unresolvedEntities(stop).length > 0,
  };
}

/** "Stop 2 Complete — Arming Stop 3" once the stop the hub was opened for is no longer the active one. */
export function buildStopAdvanceMessage(state: TrackerState | null, previousStopId: string): string | null {
  if (!state || state.status !== "TRACKING" || state.activeStopId === previousStopId) return null;
  const previous = state.stops.find((stop) => stop.stopId === previousStopId);
  if (!previous) return null;
  const verb = previous.status === "MR_DIVERTED" ? "Diverted" : "Complete";
  const head = `Stop ${stopNumberOf(state, previousStopId)} ${verb}`;
  const next = getActiveStop(state);
  if (next) return `${head} — Arming Stop ${stopNumberOf(state, next.stopId)}`;
  return allStopsPermanentlyFinished(state) ? `${head} — All stops finished` : `${head} — Revisit a diverted stop or End Route`;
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
    if (event.type === "ARRIVED") feedback.push({ kind: "ARRIVED", message: arrivedCopy(stopNumberOf(state, event.stopId)) });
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
  MOCK_LOCATION: "Mock location detected",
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
export const DOCTOR_DID_NOT_MEET_REASONS = ["Doctor in Surgery", "On Leave", "Clinic Closed", "Emergency", OTHER_REASON] as const;
export const CHEMIST_DID_NOT_MEET_REASONS = ["Owner Unavailable", "On Leave", "Shop Closed", "Emergency", OTHER_REASON] as const;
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

/** Whether today's plan is being tracked on this phone right now (Resume Active Route) or was ended here. */
export function routeTrackingStatus(state: TrackerState | null, planId: string | null): RouteTrackingStatus {
  if (!state || !planId || state.routePlanId !== planId) return null;
  return state.status === "TRACKING" ? "OPEN" : "ENDED";
}
