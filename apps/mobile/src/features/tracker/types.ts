import {
  DevicePlatformSchema,
  LatitudeSchema,
  LongitudeSchema,
  TargetTypeSchema,
  VisitOutcomeStatusSchema,
  type DevicePlatform,
  type TargetType,
  type VisitOutcomeStatus,
  type VisitSubmissionStatus,
} from "@dravya/shared";
import { z } from "zod";

/**
 * Live Route Tracker state (Master Guide §5–§11). Everything the engine needs to survive an app kill or a reboot is in
 * TrackerState, which is persisted as JSON in the encrypted tracker_state table and re-validated on every load.
 */

export const PIN_KINDS = ["FRONT_DOOR", "MAIN_GATE", "CHEMIST"] as const;
export const PinKindSchema = z.enum(PIN_KINDS);
export type PinKind = z.infer<typeof PinKindSchema>;

export const STOP_STATUSES = ["PLANNED", "ARRIVED", "COMPLETED", "MR_DIVERTED", "EOD_AUTO_DIVERT"] as const;
export const StopStatusSchema = z.enum(STOP_STATUSES);
export type StopStatus = z.infer<typeof StopStatusSchema>;

const finiteNumber = z.number().refine(Number.isFinite, "must be finite");

const LatLngSchema = z.strictObject({ lat: LatitudeSchema, lng: LongitudeSchema });
export type LatLng = z.output<typeof LatLngSchema>;

/**
 * A moment on the tracker timeline. `elapsedMs` is monotonic time accumulated since Start Route (immune to phone clock
 * edits) and is the only thing timers compare; `wallMs` is the device / GNSS time used for payload timestamps.
 */
export const TrackerTimeSchema = z.strictObject({ elapsedMs: finiteNumber.min(0), wallMs: finiteNumber });
export type TrackerTime = z.output<typeof TrackerTimeSchema>;

export const TrackerClockSchema = z.strictObject({
  elapsedMs: finiteNumber.min(0),
  lastMonotonicMs: finiteNumber,
  lastTimestampMs: finiteNumber,
});
export type TrackerClock = z.output<typeof TrackerClockSchema>;

export const WatermarkSchema = z.strictObject({
  lat: LatitudeSchema,
  lng: LongitudeSchema,
  accuracyM: finiteNumber.min(0),
  capturedAtMs: finiteNumber,
});
export type Watermark = z.output<typeof WatermarkSchema>;

/** One physical pin. Doctors on one MAIN_GATE share a pin; a FRONT_DOOR doctor and a chemist each have their own. */
export const TrackerPinSchema = z.strictObject({
  pinId: z.string().min(1).max(128),
  kind: PinKindSchema,
  /** Null when the server sent no coordinates: the pin can never arrive or unlock, so the MR has to divert it. */
  location: LatLngSchema.nullable(),
});
export type TrackerPin = z.output<typeof TrackerPinSchema>;

export const TrackerEntitySchema = z.strictObject({
  /** route_stop_targets.id: the key of every sync payload. */
  entityId: z.uuid(),
  targetType: TargetTypeSchema,
  name: z.string().nullable(),
  pinId: z.string().min(1).max(128),
  outcome: VisitOutcomeStatusSchema.nullable(),
  resolvedAtMs: finiteNumber.nullable(),
  /** doctors.id / chemists.id: finds a doctor or chemist already on today's route. Null on rows saved before Pass 3.5A. */
  subjectId: z.uuid().nullable().default(null),
  facilityName: z.string().nullable().default(null),
  isLinkedChemist: z.boolean().default(false),
  /**
   * GO reopened this MR_DIVERTED entity. The server still holds that divert, so diverting it again or ending the
   * route restores MR_DIVERTED locally without queueing a second closing item.
   */
  reopenedFrom: z.literal("MR_DIVERTED").nullable().default(null),
});
export type TrackerEntity = z.output<typeof TrackerEntitySchema>;

export const TrackerStopSchema = z.strictObject({
  stopId: z.uuid(),
  sequence: z.number().int(),
  status: StopStatusSchema,
  arrivedAt: TrackerTimeSchema.nullable(),
  pins: z.array(TrackerPinSchema).min(1),
  entities: z.array(TrackerEntitySchema).min(1),
  /** Added by the MR during the route (route_plan_stops.origin = MR_AD_HOC). */
  isAdHoc: z.boolean().default(false),
});
export type TrackerStop = z.output<typeof TrackerStopSchema>;

/** Per-pin doorstep, watermark and alert clocks of the active stop. */
export const PinStateSchema = z.strictObject({
  /** Set by the first fix within the doorstep radius and never reset. */
  dwellStartedAt: TrackerTimeSchema.nullable(),
  dwellUnlocked: z.boolean(),
  watermark: WatermarkSchema.nullable(),
  /** The MR has been within the leave radius of this pin since the stop arrived (arms the red clock). */
  engaged: z.boolean(),
  yellowStartedAt: TrackerTimeSchema.nullable(),
  yellowAlerted: z.boolean(),
  redStartedAt: TrackerTimeSchema.nullable(),
  lastDistanceM: finiteNumber.min(0).nullable(),
  /**
   * True when any GPS fix for this pin reported `mocked === true` (watermark / dwell / submit-time). Mocked fixes
   * never unlock or watermark the pin; the flag only rides on VISIT_SUBMISSION.gpsMocked for silent server quarantine.
   */
  mockedSeen: z.boolean().default(false),
});
export type PinState = z.output<typeof PinStateSchema>;

export const LastFixSchema = z.strictObject({
  lat: LatitudeSchema,
  lng: LongitudeSchema,
  accuracyM: finiteNumber.min(0),
  timestampMs: finiteNumber,
});
export type LastFix = z.output<typeof LastFixSchema>;

export const TRACKER_STATE_VERSION = 1;

export const TrackerStateSchema = z.strictObject({
  version: z.literal(TRACKER_STATE_VERSION),
  routePlanId: z.uuid(),
  platform: DevicePlatformSchema,
  status: z.enum(["TRACKING", "ENDED"]),
  startedAtMs: finiteNumber,
  endedAtMs: finiteNumber.nullable(),
  clock: TrackerClockSchema,
  stops: z.array(TrackerStopSchema),
  activeStopId: z.uuid().nullable(),
  /** Keyed by pinId; only the active stop's pins are present. */
  pins: z.record(z.string(), PinStateSchema),
  lastFix: LastFixSchema.nullable(),
  /** The last fix queued as a LOCATION_PING breadcrumb (see ./breadcrumbs); null until the first one. */
  lastBreadcrumb: LastFixSchema.nullable().default(null),
  /** The MR's trimmed End Route note for the ASM; set only by End Route. */
  eodNote: z.string().nullable().default(null),
});
export type TrackerState = z.output<typeof TrackerStateSchema>;

/* -------------------------------------------------------------------------- */
/* Inputs                                                                     */
/* -------------------------------------------------------------------------- */

/** A monotonic + wall clock reading. `monotonicMs` restarts from a lower value after a reboot or app restart. */
export type ClockTick = { timestampMs: number; monotonicMs: number };

export type LocationPing = ClockTick & { lat: number; lng: number; accuracyM: number; mocked: boolean };

/** The submit-time high-accuracy fix; null when no fix arrived within the Sniper Ping timeout. */
export type SniperPing = LocationPing | null;

export type ResolveOutcome = VisitSubmissionStatus;

/** A doctor / chemist from the offline directory cache that the MR wants to add to the open route. */
export type AdHocSubject = {
  /** doctors.id / chemists.id. */
  entityId: string;
  entityType: TargetType;
  name: string | null;
  facilityName: string | null;
  lat: number | null;
  lng: number | null;
  /** FRONT_DOOR / MAIN_GATE for a doctor; CHEMIST for a chemist. */
  pinType: PinKind;
  /** doctors.status / chemists.status: only ACTIVE can be added. */
  status: string;
  areaId: string | null;
};

export type AdHocStopInput = {
  /** Device-generated route_plan_stops.id and route_stop_targets.id(s), so later visit items can reference them offline. */
  stopId: string;
  targetId: string;
  entity: AdHocSubject;
  /** The doctor's linked chemist, visited in the same stop. */
  linkedChemist?: { targetId: string; entity: AdHocSubject } | null;
  /** The MR's currently assigned Areas. */
  areaIds: readonly string[];
};

export type AdHocStopOptions = { activateNow?: boolean };

/* -------------------------------------------------------------------------- */
/* Events                                                                     */
/* -------------------------------------------------------------------------- */

type EventBase = { atMs: number };
type FixSnapshot = { lat: number; lng: number; accuracyM: number };

export type TrackerEvent =
  | (EventBase & { type: "LOCATION_PING"; routePlanId: string; platform: DevicePlatform; fix: FixSnapshot })
  | (EventBase & { type: "STOP_ARMED"; stopId: string })
  | (EventBase & { type: "ARRIVED"; stopId: string; pinId: string })
  | (EventBase & { type: "DWELL_STARTED"; stopId: string; pinId: string })
  | (EventBase & { type: "DWELL_UNLOCKED"; stopId: string; pinId: string; entityIds: string[] })
  | (EventBase & { type: "WATERMARK_EXPIRED"; stopId: string; pinId: string })
  | (EventBase & {
      type: "YELLOW_ALERT";
      stopId: string;
      pinId: string;
      entityId: string;
      grayZoneStartedAtMs: number;
      distanceM: number | null;
      fix: FixSnapshot | null;
    })
  | (EventBase & { type: "RED_ALERT"; stopId: string; pinId: string; entityIds: string[] })
  | (EventBase & {
      type: "LEFT_WITHOUT_SUBMIT";
      stopId: string;
      pinId: string;
      entityId: string;
      arrivedAtMs: number | null;
      distanceM: number | null;
      fix: FixSnapshot | null;
    })
  | (EventBase & { type: "ENTITY_RESOLVED"; stopId: string; entityId: string; outcome: VisitOutcomeStatus })
  | (EventBase & { type: "MR_DIVERTED"; stopId: string; entityId: string; reason: string })
  | (EventBase & { type: "EOD_AUTO_DIVERT"; stopId: string; entityId: string })
  | (EventBase & { type: "STOP_REOPENED"; stopId: string; entityIds: string[] })
  | (EventBase & {
      type: "AD_HOC_STOP_ADDED";
      routePlanId: string;
      stopId: string;
      targets: { targetId: string; targetType: TargetType; subjectId: string; isLinkedChemist: boolean }[];
    })
  | (EventBase & { type: "ROUTE_ENDED"; routePlanId: string; eodNote: string });

export type TrackerEventType = TrackerEvent["type"];

export type TrackerStep = { nextState: TrackerState; events: TrackerEvent[] };
