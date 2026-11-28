import {
  ApproveTerritorySplitRequestSchema,
  CreateTerritorySplitRequestSchema,
  IdParamsSchema,
  ListTerritorySplitsQuerySchema,
  RejectTerritorySplitRequestSchema,
  type Role,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import type { DbClient } from "../db/types.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import type { RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { formatAreaCode, parseAreaCode, resolveNewAreaCode } from "../services/area-codes.ts";
import { AREA_COLUMNS, lockKey, toPage, translateDbError, type AreaDto } from "./territory-common.ts";

export type SplitDeps = { sessions: Sessions };

const SPLIT_READERS: readonly Role[] = ["CEO", "SENIOR_MANAGER", "RBM", "ASM"];

type SplitRow = {
  id: string;
  source_area_id: string;
  requested_by: string;
  micro_area_ids: string[];
  proposed_source_code: string;
  proposed_new_code: string;
  new_area_name: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  reviewed_by: string | null;
  reviewed_at: Date | string | null;
  rejection_reason: string | null;
  new_area_id: string | null;
  created_at: Date | string;
};

const SPLIT_COLUMNS = `s.id, s.source_area_id, s.requested_by, s.micro_area_ids, s.proposed_source_code,
  s.proposed_new_code, s.new_area_name, s.status, s.reviewed_by, s.reviewed_at, s.rejection_reason,
  s.new_area_id, s.created_at`;

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

type SourceArea = AreaDto & { area_code: string; sequence_number: number; split_suffix: string | null; city_code: string };

async function loadSource(client: DbClient, id: string): Promise<SourceArea | undefined> {
  const { rows } = await client.query<SourceArea>(
    `SELECT ${AREA_COLUMNS}, a.area_code, a.sequence_number, a.split_suffix, c.code AS city_code
     FROM public.areas AS a JOIN public.cities AS c ON c.id = a.city_id
     WHERE a.id = $1`,
    [id],
  );
  return rows[0];
}

/**
 * Proposed codes for a split. Without a short code the Area family keeps its number and gains letters:
 * BLR-JAY-01 -> BLR-JAY-01A (source) + BLR-JAY-01B (new); an already-split family just takes the next
 * letter for the new Area. With a short code the new Area is a fresh code (BLR-JYM-01) and the source
 * keeps its own.
 */
async function proposeSplitCodes(
  client: DbClient,
  source: SourceArea,
  input: { newName: string; shortCode: string | undefined },
): Promise<{ sourceCode: string; newCode: string }> {
  if (input.shortCode) {
    await lockKey(client, `area-code:${source.city_id}`);
    const resolved = await resolveNewAreaCode(client, {
      cityId: source.city_id,
      cityCode: source.city_code,
      name: input.newName,
      shortCode: input.shortCode,
    });
    return { sourceCode: source.code, newCode: resolved.code };
  }

  const { rows: family } = await client.query<{ split_suffix: string | null }>(
    "SELECT split_suffix FROM app.region_area_directory($1) WHERE area_code = $2 AND sequence_number = $3",
    [source.city_id, source.area_code, source.sequence_number],
  );
  const used = new Set(family.map((row) => row.split_suffix).filter((s): s is string => s !== null));
  if (!source.split_suffix) used.add("A"); // the source takes A when it is first split
  const next = [...LETTERS].find((letter) => !used.has(letter));
  if (!next) throw new HttpError(409, "SPLIT_CODE_EXHAUSTED");

  const sourceSuffix = source.split_suffix ?? "A";
  return {
    sourceCode: formatAreaCode(source.city_code, source.area_code, source.sequence_number, sourceSuffix),
    newCode: formatAreaCode(source.city_code, source.area_code, source.sequence_number, next),
  };
}

export function territorySplitRoutes(deps: SplitDeps): RouteSpec[] {
  const { sessions } = deps;

  const requestSplit: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const body = parseInput(CreateTerritorySplitRequestSchema, req.body);

    try {
      const split = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const source = await loadSource(client, body.source_area_id);
        if (!source) throw new HttpError(404, "AREA_NOT_FOUND");

        const { rows: inside } = await client.query<{ id: string }>(
          "SELECT id FROM public.micro_areas WHERE area_id = $1",
          [source.id],
        );
        const insideIds = new Set(inside.map((row) => row.id));
        const foreign = body.micro_area_ids.filter((id) => !insideIds.has(id));
        if (foreign.length > 0) throw new HttpError(400, "MICRO_AREA_NOT_IN_SOURCE", { micro_area_ids: foreign });
        if (body.micro_area_ids.length >= insideIds.size) throw new HttpError(400, "SPLIT_MUST_KEEP_A_MICRO_AREA");

        const codes = await proposeSplitCodes(client, source, {
          newName: body.new_area_name,
          shortCode: body.new_area_short_code,
        });

        const { rows } = await client.query<SplitRow>(
          `INSERT INTO public.territory_split_requests
             (source_area_id, requested_by, micro_area_ids, proposed_source_code, proposed_new_code, new_area_name)
           VALUES ($1, $2, $3::uuid[], $4, $5, $6)
           RETURNING id, source_area_id, requested_by, micro_area_ids, proposed_source_code, proposed_new_code,
                     new_area_name, status, reviewed_by, reviewed_at, rejection_reason, new_area_id, created_at`,
          [source.id, actor.userId, body.micro_area_ids, codes.sourceCode, codes.newCode, body.new_area_name],
        );
        return rows[0];
      });
      res.status(201).json({ split });
    } catch (err) {
      throw translateDbError(err, { territory_split_requests_one_pending: new HttpError(409, "SPLIT_ALREADY_PENDING") });
    }
  };

  const listSplits: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(ListTerritorySplitsQuerySchema, req.query);

    const rows = await sessions.withSession(userId, role, async (client) => {
      const result = await client.query<SplitRow>(
        `SELECT ${SPLIT_COLUMNS}
         FROM public.territory_split_requests AS s
         WHERE ($1::public.approval_decision IS NULL OR s.status = $1::public.approval_decision)
           AND ($2::uuid IS NULL OR (s.created_at, s.id) < (SELECT x.created_at, x.id FROM public.territory_split_requests AS x WHERE x.id = $2::uuid))
         ORDER BY s.created_at DESC, s.id DESC
         LIMIT $3`,
        [query.status ?? null, query.cursor ?? null, query.limit + 1],
      );
      return result.rows;
    });

    const page = toPage(rows, query.limit);
    res.status(200).json({ items: page.items, next_cursor: page.next_cursor });
  };

  const approveSplit: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    parseInput(ApproveTerritorySplitRequestSchema, req.body ?? {});

    try {
      const result = await sessions.withSession(actor.userId, actor.role, async (client) => {
        // An advisory lock, not FOR UPDATE: RLS hides non-PENDING rows from a locking read, which would turn a double-approve into a 404.
        await lockKey(client, `split:${id}`);
        const { rows } = await client.query<SplitRow>(
          `SELECT ${SPLIT_COLUMNS} FROM public.territory_split_requests AS s WHERE s.id = $1`,
          [id],
        );
        const split = rows[0];
        if (!split) throw new HttpError(404, "SPLIT_NOT_FOUND");
        if (split.status !== "PENDING") throw new HttpError(409, "SPLIT_NOT_PENDING");

        const source = await loadSource(client, split.source_area_id);
        if (!source) throw new HttpError(404, "AREA_NOT_FOUND");
        await lockKey(client, `area-code:${source.city_id}`);

        // The request was made against a snapshot; everything it relied on is checked again.
        const { rows: current } = await client.query<{ id: string }>(
          "SELECT id FROM public.micro_areas WHERE area_id = $1",
          [source.id],
        );
        const currentIds = new Set(current.map((row) => row.id));
        if (!split.micro_area_ids.every((microId) => currentIds.has(microId)) || split.micro_area_ids.length >= currentIds.size) {
          throw new HttpError(409, "SPLIT_OUT_OF_DATE");
        }

        const sourceCode = parseAreaCode(split.proposed_source_code);
        const newCode = parseAreaCode(split.proposed_new_code);
        const renamesSource = split.proposed_source_code !== source.code;
        if (renamesSource && split.proposed_source_code !== formatAreaCode(source.city_code, source.area_code, source.sequence_number, "A")) {
          throw new HttpError(409, "SPLIT_OUT_OF_DATE");
        }

        // The new Area is born in the source's Zone and Region; the Zone's ASM then assigns its MR.
        const { rows: created } = await client.query<{ id: string }>(
          `INSERT INTO public.areas (city_id, zone_id, name, code, area_code, sequence_number, split_suffix, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING id`,
          [source.city_id, source.zone_id, split.new_area_name, split.proposed_new_code, newCode.prefix, newCode.sequence, newCode.suffix, actor.userId],
        );
        const newAreaId = created[0]!.id;

        if (renamesSource) {
          await client.query(
            "UPDATE public.areas SET code = $2, split_suffix = $3, updated_at = now() WHERE id = $1",
            [source.id, split.proposed_source_code, sourceCode.suffix],
          );
        }

        // Doctors and chemists hang off Micro-Areas, so they follow with zero writes to their own rows.
        const { rows: moved } = await client.query<{ id: string }>(
          `UPDATE public.micro_areas SET area_id = $1, updated_at = now()
           WHERE id = ANY($2::uuid[]) AND area_id = $3
           RETURNING id`,
          [newAreaId, split.micro_area_ids, source.id],
        );
        if (moved.length !== split.micro_area_ids.length) throw new HttpError(409, "SPLIT_OUT_OF_DATE");

        const { rows: reviewed } = await client.query<SplitRow>(
          `UPDATE public.territory_split_requests AS s
           SET status = 'APPROVED', reviewed_by = $2, reviewed_at = now(), new_area_id = $3
           WHERE s.id = $1
           RETURNING ${SPLIT_COLUMNS}`,
          [id, actor.userId, newAreaId],
        );

        const { rows: areas } = await client.query<AreaDto>(
          `SELECT ${AREA_COLUMNS} FROM public.areas AS a WHERE a.id = ANY($1::uuid[]) ORDER BY a.code`,
          [[source.id, newAreaId]],
        );
        return {
          split: reviewed[0],
          source_area: areas.find((area) => area.id === source.id),
          new_area: areas.find((area) => area.id === newAreaId),
          micro_areas_moved: moved.length,
        };
      });
      res.status(200).json(result);
    } catch (err) {
      throw translateDbError(err, { areas_code_unique: new HttpError(409, "SPLIT_CODE_CONFLICT") });
    }
  };

  const rejectSplit: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    const body = parseInput(RejectTerritorySplitRequestSchema, req.body);

    try {
      const split = await sessions.withSession(actor.userId, actor.role, async (client) => {
        await lockKey(client, `split:${id}`);
        const { rows } = await client.query<SplitRow>(
          `SELECT ${SPLIT_COLUMNS} FROM public.territory_split_requests AS s WHERE s.id = $1`,
          [id],
        );
        if (!rows[0]) throw new HttpError(404, "SPLIT_NOT_FOUND");
        if (rows[0].status !== "PENDING") throw new HttpError(409, "SPLIT_NOT_PENDING");

        const { rows: reviewed } = await client.query<SplitRow>(
          `UPDATE public.territory_split_requests AS s
           SET status = 'REJECTED', reviewed_by = $2, reviewed_at = now(), rejection_reason = $3
           WHERE s.id = $1
           RETURNING ${SPLIT_COLUMNS}`,
          [id, actor.userId, body.reason],
        );
        return reviewed[0];
      });
      res.status(200).json({ split });
    } catch (err) {
      throw translateDbError(err);
    }
  };

  return [
    { method: "post", path: "/api/territory-splits", access: { kind: "protected", roles: ["ASM"] }, handlers: [requestSplit] },
    { method: "get", path: "/api/territory-splits", access: { kind: "protected", roles: SPLIT_READERS }, handlers: [listSplits] },
    { method: "post", path: "/api/territory-splits/:id/approve", access: { kind: "protected", roles: ["RBM"] }, handlers: [approveSplit] },
    { method: "post", path: "/api/territory-splits/:id/reject", access: { kind: "protected", roles: ["RBM"] }, handlers: [rejectSplit] },
  ];
}
