import {
  AreaIdParamsSchema,
  CreateMicroAreaRequestSchema,
  IdParamsSchema,
  ListMicroAreasQuerySchema,
  UpdateMicroAreaRequestSchema,
  type Role,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { likeContains, toPage, translateDbError } from "./territory-common.ts";

export type MicroAreaDeps = { sessions: Sessions };

const ASM_ONLY: readonly Role[] = ["ASM"];

type MicroAreaRow = { id: string; area_id: string; name: string; created_at: Date | string };
const MICRO_AREA_COLUMNS = "id, area_id, name, created_at";

export function microAreaRoutes(deps: MicroAreaDeps): RouteSpec[] {
  const { sessions } = deps;
  const nameTaken = new HttpError(409, "MICRO_AREA_NAME_TAKEN");

  const listMicroAreas: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const { areaId } = parseInput(AreaIdParamsSchema, req.params);
    const query = parseInput(ListMicroAreasQuerySchema, req.query);

    const rows = await sessions.withSession(userId, role, async (client) => {
      // RLS decides whether this Area is visible at all (an unassigned MR no longer sees it).
      const { rows: area } = await client.query("SELECT 1 FROM public.areas WHERE id = $1", [areaId]);
      if (area.length === 0) throw new HttpError(404, "AREA_NOT_FOUND");

      const result = await client.query<MicroAreaRow>(
        `SELECT ${MICRO_AREA_COLUMNS}
         FROM public.micro_areas AS m
         WHERE m.area_id = $1
           AND ($2::uuid IS NULL OR (m.name, m.id) > (SELECT x.name, x.id FROM public.micro_areas AS x WHERE x.id = $2::uuid))
           AND ($3::text IS NULL OR m.name ILIKE $3)
         ORDER BY m.name, m.id
         LIMIT $4`,
        [areaId, query.cursor ?? null, query.search ? likeContains(query.search) : null, query.limit + 1],
      );
      return result.rows;
    });

    const page = toPage(rows, query.limit);
    res.status(200).json({ items: page.items, next_cursor: page.next_cursor });
  };

  const createMicroArea: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { areaId } = parseInput(AreaIdParamsSchema, req.params);
    const body = parseInput(CreateMicroAreaRequestSchema, req.body);

    try {
      const microArea = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const { rows: area } = await client.query("SELECT 1 FROM public.areas WHERE id = $1", [areaId]);
        if (area.length === 0) throw new HttpError(404, "AREA_NOT_FOUND");

        const { rows } = await client.query<MicroAreaRow>(
          `INSERT INTO public.micro_areas (area_id, name, created_by)
           VALUES ($1, $2, $3)
           RETURNING ${MICRO_AREA_COLUMNS}`,
          [areaId, body.name, actor.userId],
        );
        return rows[0];
      });
      res.status(201).json({ micro_area: microArea });
    } catch (err) {
      throw translateDbError(err, { micro_areas_area_name_key: nameTaken });
    }
  };

  const renameMicroArea: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    const body = parseInput(UpdateMicroAreaRequestSchema, req.body);

    try {
      const microArea = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const { rows } = await client.query<MicroAreaRow>(
          `UPDATE public.micro_areas SET name = $2, updated_at = now()
           WHERE id = $1
           RETURNING ${MICRO_AREA_COLUMNS}`,
          [id, body.name],
        );
        return rows[0];
      });
      if (!microArea) throw new HttpError(404, "MICRO_AREA_NOT_FOUND");
      res.status(200).json({ micro_area: microArea });
    } catch (err) {
      throw translateDbError(err, { micro_areas_area_name_key: nameTaken });
    }
  };

  const deleteMicroArea: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);

    try {
      const deleted = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const { rows } = await client.query<{ id: string }>("DELETE FROM public.micro_areas WHERE id = $1 RETURNING id", [id]);
        return rows.length > 0;
      });
      if (!deleted) throw new HttpError(404, "MICRO_AREA_NOT_FOUND");
      res.status(200).json({ deleted: true });
    } catch (err) {
      // doctors / chemists reference micro_areas ON DELETE RESTRICT (23503), whether or not the ASM can see them.
      // ON DELETE RESTRICT raises 23001; NO ACTION raises 23503.
      throw translateDbError(err, {
        "23001": new HttpError(409, "MICRO_AREA_IN_USE"),
        "23503": new HttpError(409, "MICRO_AREA_IN_USE"),
      });
    }
  };

  return [
    { method: "get", path: "/api/areas/:areaId/micro-areas", access: { kind: "protected", roles: ALL_ROLES }, handlers: [listMicroAreas] },
    { method: "post", path: "/api/areas/:areaId/micro-areas", access: { kind: "protected", roles: ASM_ONLY }, handlers: [createMicroArea] },
    { method: "patch", path: "/api/micro-areas/:id", access: { kind: "protected", roles: ASM_ONLY }, handlers: [renameMicroArea] },
    { method: "delete", path: "/api/micro-areas/:id", access: { kind: "protected", roles: ASM_ONLY }, handlers: [deleteMicroArea] },
  ];
}
