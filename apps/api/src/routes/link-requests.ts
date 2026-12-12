import {
  ApproveLinkRequestSchema,
  CreateLinkRequestSchema,
  IdParamsSchema,
  ListLinkRequestsQuerySchema,
  RejectLinkRequestSchema,
  type Role,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import type { DbClient } from "../db/types.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import type { RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { writeApprovalLog } from "./entity-common.ts";
import { assertLinkDistance, translateEntityDbError } from "./entity-links.ts";
import { toPage } from "./territory-common.ts";

export type LinkRequestDeps = { sessions: Sessions };

const MR_ONLY: readonly Role[] = ["MR"];
const ASM_ONLY: readonly Role[] = ["ASM"];
const LIST_READERS: readonly Role[] = ["MR", "ASM", "RBM", "SENIOR_MANAGER", "CEO"];

const DB_ERRORS = {
  entity_link_requests_one_pending_per_pair: new HttpError(409, "LINK_REQUEST_ALREADY_PENDING"),
  entity_link_requests_distance_range: new HttpError(400, "LINK_OUT_OF_RANGE"),
};

type LinkRequestRow = {
  id: string;
  status: string;
  link_tier: string;
  distance_meters: number | null;
  doctor_id: string;
  doctor_name: string;
  chemist_id: string;
  chemist_name: string;
  requested_by: string;
  requested_by_name: string | null;
  area_id: string | null;
  area_code: string | null;
  area_name: string | null;
  rejection_reason: string | null;
  decided_at: Date | string | null;
  created_at: Date | string;
};

/** Explicit projection: nothing but what the profile / approval UI needs. */
const LINK_REQUEST_SELECT = `
  SELECT r.id, r.status, r.link_tier, r.distance_meters, r.doctor_id, d.full_name AS doctor_name, r.chemist_id,
         c.name AS chemist_name, r.requested_by, u.full_name AS requested_by_name, a.id AS area_id, a.code AS area_code,
         a.name AS area_name, r.rejection_reason, r.decided_at, r.created_at
  FROM public.entity_link_requests AS r
  JOIN public.doctors AS d ON d.id = r.doctor_id
  JOIN public.chemists AS c ON c.id = r.chemist_id
  LEFT JOIN public.users AS u ON u.id = r.requested_by
  LEFT JOIN public.micro_areas AS m ON m.id = d.micro_area_id
  LEFT JOIN public.areas AS a ON a.id = m.area_id`;

export const toLinkRequestDto = (row: LinkRequestRow) => ({
  id: row.id,
  status: row.status,
  link_tier: row.link_tier,
  distance_meters: row.distance_meters === null ? null : Math.round(row.distance_meters * 10) / 10,
  doctor: { id: row.doctor_id, name: row.doctor_name },
  chemist: { id: row.chemist_id, name: row.chemist_name },
  requested_by: { id: row.requested_by, full_name: row.requested_by_name },
  area: row.area_id ? { id: row.area_id, code: row.area_code, name: row.area_name } : null,
  rejection_reason: row.rejection_reason,
  decided_at: row.decided_at,
  created_at: row.created_at,
});

async function loadLinkRequest(client: DbClient, id: string): Promise<LinkRequestRow | null> {
  const { rows } = await client.query<LinkRequestRow>(`${LINK_REQUEST_SELECT} WHERE r.id = $1`, [id]);
  return rows[0] ?? null;
}

type PairState = {
  doctor_status: string;
  chemist_status: string;
  doctor_area_id: string | null;
  chemist_area_id: string | null;
  is_dispensing: boolean;
  doctor_lat: number | null;
  doctor_lng: number | null;
  chemist_lat: number | null;
  chemist_lng: number | null;
  open_link: boolean;
  doctor_has_primary: boolean;
  mirror_doctor_id: string | null;
};

/** Both parties as the caller sees them (RLS) plus the link facts every rule needs. Null = one party is invisible. */
async function loadPairState(client: DbClient, doctorId: string, chemistId: string): Promise<{ doctor: boolean; chemist: boolean; state: PairState | null }> {
  const { rows } = await client.query<PairState & { has_doctor: boolean; has_chemist: boolean }>(
    `SELECT d.id IS NOT NULL AS has_doctor, c.id IS NOT NULL AS has_chemist,
            d.status::text AS doctor_status, c.status::text AS chemist_status, dm.area_id AS doctor_area_id,
            cm.area_id AS chemist_area_id, d.is_dispensing, d.latitude AS doctor_lat, d.longitude AS doctor_lng,
            c.latitude AS chemist_lat, c.longitude AS chemist_lng, c.linked_doctor_id AS mirror_doctor_id,
            EXISTS (SELECT 1 FROM public.doctor_chemist_links AS l
                    WHERE l.doctor_id = $1 AND l.chemist_id = $2 AND l.status <> 'REJECTED') AS open_link,
            EXISTS (SELECT 1 FROM public.doctor_chemist_links AS p
                    WHERE p.doctor_id = $1 AND p.link_tier = 'PRIMARY' AND p.status = 'ACTIVE') AS doctor_has_primary
     FROM (SELECT 1) AS one
     LEFT JOIN public.doctors AS d ON d.id = $1
     LEFT JOIN public.micro_areas AS dm ON dm.id = d.micro_area_id
     LEFT JOIN public.chemists AS c ON c.id = $2
     LEFT JOIN public.micro_areas AS cm ON cm.id = c.micro_area_id`,
    [doctorId, chemistId],
  );
  const row = rows[0]!;
  return { doctor: row.has_doctor, chemist: row.has_chemist, state: row.has_doctor && row.has_chemist ? row : null };
}

/**
 * The link rules, shared by filing and (re-)approval: both ACTIVE, same Area, no open link for the pair, <= 200 m for
 * every tier, and PRIMARY only while the doctor has no ACTIVE PRIMARY. An ACTIVE dispensing doctor may be linked later:
 * the ASM's approval clears `is_dispensing` in the same transaction (drizzle/0016); only creation forbids a dispensing
 * doctor having chemists.
 */
function assertPairLinkable(state: PairState, tier: string): void {
  if (state.doctor_status !== "ACTIVE" || state.chemist_status !== "ACTIVE") throw new HttpError(409, "ENTITY_NOT_ACTIVE");
  if (!state.doctor_area_id || state.doctor_area_id !== state.chemist_area_id) throw new HttpError(409, "AREA_MISMATCH");
  if (state.open_link) throw new HttpError(409, "ALREADY_LINKED");
  if (state.doctor_lat === null || state.doctor_lng === null) throw new HttpError(409, "LINK_PIN_MISSING");
  assertLinkDistance({ latitude: state.doctor_lat, longitude: state.doctor_lng }, { latitude: state.chemist_lat, longitude: state.chemist_lng }, "chemist_id");
  if (tier === "PRIMARY" && state.doctor_has_primary) throw new HttpError(409, "PRIMARY_CHEMIST_ALREADY_SET");
}

export function linkRequestRoutes(deps: LinkRequestDeps): RouteSpec[] {
  const { sessions } = deps;

  const createLinkRequest: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const body = parseInput(CreateLinkRequestSchema, req.body);

    try {
      const linkRequest = await sessions.withSession(actor.userId, actor.role, async (client) => {
        // RLS = the caller's territory: an entity outside it does not exist for them.
        const pair = await loadPairState(client, body.doctor_id, body.chemist_id);
        if (!pair.doctor) throw new HttpError(404, "DOCTOR_NOT_FOUND");
        if (!pair.chemist) throw new HttpError(404, "CHEMIST_NOT_FOUND");
        assertPairLinkable(pair.state!, body.link_tier);

        // One open request per pair (a chemist may serve several doctors); the partial unique index holds even
        // against rows RLS hides. The database measures distance_meters.
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO public.entity_link_requests (doctor_id, chemist_id, requested_by, link_tier)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (doctor_id, chemist_id) WHERE status = 'PENDING_APPROVAL' DO NOTHING
           RETURNING id`,
          [body.doctor_id, body.chemist_id, actor.userId, body.link_tier],
        );
        const id = rows[0]?.id;
        if (!id) throw new HttpError(409, "LINK_REQUEST_ALREADY_PENDING");
        return toLinkRequestDto((await loadLinkRequest(client, id))!);
      });
      res.status(201).json({ link_request: linkRequest });
    } catch (err) {
      throw translateEntityDbError(err, DB_ERRORS);
    }
  };

  const listLinkRequests: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(ListLinkRequestsQuerySchema, req.query);

    const rows = await sessions.withSession(userId, role, async (client) => {
      const result = await client.query<LinkRequestRow>(
        `${LINK_REQUEST_SELECT}
         WHERE ($1::text IS NULL OR r.status = $1::text)
           AND ($2::uuid IS NULL OR (r.created_at, r.id) < (SELECT x.created_at, x.id FROM public.entity_link_requests AS x WHERE x.id = $2::uuid))
         ORDER BY r.created_at DESC, r.id DESC
         LIMIT $3`,
        [query.status ?? null, query.cursor ?? null, query.limit + 1],
      );
      return result.rows;
    });
    const page = toPage(rows, query.limit);
    res.status(200).json({ items: page.items.map(toLinkRequestDto), next_cursor: page.next_cursor });
  };

  /** Only the requesting MR's direct ASM decides; RLS may show the row to others, the manager check does not. */
  async function loadDecidable(client: DbClient, id: string, actorId: string): Promise<LinkRequestRow> {
    const row = await loadLinkRequest(client, id);
    if (!row) throw new HttpError(404, "LINK_REQUEST_NOT_FOUND");
    const manager = await client.query<{ manager_id: string | null }>("SELECT manager_id FROM public.users WHERE id = $1", [
      row.requested_by,
    ]);
    if (manager.rows[0]?.manager_id !== actorId) throw new HttpError(403, "NOT_YOUR_APPROVAL");
    if (row.status !== "PENDING_APPROVAL") throw new HttpError(409, "NOT_PENDING_APPROVAL");
    return row;
  }

  const approve: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    parseInput(ApproveLinkRequestSchema, req.body ?? {});

    try {
      const linkRequest = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const current = await loadDecidable(client, id, actor.userId);

        // Revalidate: the world may have moved since the MR filed the request (a pin re-dropped, the pair linked
        // by someone else, a Primary chosen meanwhile).
        const pair = await loadPairState(client, current.doctor_id, current.chemist_id);
        if (!pair.state) throw new HttpError(404, pair.doctor ? "CHEMIST_NOT_FOUND" : "DOCTOR_NOT_FOUND");
        assertPairLinkable(pair.state, current.link_tier);

        // The status predicate makes a double tap or a racing decision a clean 409.
        const claimed = await client.query(
          `UPDATE public.entity_link_requests
           SET status = 'APPROVED', decided_by = $2, decided_at = now()
           WHERE id = $1 AND status = 'PENDING_APPROVAL'`,
          [id, actor.userId],
        );
        if (claimed.rowCount === 0) throw new HttpError(409, "NOT_PENDING_APPROVAL");

        // The database re-measures the pair (<= 200 m CHECK) and the unique indexes hold max-one-PRIMARY and
        // one open link per pair against any race; chemists.linked_doctor_id follows by trigger.
        await client.query(
          `INSERT INTO public.doctor_chemist_links (doctor_id, chemist_id, link_tier, status, requested_by, approved_by, approved_at)
           VALUES ($1, $2, $3, 'ACTIVE', $4, $5, now())`,
          [current.doctor_id, current.chemist_id, current.link_tier, current.requested_by, actor.userId],
        );

        await writeApprovalLog(client, {
          type: "chemist",
          entityId: current.chemist_id,
          action: "CHEMIST_RELINKED",
          actorId: actor.userId,
          previous: { linked_doctor_id: pair.state.mirror_doctor_id },
          next: {
            linked_doctor_id: current.doctor_id,
            link_tier: current.link_tier,
            ...(pair.state.is_dispensing ? { doctor_dispensing_cleared: true } : {}),
          },
        });
        return toLinkRequestDto((await loadLinkRequest(client, id))!);
      });
      res.status(200).json({ link_request: linkRequest });
    } catch (err) {
      throw translateEntityDbError(err, DB_ERRORS);
    }
  };

  const reject: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    const body = parseInput(RejectLinkRequestSchema, req.body);

    try {
      const linkRequest = await sessions.withSession(actor.userId, actor.role, async (client) => {
        await loadDecidable(client, id, actor.userId);
        const rejected = await client.query(
          `UPDATE public.entity_link_requests
           SET status = 'REJECTED', decided_by = $2, decided_at = now(), rejection_reason = $3
           WHERE id = $1 AND status = 'PENDING_APPROVAL'`,
          [id, actor.userId, body.reason],
        );
        if (rejected.rowCount === 0) throw new HttpError(409, "NOT_PENDING_APPROVAL");
        return toLinkRequestDto((await loadLinkRequest(client, id))!);
      });
      res.status(200).json({ link_request: linkRequest });
    } catch (err) {
      throw translateEntityDbError(err);
    }
  };

  const protectedFor = (roles: readonly Role[]) => ({ kind: "protected", roles }) as const;

  return [
    { method: "post", path: "/api/link-requests", access: protectedFor(MR_ONLY), handlers: [createLinkRequest] },
    { method: "get", path: "/api/link-requests", access: protectedFor(LIST_READERS), handlers: [listLinkRequests] },
    { method: "post", path: "/api/link-requests/:id/approve", access: protectedFor(ASM_ONLY), handlers: [approve] },
    { method: "post", path: "/api/link-requests/:id/reject", access: protectedFor(ASM_ONLY), handlers: [reject] },
  ];
}
