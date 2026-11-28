import {
  CityIdParamsSchema,
  CreateAreaRequestSchema,
  IdParamsSchema,
  ListRegionAreasQuerySchema,
  UpdateAreaRequestSchema,
  type Role,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import type { RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { resolveNewAreaCode } from "../services/area-codes.ts";
import { AREA_COLUMNS, likeContains, lockKey, toPage, translateDbError, type AreaDto } from "./territory-common.ts";

export type AreaDeps = { sessions: Sessions };

/** Master Areas are created and maintained by the CEO / Senior Manager at launch. */
const MASTER_AREA_ROLES: readonly Role[] = ["CEO", "SENIOR_MANAGER"];
const REGION_AREA_READERS: readonly Role[] = ["CEO", "SENIOR_MANAGER", "RBM", "ASM"];

export function areaRoutes(deps: AreaDeps): RouteSpec[] {
  const { sessions } = deps;

  const createArea: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { cityId } = parseInput(CityIdParamsSchema, req.params);
    const body = parseInput(CreateAreaRequestSchema, req.body);

    try {
      const area = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const { rows: cities } = await client.query<{ code: string }>("SELECT code FROM public.cities WHERE id = $1", [cityId]);
        if (!cities[0]) throw new HttpError(404, "REGION_NOT_FOUND");

        await lockKey(client, `area-code:${cityId}`);
        const resolved = await resolveNewAreaCode(client, {
          cityId,
          cityCode: cities[0].code,
          name: body.name,
          shortCode: body.short_code,
        });

        // zone_id stays NULL: a new Area waits in the Region tray until its RBM places it in a Zone.
        const { rows } = await client.query<AreaDto>(
          `INSERT INTO public.areas (city_id, zone_id, name, code, area_code, sequence_number, created_by)
           VALUES ($1, NULL, $2, $3, $4, $5, $6)
           RETURNING id, code, name, city_id, zone_id, created_at`,
          [cityId, body.name, resolved.code, resolved.prefix, resolved.sequence, actor.userId],
        );
        return rows[0];
      });
      res.status(201).json({ area });
    } catch (err) {
      throw translateDbError(err, { areas_code_unique: new HttpError(409, "AREA_CODE_TAKEN") });
    }
  };

  const renameArea: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    const body = parseInput(UpdateAreaRequestSchema, req.body);

    try {
      // The code is immutable here: a rename never changes BLR-JAY-01 (only a split rewrites a suffix).
      const area = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const { rows } = await client.query<AreaDto>(
          `UPDATE public.areas SET name = $2, updated_at = now()
           WHERE id = $1
           RETURNING id, code, name, city_id, zone_id, created_at`,
          [id, body.name],
        );
        return rows[0];
      });
      if (!area) throw new HttpError(404, "AREA_NOT_FOUND");
      res.status(200).json({ area });
    } catch (err) {
      throw translateDbError(err);
    }
  };

  const deleteArea: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);

    try {
      await sessions.withSession(actor.userId, actor.role, async (client) => {
        await lockKey(client, `area-mr:${id}`);
        const { rows } = await client.query<{ micro_areas: number; active_mr: number; history: number }>(
          `SELECT (SELECT count(*)::int FROM public.micro_areas WHERE area_id = a.id) AS micro_areas,
                  (SELECT count(*)::int FROM public.area_assignments WHERE area_id = a.id AND unassigned_at IS NULL) AS active_mr,
                  (SELECT count(*)::int FROM public.area_assignments WHERE area_id = a.id) AS history
           FROM public.areas AS a
           WHERE a.id = $1`,
          [id],
        );
        const usage = rows[0];
        if (!usage) throw new HttpError(404, "AREA_NOT_FOUND");
        if (usage.micro_areas > 0) throw new HttpError(409, "AREA_HAS_MICRO_AREAS", { micro_areas: usage.micro_areas });
        if (usage.active_mr > 0) throw new HttpError(409, "AREA_HAS_ACTIVE_MR");
        // Deleting would cascade away the MR allocation history, so a once-used Area stays.
        if (usage.history > 0) throw new HttpError(409, "AREA_HAS_MR_HISTORY");
        await client.query("DELETE FROM public.areas WHERE id = $1", [id]);
      });
      res.status(200).json({ deleted: true });
    } catch (err) {
      // Split requests still pointing at the Area (or a Micro-Area added concurrently) block the delete.
      throw translateDbError(err, {
        "23001": new HttpError(409, "AREA_IN_USE"),
        "23503": new HttpError(409, "AREA_IN_USE"),
      });
    }
  };

  /** Powers the RBM's "+ Add Areas" popup: zoned Areas come back locked (is_available = false). */
  const listRegionAreas: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const { cityId } = parseInput(CityIdParamsSchema, req.params);
    const query = parseInput(ListRegionAreasQuerySchema, req.query);

    const result = await sessions.withSession(userId, role, async (client) => {
      const { rows: region } = await client.query<{ id: string }>("SELECT id FROM public.cities WHERE id = $1", [cityId]);
      if (!region[0]) throw new HttpError(404, "REGION_NOT_FOUND");

      const { rows } = await client.query<AreaDto & { zone_name: string | null }>(
        `SELECT ${AREA_COLUMNS}, z.name AS zone_name
         FROM public.areas AS a
         LEFT JOIN public.zones AS z ON z.id = a.zone_id
         WHERE a.city_id = $1
           AND ($2::uuid IS NULL OR (a.code, a.id) > (SELECT x.code, x.id FROM public.areas AS x WHERE x.id = $2::uuid))
           AND ($3::text IS NULL OR a.name ILIKE $3 OR a.code ILIKE $3)
         ORDER BY a.code, a.id
         LIMIT $4`,
        [cityId, query.cursor ?? null, query.search ? likeContains(query.search) : null, query.limit + 1],
      );
      return rows;
    });

    const page = toPage(result, query.limit);
    res.status(200).json({
      items: page.items.map((row) => ({ ...row, is_available: row.zone_id === null })),
      next_cursor: page.next_cursor,
    });
  };

  const protectedFor = (roles: readonly Role[]) => ({ kind: "protected", roles }) as const;

  return [
    { method: "post", path: "/api/regions/:cityId/areas", access: protectedFor(MASTER_AREA_ROLES), handlers: [createArea] },
    { method: "get", path: "/api/regions/:cityId/areas", access: protectedFor(REGION_AREA_READERS), handlers: [listRegionAreas] },
    { method: "patch", path: "/api/areas/:id", access: protectedFor(MASTER_AREA_ROLES), handlers: [renameArea] },
    { method: "delete", path: "/api/areas/:id", access: protectedFor(MASTER_AREA_ROLES), handlers: [deleteArea] },
  ];
}
