import type { DevicePlatform, FieldAlertItem, FieldAlertType, PingKind, TargetType } from "@dravya/shared";
import type { DbClient } from "../db/types.ts";
import { logger } from "../logger.ts";
import { DEFAULT_THRESHOLDS } from "./live-store.ts";
import type { LiveThresholds, MrLiveSnapshot } from "./types.ts";

/**
 * Every read here runs inside a caller-owned `withSession` transaction, so RLS (`my_subtree_user_ids()`, the
 * alert / ping policies) is the real authority; the explicit predicates below are defence in depth.
 */

export const toMs = (value: Date | string): number => new Date(value).getTime();
export const toIso = (value: Date | string): string => new Date(value).toISOString();
export const toIsoOrNull = (value: Date | string | null): string | null => (value === null ? null : toIso(value));

/** IST calendar-day bounds of a `$n::date` parameter. */
export const istDayStart = (param: number) => `(($${param}::date)::timestamp AT TIME ZONE 'Asia/Kolkata')`;
export const istDayEnd = (param: number) => `((($${param}::date + 1))::timestamp AT TIME ZONE 'Asia/Kolkata')`;

const IST_TODAY = "(now() AT TIME ZONE 'Asia/Kolkata')::date";

/* -------------------------------------------------------------------------- */
/* Scope                                                                      */
/* -------------------------------------------------------------------------- */

export type ScopedMr = { id: string; full_name: string; manager_id: string | null };

/** ACTIVE MRs in the caller's subtree (optionally one ASM's team). Bounded by the subtree size. */
export async function visibleMrs(client: DbClient, asmId: string | null): Promise<ScopedMr[]> {
  const { rows } = await client.query<ScopedMr>(
    `SELECT u.id, u.full_name, u.manager_id
     FROM public.users AS u
     WHERE u.role = 'MR' AND u.status = 'ACTIVE'
       AND u.id IN (SELECT app.my_subtree_user_ids())
       AND ($1::uuid IS NULL OR u.manager_id = $1::uuid)
     ORDER BY u.full_name, u.id
     LIMIT 500`,
    [asmId],
  );
  return rows;
}

/* -------------------------------------------------------------------------- */
/* Thresholds (system_settings)                                               */
/* -------------------------------------------------------------------------- */

export async function loadThresholds(client: DbClient): Promise<LiveThresholds> {
  const { rows } = await client.query<{ key: string; value: unknown }>(
    `SELECT s.key, s.value
     FROM public.system_settings AS s
     WHERE s.key IN ('stale_android_min', 'stale_ios_min', 'tracking_distance_filter_m')`,
  );
  const numeric = new Map<string, number>();
  for (const row of rows) {
    const value = Number(row.value);
    if (Number.isFinite(value) && value > 0) numeric.set(row.key, value);
  }
  return {
    staleAndroidMin: numeric.get("stale_android_min") ?? DEFAULT_THRESHOLDS.staleAndroidMin,
    staleIosMin: numeric.get("stale_ios_min") ?? DEFAULT_THRESHOLDS.staleIosMin,
    movingMeters: numeric.get("tracking_distance_filter_m") ?? DEFAULT_THRESHOLDS.movingMeters,
  };
}

/* -------------------------------------------------------------------------- */
/* Live positions                                                             */
/* -------------------------------------------------------------------------- */

type LiveRow = {
  mr_user_id: string;
  mr_name: string;
  asm_user_id: string | null;
  route_plan_id: string | null;
  ping_kind: PingKind;
  latitude: number;
  longitude: number;
  accuracy_meters: number;
  battery_percent: number | null;
  network_status: string | null;
  platform: DevicePlatform;
  occurred_at: Date | string;
  recorded_at: Date | string;
  sync_lag_seconds: number | null;
  prev_latitude: number | null;
  prev_longitude: number | null;
  route_ended: boolean;
  at_stop: boolean;
};

/**
 * `location_pings WHERE is_latest = true` for today's started routes (active or ended), with the previous fix
 * (for MOVING vs IDLE) and today's End Route / ARRIVED-stop flags. `mrIds = null` reads every MR the session sees.
 */
export async function loadLiveSnapshots(client: DbClient, mrIds: readonly string[] | null): Promise<MrLiveSnapshot[]> {
  const { rows } = await client.query<LiveRow>(
    `SELECT lp.mr_user_id, u.full_name AS mr_name, u.manager_id AS asm_user_id,
            COALESCE(lp.route_plan_id, today.id) AS route_plan_id,
            lp.ping_kind::text AS ping_kind, lp.latitude, lp.longitude, lp.accuracy_meters, lp.battery_percent,
            lp.network_status, lp.platform::text AS platform, lp.occurred_at, lp.recorded_at, lp.sync_lag_seconds,
            prev.latitude AS prev_latitude, prev.longitude AS prev_longitude,
            (today.route_ended_at IS NOT NULL) AS route_ended,
            EXISTS (SELECT 1 FROM public.route_plan_stops AS s
                    WHERE s.route_plan_id = today.id AND s.status = 'ARRIVED') AS at_stop
     FROM public.location_pings AS lp
     JOIN public.users AS u ON u.id = lp.mr_user_id
     JOIN public.route_plans AS today
       ON today.mr_user_id = lp.mr_user_id
      AND today.plan_date = ${IST_TODAY}
      AND today.route_started_at IS NOT NULL
     LEFT JOIN LATERAL (
       SELECT p2.latitude, p2.longitude
       FROM public.location_pings AS p2
       WHERE p2.mr_user_id = lp.mr_user_id AND p2.occurred_at < lp.occurred_at
       ORDER BY p2.occurred_at DESC
       LIMIT 1
     ) AS prev ON true
     WHERE lp.is_latest
       AND lp.occurred_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')
       AND ($1::uuid[] IS NULL OR lp.mr_user_id = ANY($1::uuid[]))
     ORDER BY lp.mr_user_id
     LIMIT 1000`,
    [mrIds],
  );
  return rows.map((row) => ({
    mrUserId: row.mr_user_id,
    mrName: row.mr_name,
    asmUserId: row.asm_user_id,
    routePlanId: row.route_plan_id,
    pingKind: row.ping_kind,
    latitude: row.latitude,
    longitude: row.longitude,
    accuracyMeters: row.accuracy_meters,
    batteryPercent: row.battery_percent,
    networkStatus: row.network_status,
    platform: row.platform,
    occurredAtMs: toMs(row.occurred_at),
    recordedAtMs: toMs(row.recorded_at),
    syncLagSeconds: row.sync_lag_seconds,
    previous:
      row.prev_latitude !== null && row.prev_longitude !== null
        ? { latitude: row.prev_latitude, longitude: row.prev_longitude }
        : null,
    routeEnded: row.route_ended,
    atStop: row.at_stop,
  }));
}

/* -------------------------------------------------------------------------- */
/* Alerts                                                                     */
/* -------------------------------------------------------------------------- */

export type AlertRow = {
  id: string;
  alert_type: FieldAlertType;
  subject_user_id: string;
  subject_name: string | null;
  route_plan_stop_id: string | null;
  route_stop_target_id: string | null;
  target_type: TargetType | null;
  doctor_id: string | null;
  chemist_id: string | null;
  target_name: string | null;
  distance_meters: number | null;
  occurred_at: Date | string;
  recorded_at: Date | string;
};

/** Explicit projection: no client_uuid, no raw `details` JSON. */
export const ALERT_SELECT = `
  SELECT a.id, a.alert_type::text AS alert_type, a.subject_user_id, s.full_name AS subject_name,
         a.route_plan_stop_id, a.route_stop_target_id,
         COALESCE(t.target_type::text,
                  CASE WHEN a.doctor_id IS NOT NULL THEN 'DOCTOR' WHEN a.chemist_id IS NOT NULL THEN 'CHEMIST' END) AS target_type,
         a.doctor_id, a.chemist_id, COALESCE(d.full_name, c.name) AS target_name,
         a.distance_meters, a.occurred_at, a.recorded_at
  FROM public.field_alerts AS a
  JOIN public.users AS s ON s.id = a.subject_user_id
  LEFT JOIN public.route_stop_targets AS t ON t.id = a.route_stop_target_id
  LEFT JOIN public.doctors AS d ON d.id = a.doctor_id
  LEFT JOIN public.chemists AS c ON c.id = a.chemist_id`;

export const toAlertItem = (row: AlertRow): FieldAlertItem => ({
  id: row.id,
  alert_type: row.alert_type,
  subject_user_id: row.subject_user_id,
  subject_name: row.subject_name ?? "",
  route_plan_stop_id: row.route_plan_stop_id,
  route_stop_target_id: row.route_stop_target_id,
  target_type: row.target_type,
  doctor_id: row.doctor_id,
  chemist_id: row.chemist_id,
  target_name: row.target_name,
  distance_meters: row.distance_meters,
  occurred_at: toIso(row.occurred_at),
  recorded_at: toIso(row.recorded_at),
});

export async function loadAlertItems(client: DbClient, ids: readonly string[]): Promise<FieldAlertItem[]> {
  if (ids.length === 0) return [];
  const { rows } = await client.query<AlertRow>(
    `${ALERT_SELECT}
     WHERE a.id = ANY($1::uuid[])
     ORDER BY a.occurred_at ASC, a.id ASC`,
    [ids],
  );
  return rows.map(toAlertItem);
}

/* -------------------------------------------------------------------------- */
/* Trail                                                                      */
/* -------------------------------------------------------------------------- */

/** Safety valve only: a day of 20 m pings is far below this. */
export const TRAIL_MAX_POINTS = 20_000;

/**
 * Builds the publication a committed request hands to the live hub. Runs in the request's own transaction inside a
 * savepoint, so a failing read can never poison the writes that already happened.
 */
export async function readPublication(
  client: DbClient,
  input: { mrUserId: string | null; alertIds: readonly string[] },
): Promise<{ position: MrLiveSnapshot | undefined; alerts: FieldAlertItem[] }> {
  await client.query("SAVEPOINT live_publication_sp");
  try {
    const position = input.mrUserId ? (await loadLiveSnapshots(client, [input.mrUserId]))[0] : undefined;
    const alerts = await loadAlertItems(client, input.alertIds);
    await client.query("RELEASE SAVEPOINT live_publication_sp");
    return { position, alerts };
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT live_publication_sp");
    await client.query("RELEASE SAVEPOINT live_publication_sp");
    logger.warn({ err }, "live publication could not be read; clients will catch up from REST");
    return { position: undefined, alerts: [] };
  }
}
