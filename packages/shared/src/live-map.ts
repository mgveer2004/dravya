import { z } from "zod";
import {
  DeviationStatusSchema,
  DevicePlatformSchema,
  FieldAlertTypeSchema,
  PingKindSchema,
  RoleSchema,
  StopOriginSchema,
  TargetTypeSchema,
  VisitStatusSchema,
} from "./enums.ts";
import { CursorPaginationQuerySchema } from "./pagination.ts";
import { ROUTE_LIST_MAX_RANGE_DAYS } from "./routes.ts";
import { IsoInstantSchema, LatitudeSchema, LongitudeSchema } from "./visits.ts";

/**
 * Live map, MR trails and alerts (Step 3D, drizzle/0001 + 0011).
 *
 * - `location_pings`: UNIQUE(client_uuid) idempotency; exactly one `is_latest` row per MR, maintained by the
 *   `location_pings_maintain_latest` trigger (newest device `occurred_at` wins, so a late offline batch never
 *   moves the pin backwards); keyset trail index (mr_user_id, occurred_at ASC).
 * - Red Alerts (LEFT_WITHOUT_SUBMIT) and Yellow Alerts (30-minute gray zone) are readable up the manager subtree
 *   (ASM, RBM, Senior Manager, CEO). DLP_INCIDENT alerts are Senior Manager + CEO only; the API filters them out
 *   for every other role.
 *
 * Every object is strict: unknown keys (is_latest, recorded_at, sync_lag_seconds, mr_user_id, …) → 400.
 */

const dateSchema = z.iso.date();

/* -------------------------------------------------------------------------- */
/* Location ping / heartbeat (sync payload)                                   */
/* -------------------------------------------------------------------------- */

/**
 * LOCATION_PING and LOCATION_HEARTBEAT sync payload (the envelope's event_type picks `ping_kind`, its
 * `occurred_at` is the device GNSS fix time). The MR is always the caller.
 */
export const LocationPingPayloadSchema = z.strictObject({
  route_plan_id: z.uuid().optional(),
  latitude: LatitudeSchema,
  longitude: LongitudeSchema,
  accuracy_meters: z.number().min(0).max(100_000),
  battery_percent: z.number().int().min(0).max(100).optional(),
  network_status: z.string().trim().min(1).max(32).optional(),
  platform: DevicePlatformSchema,
});
export type LocationPingPayload = z.output<typeof LocationPingPayloadSchema>;

/* -------------------------------------------------------------------------- */
/* Live map (team)                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Status tag on every dot (Master Guide §14), chosen strictly in this order:
 * ROUTE_ENDED → AT_STOP → MOVING (fresh update, >= 20 m) → IDLE (fresh, < 20 m) → STALE.
 */
export const LIVE_MAP_STATUSES = ["ROUTE_ENDED", "AT_STOP", "MOVING", "IDLE", "STALE"] as const;
export const LiveMapStatusSchema = z.enum(LIVE_MAP_STATUSES);
export type LiveMapStatus = z.infer<typeof LiveMapStatusSchema>;

/** Movement between two consecutive fixes that makes a dot MOVING (tracking_distance_filter_m default). */
export const LIVE_MAP_MOVING_METERS = 20;

/**
 * GET /api/live-map/team?asmId=
 * One latest pin per MR in the caller's subtree (the team's live dots), optionally narrowed to one ASM's team.
 * Unpaginated: the map needs the whole team at once (bounded by the subtree size, one row per MR).
 */
export const LiveMapQuerySchema = z.strictObject({
  asmId: z.uuid().optional(),
});
export type LiveMapQuery = z.output<typeof LiveMapQuerySchema>;

export const LiveMapPinSchema = z.strictObject({
  mr_user_id: z.uuid(),
  mr_name: z.string(),
  asm_user_id: z.uuid().nullable(),
  route_plan_id: z.uuid().nullable(),
  ping_kind: PingKindSchema,
  latitude: LatitudeSchema,
  longitude: LongitudeSchema,
  accuracy_meters: z.number(),
  battery_percent: z.number().int().nullable(),
  network_status: z.string().nullable(),
  platform: DevicePlatformSchema,
  occurred_at: IsoInstantSchema,
  recorded_at: IsoInstantSchema,
  sync_lag_seconds: z.number().int().nullable(),
  /** Server-computed tag (never client-supplied). */
  status: LiveMapStatusSchema,
  /** Server receipt time of the MR's most recent ping / heartbeat ("last seen X min ago"). */
  last_seen_at: IsoInstantSchema,
});
export type LiveMapPin = z.output<typeof LiveMapPinSchema>;

export const LiveMapResponseSchema = z.strictObject({
  items: z.array(LiveMapPinSchema),
});
export type LiveMapResponse = z.output<typeof LiveMapResponseSchema>;

/* -------------------------------------------------------------------------- */
/* MR trail                                                                   */
/* -------------------------------------------------------------------------- */

/** `:mrId` of GET /api/live-map/mr/:mrId/trail. */
export const MrTrailParamsSchema = z.strictObject({ mrId: z.uuid() });
export type MrTrailParams = z.output<typeof MrTrailParamsSchema>;

/**
 * GET /api/live-map/mr/:mrId/trail?date=YYYY-MM-DD
 * `date` is an IST calendar date. One MR-day is returned in full (ordered by occurred_at ASC, id), unpaginated:
 * the map draws the whole trail, and a single day of 20 m-interval pings is a bounded set.
 */
export const MrTrailQuerySchema = z.strictObject({
  date: dateSchema,
});
export type MrTrailQuery = z.output<typeof MrTrailQuerySchema>;

export const TrailPointSchema = z.strictObject({
  id: z.uuid(),
  ping_kind: PingKindSchema,
  latitude: LatitudeSchema,
  longitude: LongitudeSchema,
  accuracy_meters: z.number(),
  battery_percent: z.number().int().nullable(),
  occurred_at: IsoInstantSchema,
  /** The single live position marker (at most one point per MR). */
  is_latest: z.boolean(),
});
export type TrailPoint = z.output<typeof TrailPointSchema>;

export const TrailStopTargetSchema = z.strictObject({
  id: z.uuid(),
  target_type: TargetTypeSchema,
  doctor_id: z.uuid().nullable(),
  chemist_id: z.uuid().nullable(),
  name: z.string().nullable(),
  latitude: LatitudeSchema.nullable(),
  longitude: LongitudeSchema.nullable(),
  status: VisitStatusSchema,
});
export type TrailStopTarget = z.output<typeof TrailStopTargetSchema>;

export const TrailStopSchema = z.strictObject({
  id: z.uuid(),
  sequence: z.number().int(),
  origin: StopOriginSchema,
  /** PLANNED | ARRIVED | COMPLETED | MR_DIVERTED | … */
  status: VisitStatusSchema,
  /** UNAPPROVED_DEVIATION | APPROVED | REJECTED for ad-hoc stops, null for planned stops. */
  deviation_status: DeviationStatusSchema.nullable(),
  arrived_at: IsoInstantSchema.nullable(),
  completed_at: IsoInstantSchema.nullable(),
  divert_reason: z.string().nullable(),
  targets: z.array(TrailStopTargetSchema),
});
export type TrailStop = z.output<typeof TrailStopSchema>;

export const MrTrailResponseSchema = z.strictObject({
  mr_user_id: z.uuid(),
  date: dateSchema,
  route: z
    .strictObject({
      id: z.uuid(),
      route_started_at: IsoInstantSchema.nullable(),
      route_ended_at: IsoInstantSchema.nullable(),
    })
    .nullable(),
  /** Every ping of the day, occurred_at ASC (is_latest true and false). */
  items: z.array(TrailPointSchema),
  /** Every route stop of the day with its current status, sequence ASC. */
  stops: z.array(TrailStopSchema),
});
export type MrTrailResponse = z.output<typeof MrTrailResponseSchema>;

/* -------------------------------------------------------------------------- */
/* Alerts                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * GET /api/alerts?type=&mrId=&asmId=&from=&to=&limit=&cursor=&search=
 * Keyset by (occurred_at DESC, id DESC). `from` / `to` are inclusive IST dates, capped like the route list.
 */
export const ListAlertsQuerySchema = z
  .strictObject({
    type: FieldAlertTypeSchema.optional(),
    mrId: z.uuid().optional(),
    asmId: z.uuid().optional(),
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    limit: CursorPaginationQuerySchema.shape.limit,
    cursor: CursorPaginationQuerySchema.shape.cursor,
    search: CursorPaginationQuerySchema.shape.search,
  })
  .refine((q) => q.from === undefined || q.to === undefined || q.from <= q.to, {
    path: ["to"],
    message: "`to` must not be before `from`",
  })
  .refine(
    (q) =>
      q.from === undefined ||
      q.to === undefined ||
      (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / 86_400_000 < ROUTE_LIST_MAX_RANGE_DAYS,
    { path: ["to"], message: `Range cannot exceed ${ROUTE_LIST_MAX_RANGE_DAYS} days` },
  );
export type ListAlertsQuery = z.output<typeof ListAlertsQuerySchema>;

/** Explicit projection of a field_alerts row (no client_uuid or raw `details` JSON). */
export const FieldAlertItemSchema = z.strictObject({
  id: z.uuid(),
  alert_type: FieldAlertTypeSchema,
  subject_user_id: z.uuid(),
  subject_name: z.string(),
  route_plan_stop_id: z.uuid().nullable(),
  route_stop_target_id: z.uuid().nullable(),
  target_type: TargetTypeSchema.nullable(),
  doctor_id: z.uuid().nullable(),
  chemist_id: z.uuid().nullable(),
  target_name: z.string().nullable(),
  distance_meters: z.number().nullable(),
  occurred_at: IsoInstantSchema,
  recorded_at: IsoInstantSchema,
});
export type FieldAlertItem = z.output<typeof FieldAlertItemSchema>;

export const AlertListResponseSchema = z.strictObject({
  items: z.array(FieldAlertItemSchema),
  nextCursor: z.string().nullable(),
});
export type AlertListResponse = z.output<typeof AlertListResponseSchema>;

/* -------------------------------------------------------------------------- */
/* Tracking settings (system_settings)                                        */
/* -------------------------------------------------------------------------- */

/**
 * GET /api/tracking-settings (every ACTIVE role). Runtime thresholds (geofence radii, dwell seconds, watermark
 * expiry distances, heartbeat and stale minutes, joint-visit limits) so Mobile and Web never hardcode them.
 * The table is a small fixed reference list, so it is intentionally unpaginated.
 */
export const TrackingSettingsQuerySchema = z.strictObject({});

export const TrackingSettingSchema = z.strictObject({
  key: z.string(),
  value: z.json(),
  description: z.string(),
  updated_at: IsoInstantSchema,
});
export type TrackingSetting = z.output<typeof TrackingSettingSchema>;

export const TrackingSettingsResponseSchema = z.strictObject({
  items: z.array(TrackingSettingSchema),
});
export type TrackingSettingsResponse = z.output<typeof TrackingSettingsResponseSchema>;

/* -------------------------------------------------------------------------- */
/* WebSocket protocol (Web Dashboard only; mobile never opens a socket)        */
/* -------------------------------------------------------------------------- */

export const WS_ENDPOINT_PATH = "/ws";

/** Application close codes live in 4000-4999; the rest are RFC 6455 registered codes. */
export const WS_CLOSE_CODES = {
  GOING_AWAY: 1001,
  UNSUPPORTED_DATA: 1003,
  POLICY_VIOLATION: 1008,
  TRY_AGAIN_LATER: 1013,
  /** Reason = machine code: USER_SUSPENDED | USER_EXITED | TOKEN_EXPIRED | ROLE_MISMATCH | UNAUTHORIZED. */
  UNAUTHORIZED: 4401,
  FORBIDDEN: 4403,
  TOO_MANY_CONNECTIONS: 4429,
} as const;

/** The first frame must be `auth`; sending it again later swaps in a fresh short-lived token. */
export const WsAuthMessageSchema = z.strictObject({
  type: z.literal("auth"),
  token: z.string().min(1).max(2048),
});
export const WsClientMessageSchema = z.discriminatedUnion("type", [WsAuthMessageSchema]);
export type WsClientMessage = z.output<typeof WsClientMessageSchema>;

/** Id-only pointer: the ASM / RBM / Senior Manager fetch the card itself through GET /api/joint-visits. */
export const BellCardCreatedSchema = z.strictObject({
  id: z.uuid(),
  route_plan_id: z.uuid(),
  route_plan_stop_id: z.uuid(),
  mr_user_id: z.uuid(),
  asm_user_id: z.uuid(),
  target_type: TargetTypeSchema,
  doctor_id: z.uuid().nullable(),
  chemist_id: z.uuid().nullable(),
});
export type BellCardCreated = z.output<typeof BellCardCreatedSchema>;

export const WsServerMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready"), user_id: z.uuid(), role: RoleSchema, expires_at: IsoInstantSchema }),
  z.strictObject({ type: z.literal("snapshot"), items: z.array(LiveMapPinSchema) }),
  z.strictObject({ type: z.literal("mr_position"), pin: LiveMapPinSchema }),
  z.strictObject({ type: z.literal("alert_red"), alert: FieldAlertItemSchema }),
  z.strictObject({ type: z.literal("alert_yellow"), alert: FieldAlertItemSchema }),
  z.strictObject({ type: z.literal("bell_card_created"), card: BellCardCreatedSchema }),
]);
export type WsServerMessage = z.output<typeof WsServerMessageSchema>;
