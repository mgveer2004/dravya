import { GPS_TELEMETRY_EVENTS, isStaleFailedRow, loadRouteScope, type OutboxStatus, type RouteScope } from "./outbox";
import type { SqlDatabase } from "./sql";

/**
 * Read-only view of local_outbox_queue for the Sync Issues sheet. Lists exactly the rows the sync pill counts (unsent,
 * plus rejected rows that still belong to today's route) and never returns a payload: only the doctor / chemist the
 * row is about, resolved from the phone's own route caches.
 */

export type OutboxSubject = { type: "DOCTOR" | "CHEMIST"; name: string | null };

export type OutboxInspectRow = {
  client_uuid: string;
  event_type: string;
  sync_status: Exclude<OutboxStatus, "SYNCED">;
  attempt_count: number;
  next_retry_at: string | null;
  created_at: string;
  occurred_at: string;
  last_error: string | null;
  subject: OutboxSubject | null;
};

export type OutboxInspection = {
  /** Unsent and rejected rows other than GPS telemetry, oldest first. */
  rows: OutboxInspectRow[];
  /** Background GPS telemetry is only ever counted. */
  gps: { waiting: number; failed: number };
};

type RawRow = Omit<OutboxInspectRow, "subject"> & { payload_json: string };

const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(", ");

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const asText = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
const asTargetType = (value: unknown): OutboxSubject["type"] | null => (value === "DOCTOR" || value === "CHEMIST" ? value : null);

function parseJson(json: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return null;
  }
}

/** route_stop_targets.id -> doctor / chemist, from the live tracker (offline ad-hoc stops too) and today's route cache. */
async function loadTargetIndex(db: SqlDatabase): Promise<Map<string, OutboxSubject>> {
  const index = new Map<string, OutboxSubject>();
  const cached = await db.getFirstAsync<{ payload_json: string }>("SELECT payload_json FROM cached_morning_prefetch ORDER BY fetched_at DESC LIMIT 1", []);
  const bundle = cached ? parseJson(cached.payload_json) : null;
  for (const plan of asArray(isRecord(bundle) ? bundle.route_plans : null)) {
    for (const stop of asArray(isRecord(plan) ? plan.stops : null)) {
      for (const target of asArray(isRecord(stop) ? stop.targets : null)) {
        if (!isRecord(target) || typeof target.id !== "string") continue;
        const type = asTargetType(target.target_type);
        if (type) index.set(target.id, { type, name: asText(target.name) });
      }
    }
  }
  const tracker = await db.getFirstAsync<{ state_json: string }>("SELECT state_json FROM tracker_state LIMIT 1", []);
  const state = tracker ? parseJson(tracker.state_json) : null;
  for (const stop of asArray(isRecord(state) ? state.stops : null)) {
    for (const entity of asArray(isRecord(stop) ? stop.entities : null)) {
      if (!isRecord(entity) || typeof entity.entityId !== "string") continue;
      const type = asTargetType(entity.targetType);
      if (type) index.set(entity.entityId, { type, name: asText(entity.name) ?? index.get(entity.entityId)?.name ?? null });
    }
  }
  return index;
}

function subjectOf(row: RawRow, targets: ReadonlyMap<string, OutboxSubject>): OutboxSubject | null {
  const payload = parseJson(row.payload_json);
  if (!isRecord(payload)) return null;
  if (row.event_type === "CREATE_DOCTOR" || row.event_type === "CREATE_CHEMIST") {
    const request = isRecord(payload.request) ? payload.request : null;
    const name = asText(row.event_type === "CREATE_DOCTOR" ? request?.full_name : request?.name);
    return { type: row.event_type === "CREATE_DOCTOR" ? "DOCTOR" : "CHEMIST", name };
  }
  if (row.event_type === "CONSENT_RECORD") {
    const type = asTargetType(payload.target_type);
    return type ? { type, name: null } : null;
  }
  const firstAdHoc = asArray(payload.targets)[0];
  const targetId = typeof payload.route_stop_target_id === "string" ? payload.route_stop_target_id : isRecord(firstAdHoc) ? firstAdHoc.route_stop_target_id : null;
  if (typeof targetId === "string" && targets.has(targetId)) return targets.get(targetId) ?? null;
  const adHocType = isRecord(firstAdHoc) ? asTargetType(firstAdHoc.target_type) : null;
  return adHocType ? { type: adHocType, name: null } : null;
}

export async function inspectOutbox(db: SqlDatabase): Promise<OutboxInspection> {
  const gpsTypes = [...GPS_TELEMETRY_EVENTS];
  const raw = await db.getAllAsync<RawRow>(
    `SELECT client_uuid, event_type, sync_status, attempt_count, next_retry_at, created_at, occurred_at, last_error, payload_json
     FROM local_outbox_queue
     WHERE sync_status IN ('PENDING', 'IN_FLIGHT', 'FAILED') AND event_type NOT IN (${placeholders(gpsTypes.length)})
     ORDER BY created_at ASC, rowid ASC`,
    gpsTypes,
  );
  const gpsWaiting = await db.getFirstAsync<{ n: number }>(
    `SELECT count(*) AS n FROM local_outbox_queue
     WHERE sync_status IN ('PENDING', 'IN_FLIGHT') AND event_type IN (${placeholders(gpsTypes.length)})`,
    gpsTypes,
  );
  const gpsFailedRows = await db.getAllAsync<{ event_type: string; payload_json: string }>(
    `SELECT event_type, payload_json FROM local_outbox_queue WHERE sync_status = 'FAILED' AND event_type IN (${placeholders(gpsTypes.length)})`,
    gpsTypes,
  );

  const anyFailed = gpsFailedRows.length > 0 || raw.some((row) => row.sync_status === "FAILED");
  const scope: RouteScope | null = anyFailed ? await loadRouteScope(db) : null;
  const visible = raw.filter((row) => row.sync_status !== "FAILED" || !isStaleFailedRow(row, scope));
  const targets = visible.length > 0 ? await loadTargetIndex(db) : new Map<string, OutboxSubject>();

  return {
    rows: visible.map((row) => ({
      client_uuid: row.client_uuid,
      event_type: row.event_type,
      sync_status: row.sync_status,
      attempt_count: row.attempt_count,
      next_retry_at: row.next_retry_at,
      created_at: row.created_at,
      occurred_at: row.occurred_at,
      last_error: row.last_error,
      subject: subjectOf(row, targets),
    })),
    gps: {
      waiting: Number(gpsWaiting?.n ?? 0),
      failed: gpsFailedRows.filter((row) => !isStaleFailedRow(row, scope)).length,
    },
  };
}
