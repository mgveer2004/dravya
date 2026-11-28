import {
  AddAreasToZoneRequestSchema,
  AssignZoneAsmRequestSchema,
  CityIdParamsSchema,
  CreateZoneRequestSchema,
  IdParamsSchema,
  ListZonesQuerySchema,
  MoveAreaZoneRequestSchema,
  UpdateZoneRequestSchema,
  ZoneIdParamsSchema,
  type Role,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import type { DbClient } from "../db/types.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import type { RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import {
  AREA_COLUMNS,
  likeContains,
  lockKey,
  personOf,
  toPage,
  translateDbError,
  type AreaDto,
  type PersonDto,
} from "./territory-common.ts";

export type ZoneDeps = { sessions: Sessions };

const ZONE_READERS: readonly Role[] = ["CEO", "SENIOR_MANAGER", "RBM", "ASM"];
const RBM_ONLY: readonly Role[] = ["RBM"];

type ZoneRow = {
  id: string;
  name: string;
  city_id: string;
  city_code: string | null;
  city_name: string | null;
  asm_id: string | null;
  asm_name: string | null;
  asm_employee_code: string | null;
  area_count: number;
  created_at: Date | string;
};

type ZoneDto = {
  id: string;
  name: string;
  region: { id: string; code: string | null; name: string | null };
  asm: PersonDto | null;
  area_count: number;
  created_at: Date | string;
};

const ZONE_SELECT = `
  SELECT z.id, z.name, z.city_id, c.code AS city_code, c.name AS city_name, z.asm_id,
         u.full_name AS asm_name, u.employee_code AS asm_employee_code, z.created_at,
         (SELECT count(*)::int FROM public.areas AS a WHERE a.zone_id = z.id) AS area_count
  FROM public.zones AS z
  LEFT JOIN public.cities AS c ON c.id = z.city_id
  LEFT JOIN public.users AS u ON u.id = z.asm_id`;

const toZone = (row: ZoneRow): ZoneDto => ({
  id: row.id,
  name: row.name,
  region: { id: row.city_id, code: row.city_code, name: row.city_name },
  asm: personOf(row.asm_id, row.asm_name, row.asm_employee_code),
  area_count: row.area_count,
  created_at: row.created_at,
});

async function loadZone(client: DbClient, id: string): Promise<ZoneDto | null> {
  const { rows } = await client.query<ZoneRow>(`${ZONE_SELECT} WHERE z.id = $1`, [id]);
  return rows[0] ? toZone(rows[0]) : null;
}

async function loadAreas(client: DbClient, ids: readonly string[]): Promise<AreaDto[]> {
  const { rows } = await client.query<AreaDto>(
    `SELECT ${AREA_COLUMNS} FROM public.areas AS a WHERE a.id = ANY($1::uuid[]) ORDER BY a.code`,
    [ids],
  );
  return rows;
}

const activeMrCount = async (client: DbClient, where: "area" | "zone", id: string): Promise<number> => {
  const { rows } = await client.query<{ n: number }>(
    where === "area"
      ? "SELECT count(*)::int AS n FROM public.area_assignments WHERE area_id = $1 AND unassigned_at IS NULL"
      : `SELECT count(*)::int AS n FROM public.area_assignments AS aa
         WHERE aa.unassigned_at IS NULL AND aa.area_id IN (SELECT a.id FROM public.areas AS a WHERE a.zone_id = $1)`,
    [id],
  );
  return rows[0]!.n;
};

export function zoneRoutes(deps: ZoneDeps): RouteSpec[] {
  const { sessions } = deps;

  const listZones: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(ListZonesQuerySchema, req.query);

    const body = await sessions.withSession(userId, role, async (client) => {
      const { rows } = await client.query<ZoneRow>(
        `${ZONE_SELECT}
         WHERE ($1::uuid IS NULL OR z.city_id = $1::uuid)
           AND ($2::uuid IS NULL OR (z.created_at, z.id) > (SELECT x.created_at, x.id FROM public.zones AS x WHERE x.id = $2::uuid))
           AND ($3::text IS NULL OR z.name ILIKE $3)
         ORDER BY z.created_at, z.id
         LIMIT $4`,
        [query.cityId ?? null, query.cursor ?? null, query.search ? likeContains(query.search) : null, query.limit + 1],
      );
      const page = toPage(rows, query.limit);

      const { rows: areas } = await client.query<AreaDto>(
        `SELECT ${AREA_COLUMNS} FROM public.areas AS a WHERE a.zone_id = ANY($1::uuid[]) ORDER BY a.code`,
        [page.items.map((zone) => zone.id)],
      );
      return {
        items: page.items.map((zone) => ({
          ...toZone(zone),
          areas: areas.filter((area) => area.zone_id === zone.id).map(({ id, code, name }) => ({ id, code, name })),
        })),
        next_cursor: page.next_cursor,
      };
    });
    res.status(200).json(body);
  };

  const createZone: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { cityId } = parseInput(CityIdParamsSchema, req.params);
    const body = parseInput(CreateZoneRequestSchema, req.body);

    try {
      const zone = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const { rows: region } = await client.query("SELECT 1 FROM public.cities WHERE id = $1", [cityId]);
        if (region.length === 0) throw new HttpError(404, "REGION_NOT_FOUND");

        let name = body.name;
        if (!name) {
          await lockKey(client, `zone-name:${cityId}`);
          const { rows } = await client.query<{ name: string }>("SELECT name FROM public.zones WHERE city_id = $1", [cityId]);
          const highest = Math.max(0, ...rows.map((row) => Number(/^ZONE (\d+)$/i.exec(row.name)?.[1] ?? 0)));
          name = `ZONE ${highest + 1}`;
        }

        // A new Zone is always empty and without an ASM; the RBM staffs it afterwards.
        const { rows } = await client.query<{ id: string }>(
          "INSERT INTO public.zones (city_id, name) VALUES ($1, $2) RETURNING id",
          [cityId, name],
        );
        return loadZone(client, rows[0]!.id);
      });
      res.status(201).json({ zone });
    } catch (err) {
      throw translateDbError(err, { zones_city_name_key: new HttpError(409, "ZONE_NAME_TAKEN") });
    }
  };

  const renameZone: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    const body = parseInput(UpdateZoneRequestSchema, req.body);

    try {
      const zone = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const { rows } = await client.query<{ id: string }>(
          "UPDATE public.zones SET name = $2, updated_at = now() WHERE id = $1 RETURNING id",
          [id, body.name],
        );
        return rows[0] ? loadZone(client, id) : null;
      });
      if (!zone) throw new HttpError(404, "ZONE_NOT_FOUND");
      res.status(200).json({ zone });
    } catch (err) {
      throw translateDbError(err, { zones_city_name_key: new HttpError(409, "ZONE_NAME_TAKEN") });
    }
  };

  const deleteZone: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);

    try {
      const result = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const zone = await loadZone(client, id);
        if (!zone) throw new HttpError(404, "ZONE_NOT_FOUND");
        const ended = await activeMrCount(client, "zone", id);
        // areas_zone_city_fk (ON DELETE SET NULL (zone_id)) returns the Areas to the tray; 0007 ends their MRs.
        await client.query("DELETE FROM public.zones WHERE id = $1", [id]);
        return { deleted: true, areas_returned_to_tray: zone.area_count, mr_assignments_ended: ended };
      });
      res.status(200).json(result);
    } catch (err) {
      throw translateDbError(err);
    }
  };

  const addAreas: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { zoneId } = parseInput(ZoneIdParamsSchema, req.params);
    const body = parseInput(AddAreasToZoneRequestSchema, req.body);

    try {
      const result = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const { rows: zones } = await client.query<{ city_id: string }>("SELECT city_id FROM public.zones WHERE id = $1", [zoneId]);
        const zone = zones[0];
        if (!zone) throw new HttpError(404, "ZONE_NOT_FOUND");

        const found = await loadAreas(client, body.area_ids);
        const missing = body.area_ids.filter((id) => !found.some((area) => area.id === id));
        if (missing.length > 0) throw new HttpError(404, "AREA_NOT_FOUND", { area_ids: missing });

        const foreign = found.filter((area) => area.city_id !== zone.city_id);
        if (foreign.length > 0) {
          throw new HttpError(400, "AREA_IN_DIFFERENT_REGION", { area_ids: foreign.map((area) => area.id) });
        }

        const taken = found.filter((area) => area.zone_id !== null && area.zone_id !== zoneId);
        if (taken.length > 0) {
          throw new HttpError(409, "AREA_ALREADY_IN_ZONE", {
            areas: taken.map((area) => ({ id: area.id, code: area.code, zone_id: area.zone_id })),
          });
        }

        // Areas already in this Zone are left alone, so retrying the same request is harmless.
        const { rows: moved } = await client.query<{ id: string }>(
          `UPDATE public.areas SET zone_id = $1, updated_at = now()
           WHERE id = ANY($2::uuid[]) AND zone_id IS NULL
           RETURNING id`,
          [zoneId, body.area_ids],
        );
        const expected = found.filter((area) => area.zone_id === null).length;
        if (moved.length !== expected) throw new HttpError(409, "AREA_ALREADY_IN_ZONE");

        return { zone: await loadZone(client, zoneId), areas: await loadAreas(client, body.area_ids), added: moved.length };
      });
      res.status(200).json(result);
    } catch (err) {
      throw translateDbError(err);
    }
  };

  const moveArea: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    const body = parseInput(MoveAreaZoneRequestSchema, req.body);

    try {
      const result = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const [area] = await loadAreas(client, [id]);
        if (!area) throw new HttpError(404, "AREA_NOT_FOUND");

        if (body.zone_id !== null) {
          const { rows } = await client.query<{ city_id: string }>("SELECT city_id FROM public.zones WHERE id = $1", [body.zone_id]);
          if (!rows[0]) throw new HttpError(404, "ZONE_NOT_FOUND");
          if (rows[0].city_id !== area.city_id) throw new HttpError(400, "ZONE_IN_DIFFERENT_REGION");
        }

        const before = await activeMrCount(client, "area", id);
        await client.query("UPDATE public.areas SET zone_id = $2, updated_at = now() WHERE id = $1", [id, body.zone_id]);
        // The 0007 trigger decides: same ASM keeps the MR, a different ASM (or the tray) ends it.
        const after = await activeMrCount(client, "area", id);

        const [moved] = await loadAreas(client, [id]);
        return { area: moved, mr_assignment_ended: before > 0 && after === 0 };
      });
      res.status(200).json(result);
    } catch (err) {
      throw translateDbError(err);
    }
  };

  const assignAsm: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    const body = parseInput(AssignZoneAsmRequestSchema, req.body);

    try {
      const result = await sessions.withSession(actor.userId, actor.role, async (client) => {
        if (!(await loadZone(client, id))) throw new HttpError(404, "ZONE_NOT_FOUND");

        if (body.asm_id !== null) {
          // A direct report of this RBM, or nothing: another RBM's ASM is not visible and gets the same 403.
          const { rows } = await client.query<{ role: Role; status: string; manager_id: string | null }>(
            "SELECT role, status, manager_id FROM public.users WHERE id = $1",
            [body.asm_id],
          );
          const target = rows[0];
          if (!target || target.manager_id !== actor.userId) throw new HttpError(403, "ASM_NOT_DIRECT_REPORT");
          if (target.role !== "ASM") throw new HttpError(400, "NOT_AN_ASM");
          if (target.status !== "ACTIVE") throw new HttpError(400, "ASM_NOT_ACTIVE");
        }

        const before = await activeMrCount(client, "zone", id);
        await client.query("UPDATE public.zones SET asm_id = $2, updated_at = now() WHERE id = $1", [id, body.asm_id]);
        const after = await activeMrCount(client, "zone", id);
        return { zone: await loadZone(client, id), mr_assignments_ended: before - after };
      });
      res.status(200).json(result);
    } catch (err) {
      throw translateDbError(err);
    }
  };

  const protectedFor = (roles: readonly Role[]) => ({ kind: "protected", roles }) as const;

  return [
    { method: "get", path: "/api/zones", access: protectedFor(ZONE_READERS), handlers: [listZones] },
    { method: "post", path: "/api/regions/:cityId/zones", access: protectedFor(RBM_ONLY), handlers: [createZone] },
    { method: "patch", path: "/api/zones/:id", access: protectedFor(RBM_ONLY), handlers: [renameZone] },
    { method: "delete", path: "/api/zones/:id", access: protectedFor(RBM_ONLY), handlers: [deleteZone] },
    { method: "post", path: "/api/zones/:zoneId/areas", access: protectedFor(RBM_ONLY), handlers: [addAreas] },
    { method: "patch", path: "/api/areas/:id/zone", access: protectedFor(RBM_ONLY), handlers: [moveArea] },
    { method: "patch", path: "/api/zones/:id/asm", access: protectedFor(RBM_ONLY), handlers: [assignAsm] },
  ];
}
