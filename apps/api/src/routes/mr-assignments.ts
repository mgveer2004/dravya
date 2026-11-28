import {
  AreaIdParamsSchema,
  AssignAreaMrRequestSchema,
  ListMrHistoryQuerySchema,
  MyTerritoriesQuerySchema,
  type Role,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import type { DbClient } from "../db/types.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { lockKey, personOf, toPage, translateDbError } from "./territory-common.ts";

export type MrAssignmentDeps = { sessions: Sessions };

const ASM_ONLY: readonly Role[] = ["ASM"];
const HISTORY_READERS: readonly Role[] = ["CEO", "SENIOR_MANAGER", "RBM", "ASM"];

type AssignmentRow = {
  id: string;
  area_id: string;
  mr_user_id: string;
  assigned_by: string;
  assigned_at: Date | string;
};

async function assertAreaVisible(client: DbClient, areaId: string): Promise<void> {
  const { rows } = await client.query("SELECT 1 FROM public.areas WHERE id = $1", [areaId]);
  if (rows.length === 0) throw new HttpError(404, "AREA_NOT_FOUND");
}

type NamedArea = { id: string; code: string; name: string };
type MicroAreaSummary = { id: string; name: string };

/** Micro-Areas grouped by Area for any set of Area ids (RLS-scoped to what the caller may see). */
async function microAreasByArea(client: DbClient, areaIds: readonly string[]): Promise<Map<string, MicroAreaSummary[]>> {
  const { rows } = await client.query<{ id: string; area_id: string; name: string }>(
    "SELECT id, area_id, name FROM public.micro_areas WHERE area_id = ANY($1::uuid[]) ORDER BY name, id",
    [areaIds],
  );
  const grouped = new Map<string, MicroAreaSummary[]>();
  for (const row of rows) grouped.set(row.area_id, [...(grouped.get(row.area_id) ?? []), { id: row.id, name: row.name }]);
  return grouped;
}

export function mrAssignmentRoutes(deps: MrAssignmentDeps): RouteSpec[] {
  const { sessions } = deps;

  const assignMr: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { areaId } = parseInput(AreaIdParamsSchema, req.params);
    const body = parseInput(AssignAreaMrRequestSchema, req.body);

    try {
      const result = await sessions.withSession(actor.userId, actor.role, async (client) => {
        await lockKey(client, `area-mr:${areaId}`);
        await assertAreaVisible(client, areaId);

        // The ASM's own MR only; unknown ids and other teams' MRs are the same 403 (no oracle).
        const { rows: targets } = await client.query<{ role: Role; status: string; manager_id: string | null }>(
          "SELECT role, status, manager_id FROM public.users WHERE id = $1",
          [body.mr_id],
        );
        const target = targets[0];
        if (!target || target.manager_id !== actor.userId) throw new HttpError(403, "MR_NOT_DIRECT_REPORT");
        if (target.role !== "MR") throw new HttpError(400, "NOT_AN_MR");
        if (target.status !== "ACTIVE") throw new HttpError(400, "MR_NOT_ACTIVE");

        const { rows: active } = await client.query<AssignmentRow>(
          `SELECT id, area_id, mr_user_id, assigned_by, assigned_at
           FROM public.area_assignments WHERE area_id = $1 AND unassigned_at IS NULL`,
          [areaId],
        );
        const current = active[0];
        if (current?.mr_user_id === body.mr_id) {
          return { status: 200, body: { assignment: current, previous_mr_id: null, swapped: false } };
        }

        // One click, one transaction: end the previous MR (history stays) and start the new one.
        if (current) {
          await client.query(
            "UPDATE public.area_assignments SET unassigned_at = now(), unassigned_by = $2 WHERE id = $1",
            [current.id, actor.userId],
          );
        }
        const { rows } = await client.query<AssignmentRow>(
          `INSERT INTO public.area_assignments (area_id, mr_user_id, assigned_by)
           VALUES ($1, $2, $3)
           RETURNING id, area_id, mr_user_id, assigned_by, assigned_at`,
          [areaId, body.mr_id, actor.userId],
        );
        return { status: 201, body: { assignment: rows[0], previous_mr_id: current?.mr_user_id ?? null, swapped: Boolean(current) } };
      });
      res.status(result.status).json(result.body);
    } catch (err) {
      throw translateDbError(err, { area_assignments_one_active_mr: new HttpError(409, "AREA_MR_CHANGED_CONCURRENTLY") });
    }
  };

  /** Bench: the MR loses the Area immediately, and the Area waits for the ASM to choose someone else. */
  const unassignMr: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { areaId } = parseInput(AreaIdParamsSchema, req.params);

    try {
      const result = await sessions.withSession(actor.userId, actor.role, async (client) => {
        await lockKey(client, `area-mr:${areaId}`);
        await assertAreaVisible(client, areaId);
        const { rows } = await client.query<{ mr_user_id: string }>(
          `UPDATE public.area_assignments SET unassigned_at = now(), unassigned_by = $2
           WHERE area_id = $1 AND unassigned_at IS NULL
           RETURNING mr_user_id`,
          [areaId, actor.userId],
        );
        return { ended: rows.length > 0, previous_mr_id: rows[0]?.mr_user_id ?? null };
      });
      res.status(200).json(result);
    } catch (err) {
      throw translateDbError(err);
    }
  };

  const mrHistory: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const { areaId } = parseInput(AreaIdParamsSchema, req.params);
    const query = parseInput(ListMrHistoryQuerySchema, req.query);

    const rows = await sessions.withSession(userId, role, async (client) => {
      await assertAreaVisible(client, areaId);
      const result = await client.query<
        AssignmentRow & {
          unassigned_at: Date | string | null;
          unassigned_by: string | null;
          mr_name: string | null;
          mr_employee_code: string | null;
        }
      >(
        `SELECT aa.id, aa.area_id, aa.mr_user_id, aa.assigned_by, aa.assigned_at, aa.unassigned_at, aa.unassigned_by,
                u.full_name AS mr_name, u.employee_code AS mr_employee_code
         FROM public.area_assignments AS aa
         LEFT JOIN public.users AS u ON u.id = aa.mr_user_id
         WHERE aa.area_id = $1
           AND ($2::uuid IS NULL OR (aa.assigned_at, aa.id) < (SELECT x.assigned_at, x.id FROM public.area_assignments AS x WHERE x.id = $2::uuid))
         ORDER BY aa.assigned_at DESC, aa.id DESC
         LIMIT $3`,
        [areaId, query.cursor ?? null, query.limit + 1],
      );
      return result.rows;
    });

    const page = toPage(rows, query.limit);
    res.status(200).json({
      items: page.items.map((row) => ({
        id: row.id,
        area_id: row.area_id,
        mr: personOf(row.mr_user_id, row.mr_name, row.mr_employee_code) ?? { id: row.mr_user_id, full_name: null, employee_code: null },
        assigned_by: row.assigned_by,
        assigned_at: row.assigned_at,
        unassigned_at: row.unassigned_at,
        unassigned_by: row.unassigned_by,
        is_active: row.unassigned_at === null,
      })),
      next_cursor: page.next_cursor,
    });
  };

  /** One endpoint, shaped by who is asking. Everything is RLS-scoped; nothing here widens access. */
  const myTerritories: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    parseInput(MyTerritoriesQuerySchema, req.query);

    const body = await sessions.withSession(userId, role, async (client) => {
      if (role === "MR") {
        const { rows } = await client.query<NamedArea & { city_id: string; city_code: string | null; city_name: string | null; assigned_at: Date | string }>(
          `SELECT a.id, a.code, a.name, a.city_id, c.code AS city_code, c.name AS city_name, aa.assigned_at
           FROM public.area_assignments AS aa
           JOIN public.areas AS a ON a.id = aa.area_id
           LEFT JOIN public.cities AS c ON c.id = a.city_id
           WHERE aa.mr_user_id = $1 AND aa.unassigned_at IS NULL
           ORDER BY a.code`,
          [userId],
        );
        const micro = await microAreasByArea(client, rows.map((row) => row.id));
        return {
          role,
          areas: rows.map((row) => ({
            id: row.id,
            code: row.code,
            name: row.name,
            region: { id: row.city_id, code: row.city_code, name: row.city_name },
            assigned_at: row.assigned_at,
            micro_areas: micro.get(row.id) ?? [],
          })),
        };
      }

      if (role === "ASM") {
        const { rows: zones } = await client.query<{ id: string; name: string; city_id: string; city_code: string | null; city_name: string | null }>(
          `SELECT z.id, z.name, z.city_id, c.code AS city_code, c.name AS city_name
           FROM public.zones AS z
           LEFT JOIN public.cities AS c ON c.id = z.city_id
           WHERE z.asm_id = $1
           ORDER BY c.name, z.name`,
          [userId],
        );
        const zoneIds = zones.map((zone) => zone.id);
        const { rows: areas } = await client.query<NamedArea & { zone_id: string }>(
          "SELECT id, code, name, zone_id FROM public.areas WHERE zone_id = ANY($1::uuid[]) ORDER BY code",
          [zoneIds],
        );
        const areaIds = areas.map((area) => area.id);
        const micro = await microAreasByArea(client, areaIds);
        const { rows: mrs } = await client.query<{ area_id: string; mr_user_id: string; full_name: string | null; employee_code: string | null; assigned_at: Date | string }>(
          `SELECT aa.area_id, aa.mr_user_id, u.full_name, u.employee_code, aa.assigned_at
           FROM public.area_assignments AS aa
           LEFT JOIN public.users AS u ON u.id = aa.mr_user_id
           WHERE aa.area_id = ANY($1::uuid[]) AND aa.unassigned_at IS NULL`,
          [areaIds],
        );
        return {
          role,
          zones: zones.map((zone) => ({
            id: zone.id,
            name: zone.name,
            region: { id: zone.city_id, code: zone.city_code, name: zone.city_name },
            areas: areas
              .filter((area) => area.zone_id === zone.id)
              .map((area) => {
                const mr = mrs.find((row) => row.area_id === area.id);
                return {
                  id: area.id,
                  code: area.code,
                  name: area.name,
                  micro_areas: micro.get(area.id) ?? [],
                  mr: mr ? { ...personOf(mr.mr_user_id, mr.full_name, mr.employee_code), assigned_at: mr.assigned_at } : null,
                  needs_mr: !mr,
                };
              }),
          })),
        };
      }

      if (role === "RBM") {
        const { rows: regions } = await client.query<{ id: string; code: string; name: string; state_id: string }>(
          `SELECT c.id, c.code, c.name, c.state_id
           FROM public.region_rbm_assignments AS r
           JOIN public.cities AS c ON c.id = r.city_id
           WHERE r.rbm_id = $1
           ORDER BY c.name`,
          [userId],
        );
        const cityIds = regions.map((region) => region.id);
        const { rows: zones } = await client.query<{ id: string; name: string; city_id: string; asm_id: string | null; asm_name: string | null; asm_employee_code: string | null }>(
          `SELECT z.id, z.name, z.city_id, z.asm_id, u.full_name AS asm_name, u.employee_code AS asm_employee_code
           FROM public.zones AS z
           LEFT JOIN public.users AS u ON u.id = z.asm_id
           WHERE z.city_id = ANY($1::uuid[])
           ORDER BY z.created_at, z.id`,
          [cityIds],
        );
        const { rows: areas } = await client.query<NamedArea & { city_id: string; zone_id: string | null }>(
          "SELECT id, code, name, city_id, zone_id FROM public.areas WHERE city_id = ANY($1::uuid[]) ORDER BY code",
          [cityIds],
        );
        const brief = ({ id, code, name }: NamedArea) => ({ id, code, name });
        return {
          role,
          regions: regions.map((region) => ({
            ...region,
            zones: zones
              .filter((zone) => zone.city_id === region.id)
              .map((zone) => ({
                id: zone.id,
                name: zone.name,
                asm: personOf(zone.asm_id, zone.asm_name, zone.asm_employee_code),
                areas: areas.filter((area) => area.zone_id === zone.id).map(brief),
              })),
            ungrouped_areas: areas.filter((area) => area.city_id === region.id && area.zone_id === null).map(brief),
          })),
        };
      }

      // CEO / Senior Manager: the Region list they own. Use GET /api/geography/cities and /api/zones to drill in.
      const { rows } = await client.query<{ id: string; code: string; name: string; state_id: string }>(
        "SELECT id, code, name, state_id FROM public.cities ORDER BY name, id LIMIT 100",
      );
      return { role, regions: rows };
    });

    res.status(200).json(body);
  };

  return [
    { method: "post", path: "/api/areas/:areaId/mr", access: { kind: "protected", roles: ASM_ONLY }, handlers: [assignMr] },
    { method: "delete", path: "/api/areas/:areaId/mr", access: { kind: "protected", roles: ASM_ONLY }, handlers: [unassignMr] },
    { method: "get", path: "/api/areas/:areaId/mr-history", access: { kind: "protected", roles: HISTORY_READERS }, handlers: [mrHistory] },
    { method: "get", path: "/api/my-territories", access: { kind: "protected", roles: ALL_ROLES }, handlers: [myTerritories] },
  ];
}
