import type {
  ChemistAuditExecution,
  DevicePlatform,
  DidNotMeetDetails,
  DoctorVisitExecution,
  RouteStartPayload,
  VisitSubmissionPayload,
} from "@dravya/shared";
import type { NewOutboxItem } from "../../storage/outbox";
import { projectElapsedMs } from "./clock";
import { isValidFix } from "./geo";
import type { SniperEvaluation } from "./sniper";
import type { ClockTick, LocationPing, ResolveOutcome, TrackerEvent, TrackerState } from "./types";

/** Upper bound of every distance / accuracy field in the sync payload schemas. */
const PAYLOAD_METERS_MAX = 100_000;
const TIME_ON_SITE_MAX_SEC = 86_400;

const iso = (ms: number) => new Date(ms).toISOString();
const meters = (value: number) => Math.min(PAYLOAD_METERS_MAX, Math.round(value * 10) / 10);
const gpsFix = (fix: { lat: number; lng: number; accuracyM: number }) => ({
  latitude: fix.lat,
  longitude: fix.lng,
  accuracy_meters: meters(fix.accuracyM),
});

/**
 * The POST /api/sync/batch item for a tracker event, or null for UI-only events. RED_ALERT is UI-only: the server
 * raises the Red Alert itself when it records the LEFT_WITHOUT_SUBMIT item. STOP_REOPENED is UI-only too: the server
 * keeps the MR_DIVERTED row until a revisit outcome replaces it.
 */
export function trackerEventToOutboxItem(event: TrackerEvent): NewOutboxItem | null {
  switch (event.type) {
    case "LOCATION_PING":
      return {
        event_type: "LOCATION_PING",
        occurred_at: iso(event.atMs),
        payload: { route_plan_id: event.routePlanId, ...gpsFix(event.fix), platform: event.platform },
      };
    case "YELLOW_ALERT":
      return {
        event_type: "YELLOW_ALERT",
        occurred_at: iso(event.atMs),
        payload: {
          route_stop_target_id: event.entityId,
          gray_zone_started_at: iso(event.grayZoneStartedAtMs),
          ...(event.distanceM !== null ? { distance_meters: meters(event.distanceM) } : {}),
          ...(event.fix ? { fix: gpsFix(event.fix) } : {}),
        },
      };
    case "LEFT_WITHOUT_SUBMIT":
      return {
        event_type: "LEFT_WITHOUT_SUBMIT",
        occurred_at: iso(event.atMs),
        payload: {
          route_stop_target_id: event.entityId,
          ...(event.arrivedAtMs !== null ? { arrived_at: iso(event.arrivedAtMs) } : {}),
          ...(event.distanceM !== null ? { distance_meters: meters(event.distanceM) } : {}),
          ...(event.fix ? { departure_fix: gpsFix(event.fix) } : {}),
        },
      };
    case "MR_DIVERTED":
      return {
        event_type: "MR_DIVERTED",
        occurred_at: iso(event.atMs),
        payload: { route_stop_target_id: event.entityId, divert_reason: event.reason },
      };
    case "EOD_AUTO_DIVERT":
      return { event_type: "EOD_AUTO_DIVERT", occurred_at: iso(event.atMs), payload: { route_stop_target_id: event.entityId } };
    case "AD_HOC_STOP_ADDED":
      return {
        event_type: "AD_HOC_STOP_ADDED",
        occurred_at: iso(event.atMs),
        payload: {
          route_plan_id: event.routePlanId,
          route_plan_stop_id: event.stopId,
          targets: event.targets.map((target) => ({
            route_stop_target_id: target.targetId,
            target_type: target.targetType,
            ...(target.targetType === "DOCTOR" ? { doctor_id: target.subjectId } : { chemist_id: target.subjectId }),
            is_linked_chemist: target.isLinkedChemist,
          })),
        },
      };
    case "ROUTE_ENDED":
      return {
        event_type: "ROUTE_ENDED",
        occurred_at: iso(event.atMs),
        payload: { route_plan_id: event.routePlanId, eod_note: event.eodNote },
      };
    default:
      return null;
  }
}

/** ROUTE_START committed in the same transaction as the tracker flipping to TRACKING. */
export function routeStartToOutboxItem(input: {
  routePlanId: string;
  startedAtMs: number;
  platform: DevicePlatform;
  fix: LocationPing | null;
}): NewOutboxItem {
  const startedAt = iso(input.startedAtMs);
  const fix = input.fix && !input.fix.mocked && isValidFix(input.fix) ? input.fix : null;
  const payload: RouteStartPayload = {
    route_plan_id: input.routePlanId,
    started_at: startedAt,
    platform: input.platform,
    ...(fix
      ? { start_fix: { latitude: fix.lat, longitude: fix.lng, accuracy_meters: Math.min(PAYLOAD_METERS_MAX, fix.accuracyM) } }
      : {}),
  };
  return { event_type: "ROUTE_START", occurred_at: startedAt, payload };
}

export type VisitSubmissionInput = {
  state: TrackerState;
  entityId: string;
  outcome: ResolveOutcome;
  /** A passed Sniper Ping: its mode decides which GPS proof travels (clean sniper fix, or the pin's watermark). */
  evaluation: Extract<SniperEvaluation, { allowed: true }>;
  fix: LocationPing | null;
  /** Required (and only sent) for DID_NOT_MEET. */
  didNotMeetReason?: string;
  /** Step 4.5 forms. At most one is set; they are stored on the payload under the server's camelCase keys. */
  doctorVisitExecution?: DoctorVisitExecution;
  chemistAuditExecution?: ChemistAuditExecution;
  didNotMeetDetails?: DidNotMeetDetails;
  now: ClockTick;
};

/**
 * The VISIT_SUBMISSION row committed together with a passed submit. Accuracy and distance are sent unrounded so the
 * server applies the 20m / 50m bars to exactly the numbers the device evaluated.
 * Step 4.5 forms sit on the payload itself. A legacy submit omits all three.
 */
export function visitSubmissionToOutboxItem(input: VisitSubmissionInput): NewOutboxItem {
  const { state, entityId, outcome, evaluation, fix, now } = input;
  const stop = state.stops.find((candidate) => candidate.entities.some((entity) => entity.entityId === entityId));
  const entity = stop?.entities.find((candidate) => candidate.entityId === entityId);
  const arrivedAt = stop?.arrivedAt ?? null;
  // Mocked sniper coords still travel as GPS proof so ON_SITE stays schema-valid; the server quarantines via gpsMocked.
  const sniper = fix && isValidFix(fix) ? fix : null;
  const watermark = evaluation.mode === "SUBMITTED_VIA_WATERMARK" ? evaluation.watermark : null;
  const onSiteSec = arrivedAt ? Math.round((projectElapsedMs(state.clock, now.monotonicMs) - arrivedAt.elapsedMs) / 1000) : null;
  const pinMocked = entity?.pinId ? state.pins[entity.pinId]?.mockedSeen === true : false;
  const gpsMocked = fix?.mocked === true || pinMocked;

  const payload: VisitSubmissionPayload = {
    route_stop_target_id: entityId,
    status: outcome,
    met: outcome !== "DID_NOT_MEET",
    ...(outcome === "DID_NOT_MEET" ? { did_not_meet_reason: (input.didNotMeetReason ?? "").trim() } : {}),
    ...(arrivedAt ? { arrived_at: iso(arrivedAt.wallMs) } : {}),
    ...(onSiteSec !== null ? { time_on_site_seconds: Math.min(TIME_ON_SITE_MAX_SEC, Math.max(0, onSiteSec)) } : {}),
    ...(sniper
      ? {
          sniper_fix: {
            latitude: sniper.lat,
            longitude: sniper.lng,
            accuracy_meters: Math.min(PAYLOAD_METERS_MAX, sniper.accuracyM),
            ...(evaluation.distanceM !== null ? { distance_meters: Math.min(PAYLOAD_METERS_MAX, evaluation.distanceM) } : {}),
          },
        }
      : {}),
    ...(watermark
      ? {
          watermark_fix: {
            latitude: watermark.lat,
            longitude: watermark.lng,
            accuracy_meters: watermark.accuracyM,
            captured_at: iso(watermark.capturedAtMs),
          },
        }
      : {}),
    answers: [],
    ...(input.doctorVisitExecution ? { doctorVisitExecution: input.doctorVisitExecution } : {}),
    ...(input.chemistAuditExecution ? { chemistAuditExecution: input.chemistAuditExecution } : {}),
    ...(input.didNotMeetDetails ? { didNotMeetDetails: input.didNotMeetDetails } : {}),
    ...(gpsMocked ? { gpsMocked: true } : {}),
  };
  return { event_type: "VISIT_SUBMISSION", occurred_at: iso(now.timestampMs), payload };
}

export type HeartbeatReading = {
  routePlanId: string;
  platform: DevicePlatform;
  fix: { lat: number; lng: number; accuracyM: number; timestampMs: number };
  batteryPercent: number | null;
  online: boolean;
};

/** The route heartbeat (Master Guide §2): the cached / low-power point plus battery and network, stamped at the fix time. */
export function heartbeatToOutboxItem(reading: HeartbeatReading): NewOutboxItem {
  const battery = reading.batteryPercent;
  return {
    event_type: "LOCATION_HEARTBEAT",
    occurred_at: iso(reading.fix.timestampMs),
    payload: {
      route_plan_id: reading.routePlanId,
      ...gpsFix(reading.fix),
      ...(battery !== null && Number.isFinite(battery) ? { battery_percent: Math.min(100, Math.max(0, Math.round(battery))) } : {}),
      network_status: reading.online ? "ONLINE" : "OFFLINE",
      platform: reading.platform,
    },
  };
}
