import {
  AssignRegionRbmRequestSchema,
  CityIdParamsSchema,
  ListCitiesQuerySchema,
  ListStatesQuerySchema,
  type Role,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { DbClient } from "../db/types.ts";
import type { Sessions } from "../db/session.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { likeContains, lockKey, personOf, toPage, translateDbError, type PersonDto } from "./territory-common.ts";

export type GeographyDeps = { sessions: Sessions };

const REGION_MANAGERS: readonly Role[] = ["CEO", "SENIOR_MANAGER"];

type RegionRow = {
  id: string;
  code: string;
  name: string;
  state_id: string;
  rbm_id: string | null;
  rbm_name: string | null;
  rbm_employee_code: string | null;
  assigned_at: Date | string | null;
};

type RegionDto = {
  id: string;
  code: string;
  name: string;
  state_id: string;
  rbm: PersonDto | null;
  rbm_assigned_at: Date | string | null;
};

const REGION_SELECT = `
  SELECT c.id, c.code, c.name, c.state_id, r.rbm_id, u.full_name AS rbm_name,
         u.employee_code AS rbm_employee_code, r.assigned_at
  FROM public.cities AS c
  LEFT JOIN public.region_rbm_assignments AS r ON r.city_id = c.id
  LEFT JOIN public.users AS u ON u.id = r.rbm_id`;

const toRegion = (row: RegionRow): RegionDto => ({
  id: row.id,
  code: row.code,
  name: row.name,
  state_id: row.state_id,
  rbm: personOf(row.rbm_id, row.rbm_name, row.rbm_employee_code),
  rbm_assigned_at: row.assigned_at,
});

async function loadRegion(client: DbClient, cityId: string): Promise<RegionDto | null> {
  const { rows } = await client.query<RegionRow>(`${REGION_SELECT} WHERE c.id = $1`, [cityId]);
  return rows[0] ? toRegion(rows[0]) : null;
}

export function geographyRoutes(deps: GeographyDeps): RouteSpec[] {
  const { sessions } = deps;

  const listStates: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    parseInput(ListStatesQuerySchema, req.query);
    // RLS keeps each caller to the states they own or work in. The seeded list is bounded (<= 36).
    const items = await sessions.withSession(userId, role, async (client) => {
      const { rows } = await client.query<{ id: string; code: string; name: string }>(
        "SELECT id, code, name FROM public.states ORDER BY name, id",
      );
      return rows;
    });
    res.status(200).json({ items });
  };

  const listCities: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(ListCitiesQuerySchema, req.query);

    const rows = await sessions.withSession(userId, role, async (client) => {
      const result = await client.query<RegionRow>(
        `${REGION_SELECT}
         WHERE ($1::uuid IS NULL OR c.state_id = $1::uuid)
           AND ($2::uuid IS NULL OR (c.name, c.id) > (SELECT x.name, x.id FROM public.cities AS x WHERE x.id = $2::uuid))
           AND ($3::text IS NULL OR c.name ILIKE $3 OR c.code ILIKE $3)
         ORDER BY c.name, c.id
         LIMIT $4`,
        [query.stateId ?? null, query.cursor ?? null, query.search ? likeContains(query.search) : null, query.limit + 1],
      );
      return result.rows;
    });

    const page = toPage(rows, query.limit);
    res.status(200).json({ items: page.items.map(toRegion), next_cursor: page.next_cursor });
  };

  /** The caller's own Region management powers: a Senior Manager only touches their direct RBMs. */
  const assertMayReplaceCurrentRbm = (actor: { userId: string; role: Role }, currentManagerId: string | null) => {
    if (actor.role === "SENIOR_MANAGER" && currentManagerId !== actor.userId) {
      throw new HttpError(403, "RBM_NOT_DIRECT_REPORT");
    }
  };

  const assignRbm: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { cityId } = parseInput(CityIdParamsSchema, req.params);
    const body = parseInput(AssignRegionRbmRequestSchema, req.body);

    try {
      const result = await sessions.withSession(actor.userId, actor.role, async (client) => {
        await lockKey(client, `region:${cityId}`);

        const region = await loadRegion(client, cityId);
        if (!region) throw new HttpError(404, "REGION_NOT_FOUND");

        // A Senior Manager's own RBMs only; "not found" and "not yours" are the same 403 (no oracle).
        const { rows: targets } = await client.query<{ role: Role; status: string; manager_id: string | null }>(
          "SELECT role, status, manager_id FROM public.users WHERE id = $1",
          [body.rbm_id],
        );
        const target = targets[0];
        if (actor.role === "SENIOR_MANAGER" && target?.manager_id !== actor.userId) {
          throw new HttpError(403, "RBM_NOT_DIRECT_REPORT");
        }
        if (!target || target.role !== "RBM" || target.status !== "ACTIVE") {
          throw new HttpError(400, "NOT_AN_ACTIVE_RBM");
        }

        const { rows: current } = await client.query<{ rbm_id: string; manager_id: string | null }>(
          `SELECT r.rbm_id, u.manager_id
           FROM public.region_rbm_assignments AS r
           LEFT JOIN public.users AS u ON u.id = r.rbm_id
           WHERE r.city_id = $1`,
          [cityId],
        );
        const existing = current[0];

        let changed = false;
        if (!existing) {
          await client.query(
            "INSERT INTO public.region_rbm_assignments (city_id, rbm_id, assigned_by) VALUES ($1, $2, $3)",
            [cityId, body.rbm_id, actor.userId],
          );
          changed = true;
        } else if (existing.rbm_id !== body.rbm_id) {
          // Replacing someone is explicit: PUT without `reassign: true` is refused, never a silent takeover.
          if (!body.reassign) {
            throw new HttpError(409, "REGION_ALREADY_ASSIGNED", { current_rbm_id: existing.rbm_id });
          }
          assertMayReplaceCurrentRbm(actor, existing.manager_id);
          await client.query(
            `UPDATE public.region_rbm_assignments
             SET rbm_id = $2, assigned_by = $3, assigned_at = now()
             WHERE city_id = $1`,
            [cityId, body.rbm_id, actor.userId],
          );
          changed = true;
        }

        // ASMs report to one RBM. Zones staffed by anyone outside the new RBM's team go back to
        // "no ASM" (0007 then ends the MR assignments below them); the new RBM re-staffs them.
        let zonesUnassigned = 0;
        if (changed) {
          const { rows } = await client.query<{ id: string }>(
            `UPDATE public.zones
             SET asm_id = NULL, updated_at = now()
             WHERE city_id = $1 AND asm_id IS NOT NULL
               AND asm_id NOT IN (SELECT u.id FROM public.users AS u WHERE u.manager_id = $2)
             RETURNING id`,
            [cityId, body.rbm_id],
          );
          zonesUnassigned = rows.length;
        }

        // The RBM must find "ZONE 1" on first login, so an empty Region gets one now.
        const { rows: counted } = await client.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM public.zones WHERE city_id = $1",
          [cityId],
        );
        const starterZoneCreated = counted[0]!.n === 0;
        if (starterZoneCreated) {
          await client.query("INSERT INTO public.zones (city_id, name) VALUES ($1, 'ZONE 1')", [cityId]);
        }

        const updated = await loadRegion(client, cityId);
        return { region: updated, changed, starter_zone_created: starterZoneCreated, zones_unassigned: zonesUnassigned };
      });
      res.status(200).json(result);
    } catch (err) {
      throw translateDbError(err, { region_rbm_assignments_city_id_unique: new HttpError(409, "REGION_ALREADY_ASSIGNED") });
    }
  };

  const unassignRbm: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { cityId } = parseInput(CityIdParamsSchema, req.params);

    try {
      const region = await sessions.withSession(actor.userId, actor.role, async (client) => {
        await lockKey(client, `region:${cityId}`);

        const { rows } = await client.query<{ manager_id: string | null }>(
          `SELECT u.manager_id
           FROM public.cities AS c
           JOIN public.region_rbm_assignments AS r ON r.city_id = c.id
           LEFT JOIN public.users AS u ON u.id = r.rbm_id
           WHERE c.id = $1`,
          [cityId],
        );
        if (!rows[0]) {
          if (!(await loadRegion(client, cityId))) throw new HttpError(404, "REGION_NOT_FOUND");
          throw new HttpError(404, "REGION_HAS_NO_RBM");
        }
        assertMayReplaceCurrentRbm(actor, rows[0].manager_id);

        await client.query("DELETE FROM public.region_rbm_assignments WHERE city_id = $1", [cityId]);
        return loadRegion(client, cityId);
      });
      res.status(200).json({ region });
    } catch (err) {
      throw translateDbError(err);
    }
  };

  return [
    { method: "get", path: "/api/geography/states", access: { kind: "protected", roles: ALL_ROLES }, handlers: [listStates] },
    { method: "get", path: "/api/geography/cities", access: { kind: "protected", roles: ALL_ROLES }, handlers: [listCities] },
    { method: "put", path: "/api/regions/:cityId/rbm", access: { kind: "protected", roles: REGION_MANAGERS }, handlers: [assignRbm] },
    { method: "delete", path: "/api/regions/:cityId/rbm", access: { kind: "protected", roles: REGION_MANAGERS }, handlers: [unassignRbm] },
  ];
}
