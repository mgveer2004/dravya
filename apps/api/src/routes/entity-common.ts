import type { EntityApprovalAction, EntityType } from "@dravya/shared";
import type { DbClient } from "../db/types.ts";

/** Everything an entity DTO needs to place a doctor / chemist under Region → Zone → Area → Micro-Area. */
export const TERRITORY_SELECT = `
  c.id AS region_id, c.code AS region_code, c.name AS region_name,
  z.id AS zone_id, z.name AS zone_name,
  a.id AS area_id, a.code AS area_code, a.name AS area_name,
  m.name AS micro_area_name`;

/** LEFT JOINs on purpose: an entity stays listable even if RLS hides part of its breadcrumb. */
export const territoryJoins = (microAreaRef: string) => `
  LEFT JOIN public.micro_areas AS m ON m.id = ${microAreaRef}
  LEFT JOIN public.areas AS a ON a.id = m.area_id
  LEFT JOIN public.cities AS c ON c.id = a.city_id
  LEFT JOIN public.zones AS z ON z.id = a.zone_id`;

export type TerritoryRow = {
  micro_area_id: string;
  region_id: string | null;
  region_code: string | null;
  region_name: string | null;
  zone_id: string | null;
  zone_name: string | null;
  area_id: string | null;
  area_code: string | null;
  area_name: string | null;
  micro_area_name: string | null;
};

export type TerritoryDto = {
  region: { id: string; code: string | null; name: string | null } | null;
  zone: { id: string; name: string | null } | null;
  area: { id: string; code: string | null; name: string | null } | null;
  micro_area: { id: string; name: string | null };
};

export const territoryOf = (row: TerritoryRow): TerritoryDto => ({
  region: row.region_id ? { id: row.region_id, code: row.region_code, name: row.region_name } : null,
  zone: row.zone_id ? { id: row.zone_id, name: row.zone_name } : null,
  area: row.area_id ? { id: row.area_id, code: row.area_code, name: row.area_name } : null,
  micro_area: { id: row.micro_area_id, name: row.micro_area_name },
});

export type SubmitterRow = {
  submitted_by_id: string | null;
  submitted_by_name: string | null;
  submitted_by_code: string | null;
};

export const SUBMITTER_SELECT = `cb.id AS submitted_by_id, cb.full_name AS submitted_by_name, cb.employee_code AS submitted_by_code`;

export const submitterOf = (row: SubmitterRow, role: string) =>
  row.submitted_by_id
    ? { id: row.submitted_by_id, full_name: row.submitted_by_name, employee_code: row.submitted_by_code, role }
    : null;

/**
 * Column names for UPDATE come only from the caller's constant allow-list (never from the request),
 * and values are always bound parameters.
 */
export function buildUpdate(
  body: Record<string, unknown>,
  allowed: readonly string[],
  firstParam: number,
): { sets: string[]; params: unknown[]; changed: string[] } {
  const sets: string[] = [];
  const params: unknown[] = [];
  const changed: string[] = [];
  for (const column of allowed) {
    const value = body[column];
    if (value === undefined) continue;
    params.push(value);
    sets.push(`${column} = $${firstParam + params.length - 1}`);
    changed.push(column);
  }
  return { sets, params, changed };
}

export const pick = (row: Record<string, unknown>, keys: readonly string[]) =>
  Object.fromEntries(keys.map((key) => [key, row[key] ?? null]));

/** Append-only audit of every create / edit / decision on an entity. */
export async function writeApprovalLog(
  client: DbClient,
  entry: {
    type: EntityType;
    entityId: string;
    action: EntityApprovalAction;
    actorId: string;
    previous?: unknown;
    next?: unknown;
    reason?: string | null;
  },
): Promise<void> {
  const isDoctor = entry.type === "doctor";
  await client.query(
    `INSERT INTO public.entity_approval_logs
       (target_type, doctor_id, chemist_id, action, actor_user_id, previous_values, new_values, reason)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)`,
    [
      isDoctor ? "DOCTOR" : "CHEMIST",
      isDoctor ? entry.entityId : null,
      isDoctor ? null : entry.entityId,
      entry.action,
      entry.actorId,
      entry.previous === undefined ? null : JSON.stringify(entry.previous),
      entry.next === undefined ? null : JSON.stringify(entry.next),
      entry.reason ?? null,
    ],
  );
}

/** A Micro-Area the caller may submit into (MR: assigned Areas; ASM: Zones they run). */
export async function microAreaInScope(client: DbClient, microAreaId: string): Promise<boolean> {
  const { rows } = await client.query(
    "SELECT 1 FROM public.micro_areas WHERE id = $1 AND id IN (SELECT app.my_micro_area_ids())",
    [microAreaId],
  );
  return rows.length > 0;
}
