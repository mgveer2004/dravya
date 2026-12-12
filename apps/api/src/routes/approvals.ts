import {
  ApprovalActionParamsSchema,
  ApproveEntityRequestSchema,
  DecideDoctorMatchRequestSchema,
  IdParamsSchema,
  ListApprovalsQuerySchema,
  ListDoctorMatchesQuerySchema,
  RejectEntityRequestSchema,
  RequestPinRedropRequestSchema,
  type EntityType,
  type Role,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import { isPgError, type DbClient } from "../db/types.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import type { RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { queueManagerPush, type PushService } from "../services/push.ts";
import { loadDoctorsByIds } from "./doctors.ts";
import {
  SUBMITTER_SELECT,
  submitterOf,
  TERRITORY_SELECT,
  territoryJoins,
  territoryOf,
  writeApprovalLog,
  type SubmitterRow,
  type TerritoryRow,
} from "./entity-common.ts";
import { likeContains, toPage, translateDbError } from "./territory-common.ts";

export type ApprovalDeps = { sessions: Sessions; push: PushService };

const DECIDERS: readonly Role[] = ["ASM", "RBM"];
const QUEUE_READERS: readonly Role[] = ["ASM", "RBM", "SENIOR_MANAGER", "CEO"];
const ASM_ONLY: readonly Role[] = ["ASM"];
const RBM_ONLY: readonly Role[] = ["RBM"];
const MATCH_READERS: readonly Role[] = ["RBM", "SENIOR_MANAGER", "CEO"];

/** Identifiers below come from this map (keyed by a validated enum), never from the request. */
const ENTITY_TABLE: Record<EntityType, string> = { doctor: "public.doctors", chemist: "public.chemists" };
const NAME_COLUMN: Record<EntityType, string> = { doctor: "full_name", chemist: "name" };

type QueueRow = TerritoryRow &
  SubmitterRow & {
    entity_type: EntityType;
    id: string;
    code: string | null;
    name: string;
    detail: string | null;
    status: string;
    submitted_by_role: string;
    rejection_reason: string | null;
    nearest_duplicate_distance_m: number | null;
    pending_link_count: number;
    can_decide: boolean;
    created_at: Date | string;
  };

export function approvalRoutes(deps: ApprovalDeps): RouteSpec[] {
  const { sessions, push } = deps;

  const listApprovals: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(ListApprovalsQuerySchema, req.query);
    const term = query.search;

    const rows = await sessions.withSession(userId, role, async (client) => {
      // RLS already limits this to the caller's subtree. ASMs additionally see only their MRs' items
      // (their own submissions go to their RBM); RBM / Senior Manager / CEO see the whole subtree but
      // `can_decide` is true only where the caller is the submitter's direct manager at the right level.
      const result = await client.query<QueueRow>(
        `WITH q AS (
           SELECT 'doctor'::text AS entity_type, d.id, d.code, d.full_name AS name, d.clinic_name AS detail,
                  d.status::text AS status, d.submitted_by_role::text AS submitted_by_role, d.created_by,
                  d.micro_area_id, d.rejection_reason, d.nearest_duplicate_distance_m,
                  (SELECT count(*)::int FROM public.doctor_chemist_links AS l
                   WHERE l.doctor_id = d.id AND l.status = 'PENDING_APPROVAL') AS pending_link_count,
                  d.created_at
           FROM public.doctors AS d
           WHERE d.status::text IN ('PENDING_APPROVAL', 'PIN_REDROP_REQUIRED')
           UNION ALL
           SELECT 'chemist'::text, h.id, h.code, h.name, h.owner_name,
                  h.status::text, h.submitted_by_role::text, h.created_by,
                  h.micro_area_id, h.rejection_reason, h.nearest_duplicate_distance_m,
                  (SELECT count(*)::int FROM public.doctor_chemist_links AS l
                   WHERE l.chemist_id = h.id AND l.status = 'PENDING_APPROVAL'),
                  h.created_at
           FROM public.chemists AS h
           WHERE h.status::text IN ('PENDING_APPROVAL', 'PIN_REDROP_REQUIRED')
         )
         SELECT q.*, ${SUBMITTER_SELECT},
                (q.status = 'PENDING_APPROVAL' AND cb.manager_id = $1::uuid
                 AND ((q.submitted_by_role = 'MR' AND $2::text = 'ASM')
                   OR (q.submitted_by_role = 'ASM' AND $2::text = 'RBM'))) AS can_decide,
                ${TERRITORY_SELECT}
         FROM q
         LEFT JOIN public.users AS cb ON cb.id = q.created_by
         ${territoryJoins("q.micro_area_id")}
         WHERE ($3::text IS NULL OR q.entity_type = $3::text)
           AND ($4::text IS NULL OR q.status = $4::text)
           AND ($5::text IS NULL OR q.name ILIKE $5::text OR q.code ILIKE $5::text)
           AND ($2::text <> 'ASM' OR q.submitted_by_role = 'MR')
           AND ($6::uuid IS NULL OR (q.created_at, q.id) > (
                 (SELECT t.created_at FROM (
                    SELECT x.created_at FROM public.doctors AS x WHERE x.id = $6::uuid
                    UNION ALL
                    SELECT y.created_at FROM public.chemists AS y WHERE y.id = $6::uuid
                  ) AS t LIMIT 1),
                 $6::uuid))
         ORDER BY q.created_at, q.id
         LIMIT $7`,
        [
          userId, role, query.entityType ?? null, query.status ?? null,
          term ? likeContains(term) : null, query.cursor ?? null, query.limit + 1,
        ],
      );
      return result.rows;
    });

    const page = toPage(rows, query.limit);
    const items = page.items.map((row) => ({
      entity_type: row.entity_type,
      id: row.id,
      code: row.code,
      name: row.name,
      detail: row.detail,
      status: row.status,
      submitted_by: submitterOf(row, row.submitted_by_role),
      rejection_reason: row.rejection_reason,
      /** Server-measured distance to the nearest same-Micro-Area entity within 100 m (possible duplicate). */
      nearest_duplicate_distance_m: row.nearest_duplicate_distance_m === null ? null : Math.round(row.nearest_duplicate_distance_m * 10) / 10,
      pending_link_count: Number(row.pending_link_count),
      can_decide: row.can_decide,
      territory: territoryOf(row),
      created_at: row.created_at,
    }));
    res.status(200).json({ items, next_cursor: page.next_cursor });
  };

  type Target = { id: string; status: string; submitted_by_role: string; created_by: string; manager_id: string | null };

  /**
   * Strict two-level routing: an ASM decides their own MRs' submissions, an RBM decides their own ASMs'.
   * Nobody decides their own submission, an RBM never decides an MR's, and an ASM outside the chain
   * gets 403 even though RLS may let them see the row.
   */
  async function loadTarget(client: DbClient, type: EntityType, id: string): Promise<Target> {
    const { rows } = await client.query<Target>(
      `SELECT x.id, x.status::text AS status, x.submitted_by_role::text AS submitted_by_role, x.created_by, cb.manager_id
       FROM ${ENTITY_TABLE[type]} AS x
       LEFT JOIN public.users AS cb ON cb.id = x.created_by
       WHERE x.id = $1`,
      [id],
    );
    const target = rows[0];
    if (!target) throw new HttpError(404, "ENTITY_NOT_FOUND");
    return target;
  }

  function assertOwnsDecision(target: Target, userId: string, role: Role): void {
    const expectedSubmitter = role === "ASM" ? "MR" : role === "RBM" ? "ASM" : null;
    if (target.submitted_by_role !== expectedSubmitter || target.manager_id !== userId || target.created_by === userId) {
      throw new HttpError(403, "NOT_YOUR_APPROVAL");
    }
  }

  type Decision = {
    action: "APPROVED" | "REJECTED" | "PIN_REDROP_REQUESTED";
    newStatus: "ACTIVE" | "REJECTED" | "PIN_REDROP_REQUIRED";
  };

  async function decide(
    req: Parameters<RequestHandler>[0],
    decision: Decision,
    reason: (body: Record<string, unknown>) => string | null,
    schema: typeof ApproveEntityRequestSchema | typeof RejectEntityRequestSchema | typeof RequestPinRedropRequestSchema,
  ) {
    const actor = authOf(req);
    const params = parseInput(ApprovalActionParamsSchema, req.params);
    const body = parseInput(schema, req.body ?? {}) as Record<string, unknown>;
    const note = reason(body);
    // Chemists only: the approving ASM may mark the new chemist EXISTING (guard_entity_update stamps the date).
    const customerStatus = typeof body.customer_status === "string" ? body.customer_status : null;
    if (customerStatus !== null && params.entityType !== "chemist") {
      throw new HttpError(400, "CUSTOMER_STATUS_CHEMIST_ONLY");
    }

    let pushId: string | null = null;
    try {
      const result = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const target = await loadTarget(client, params.entityType, params.id);
        assertOwnsDecision(target, actor.userId, actor.role);
        if (target.status !== "PENDING_APPROVAL") throw new HttpError(409, "NOT_PENDING_APPROVAL");

        // Approval stamps the permanent code inside this UPDATE (assign_entity_code trigger): no
        // number is ever drawn for a row that is rejected or sent back. The status predicate makes a
        // double-click or a racing second decider a clean 409. The same status change activates (approve:
        // re-measured <= 200 m, max one PRIMARY) or rejects (reject) the entity's pending initial links.
        const { rows } = await client.query<{ code: string | null; name: string }>(
          `UPDATE ${ENTITY_TABLE[params.entityType]}
           SET status = $2::text::public.entity_status,
               approved_by = CASE WHEN $2::text = 'ACTIVE' THEN $3::uuid ELSE approved_by END,
               approved_at = CASE WHEN $2::text = 'ACTIVE' THEN now() ELSE approved_at END,
               rejection_reason = $4,
               ${customerStatus !== null ? "customer_status = $5::text," : ""}
               updated_at = now()
           WHERE id = $1 AND status::text = 'PENDING_APPROVAL'
           RETURNING code, ${NAME_COLUMN[params.entityType]} AS name`,
          [
            params.id, decision.newStatus, actor.userId, decision.newStatus === "ACTIVE" ? null : note,
            ...(customerStatus !== null ? [customerStatus] : []),
          ],
        );
        if (rows.length === 0) throw new HttpError(409, "NOT_PENDING_APPROVAL");

        await writeApprovalLog(client, {
          type: params.entityType,
          entityId: params.id,
          action: decision.action,
          actorId: actor.userId,
          next: { status: decision.newStatus, code: rows[0]!.code },
          reason: note,
        });

        // The in-app ENTITY_ASM_APPROVED notice comes from notify_entity_event; the RBM's phone push is queued in
        // this transaction (exists iff the approval commits) and sent after commit.
        if (decision.newStatus === "ACTIVE" && actor.role === "ASM") {
          const label = params.entityType === "doctor" ? "doctor" : "chemist";
          pushId = await queueManagerPush(client, actor.userId, {
            notificationType: "ENTITY_ASM_APPROVED",
            title: `ASM approved new ${label}`,
            body: `"${rows[0]!.name}" (${rows[0]!.code}) is now active.`,
            payload: { entity_type: params.entityType, entity_id: params.id, code: rows[0]!.code },
          });
        }
        return { entity_type: params.entityType, id: params.id, status: decision.newStatus, code: rows[0]!.code };
      });
      if (pushId) push.dispatch(pushId);
      return result;
    } catch (err) {
      throw translateDbError(err);
    }
  }

  const approve: RequestHandler = async (req, res) => {
    const result = await decide(
      req,
      { action: "APPROVED", newStatus: "ACTIVE" },
      (body) => (typeof body.note === "string" ? body.note : null),
      ApproveEntityRequestSchema,
    );
    res.status(200).json(result);
  };

  const reject: RequestHandler = async (req, res) => {
    const result = await decide(
      req,
      { action: "REJECTED", newStatus: "REJECTED" },
      (body) => String(body.reason),
      RejectEntityRequestSchema,
    );
    res.status(200).json(result);
  };

  const requestPinRedrop: RequestHandler = async (req, res) => {
    const result = await decide(
      req,
      { action: "PIN_REDROP_REQUESTED", newStatus: "PIN_REDROP_REQUIRED" },
      (body) => String(body.reason),
      RequestPinRedropRequestSchema,
    );
    res.status(200).json(result);
  };

  /* ------------------------------ doctor matches ------------------------------ */

  type ReviewRow = {
    id: string;
    doctor_a_id: string;
    doctor_b_id: string;
    match_criteria: string;
    status: string;
    created_at: Date | string;
    decided_at: Date | string | null;
    decided_by: string | null;
  };
  const REVIEW_SELECT = `
    SELECT r.id, r.doctor_a_id, r.doctor_b_id, r.match_criteria::text AS match_criteria, r.status::text AS status,
           r.created_at, r.decided_at, r.decided_by
    FROM public.doctor_match_reviews AS r`;

  async function reviewDtos(client: DbClient, rows: readonly ReviewRow[]) {
    const ids = [...new Set(rows.flatMap((row) => [row.doctor_a_id, row.doctor_b_id]))];
    const doctors = ids.length > 0 ? await loadDoctorsByIds(client, ids) : new Map();
    return rows.map((row) => ({
      id: row.id,
      match_criteria: row.match_criteria,
      status: row.status,
      created_at: row.created_at,
      decided_at: row.decided_at,
      decided_by: row.decided_by,
      doctor_a: doctors.get(row.doctor_a_id) ?? null,
      doctor_b: doctors.get(row.doctor_b_id) ?? null,
    }));
  }

  const listMatches: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(ListDoctorMatchesQuerySchema, req.query);

    const result = await sessions.withSession(userId, role, async (client) => {
      const { rows } = await client.query<ReviewRow>(
        `${REVIEW_SELECT}
         WHERE ($1::text IS NULL OR r.status::text = $1::text)
           AND ($2::uuid IS NULL OR (r.created_at, r.id) < (SELECT x.created_at, x.id FROM public.doctor_match_reviews AS x WHERE x.id = $2::uuid))
         ORDER BY r.created_at DESC, r.id DESC
         LIMIT $3`,
        [query.status ?? null, query.cursor ?? null, query.limit + 1],
      );
      const page = toPage(rows, query.limit);
      return { items: await reviewDtos(client, page.items), next_cursor: page.next_cursor };
    });
    res.status(200).json(result);
  };

  const decideMatch: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(IdParamsSchema, req.params);
    const body = parseInput(DecideDoctorMatchRequestSchema, req.body);

    try {
      const review = await sessions.withSession(actor.userId, actor.role, async (client) => {
        await client.query("SELECT app.decide_doctor_match($1::uuid, $2::text)", [id, body.decision]);
        const { rows } = await client.query<ReviewRow>(`${REVIEW_SELECT} WHERE r.id = $1`, [id]);
        return (await reviewDtos(client, rows))[0];
      });
      res.status(200).json({ review });
    } catch (err) {
      if (isPgError(err)) {
        // app.decide_doctor_match raises these dedicated SQLSTATEs; they never leak the SQL message.
        if (err.code === "DV403") throw new HttpError(403, "FORBIDDEN");
        if (err.code === "DV404") throw new HttpError(404, "MATCH_NOT_FOUND");
        if (err.code === "DV409") throw new HttpError(409, "MATCH_ALREADY_DECIDED");
      }
      throw translateDbError(err);
    }
  };

  const protectedFor = (roles: readonly Role[]) => ({ kind: "protected", roles }) as const;

  return [
    { method: "get", path: "/api/approvals", access: protectedFor(QUEUE_READERS), handlers: [listApprovals] },
    { method: "post", path: "/api/approvals/:entityType/:id/approve", access: protectedFor(DECIDERS), handlers: [approve] },
    { method: "post", path: "/api/approvals/:entityType/:id/reject", access: protectedFor(DECIDERS), handlers: [reject] },
    {
      method: "post",
      path: "/api/approvals/:entityType/:id/request-pin-redrop",
      access: protectedFor(ASM_ONLY),
      handlers: [requestPinRedrop],
    },
    { method: "get", path: "/api/doctor-matches", access: protectedFor(MATCH_READERS), handlers: [listMatches] },
    { method: "post", path: "/api/doctor-matches/:id/decide", access: protectedFor(RBM_ONLY), handlers: [decideMatch] },
  ];
}
