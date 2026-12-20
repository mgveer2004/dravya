import {
  AdHocDecisionParamsSchema,
  AdHocDecisionRequestSchema,
  ListVisitsQuerySchema,
  StockHistoryParamsSchema,
  StockHistoryQuerySchema,
  type Role,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import type { DbClient } from "../db/types.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { rescore, scoringRunnerFor } from "../services/scoring-hooks.ts";
import { likeContains, toPage, translateDbError, uuidCursor } from "./territory-common.ts";

export type VisitDeps = { sessions: Sessions };

const ASM_ONLY: readonly Role[] = ["ASM"];
const STOCK_HISTORY_ROLES: readonly Role[] = ["ASM", "RBM", "SENIOR_MANAGER", "CEO"];

/** The 0004 policy closes the ASM review at 21:30 IST on the route date; the 0011 trigger voids the form. */
const DECISION_ERRORS: Readonly<Record<string, HttpError>> = {
  "42501": new HttpError(409, "AD_HOC_DECISION_NOT_ALLOWED"),
};

type VisitRow = {
  id: string;
  mr_user_id: string;
  mr_name: string;
  route_plan_id: string;
  route_plan_stop_id: string;
  route_stop_target_id: string;
  stop_origin: string;
  target_type: string;
  doctor_id: string | null;
  chemist_id: string | null;
  target_name: string;
  status: string;
  met: boolean | null;
  did_not_meet_reason: string | null;
  divert_reason: string | null;
  deviation_status: string | null;
  counts_toward_kpi: boolean;
  time_on_site_seconds: number | null;
  unanswered_count: number;
  stock_checks: unknown;
  occurred_at: Date | string;
  recorded_at: Date | string;
  sync_lag_seconds: number | null;
};

type StockRow = {
  id: string;
  visit_id: string;
  product_id: string;
  product_name: string;
  packaging: string;
  quantity: number;
  occurred_at: Date | string;
};

/** Fixed statements per entity kind: nothing about the SQL text is derived from the request. */
const STOCK_HISTORY_SQL = {
  doctor: {
    visible: "SELECT 1 FROM public.doctors WHERE id = $1",
    history: `SELECT sc.id, sc.visit_id, sc.product_id, pr.name AS product_name, pr.packaging, sc.quantity, sc.occurred_at
         FROM public.visit_stock_checks AS sc
         JOIN public.visits AS v ON v.id = sc.visit_id
         JOIN public.products AS pr ON pr.id = sc.product_id
         WHERE sc.doctor_id = $1::uuid
           AND (v.deviation_status IS NULL OR v.deviation_status::text NOT IN ('REJECTED', 'INVALIDATED'))
           AND ($2::uuid IS NULL OR sc.product_id = $2::uuid)
           AND ($3::uuid IS NULL OR (sc.occurred_at, sc.id) < (SELECT x.occurred_at, x.id FROM public.visit_stock_checks AS x WHERE x.id = $3::uuid))
         ORDER BY sc.occurred_at DESC, sc.id DESC
         LIMIT $4`,
  },
  chemist: {
    visible: "SELECT 1 FROM public.chemists WHERE id = $1",
    history: `SELECT sc.id, sc.visit_id, sc.product_id, pr.name AS product_name, pr.packaging, sc.quantity, sc.occurred_at
         FROM public.visit_stock_checks AS sc
         JOIN public.visits AS v ON v.id = sc.visit_id
         JOIN public.products AS pr ON pr.id = sc.product_id
         WHERE sc.chemist_id = $1::uuid
           AND (v.deviation_status IS NULL OR v.deviation_status::text NOT IN ('REJECTED', 'INVALIDATED'))
           AND ($2::uuid IS NULL OR sc.product_id = $2::uuid)
           AND ($3::uuid IS NULL OR (sc.occurred_at, sc.id) < (SELECT x.occurred_at, x.id FROM public.visit_stock_checks AS x WHERE x.id = $3::uuid))
         ORDER BY sc.occurred_at DESC, sc.id DESC
         LIMIT $4`,
  },
} as const;

export function visitRoutes(deps: VisitDeps): RouteSpec[] {
  const { sessions } = deps;

  /**
   * Visit history. RLS limits rows to the caller's subtree (an MR reads their own, the CEO everything); the
   * projection is explicit (no GPS proof, client_uuid, approval metadata or POB lines) and carries the Section A
   * "Did not get answer" count plus the Section B shelf stock rows.
   */
  const listVisits: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(ListVisitsQuerySchema, req.query);
    const cursor = uuidCursor(query.cursor);
    const search = query.search ? likeContains(query.search) : null;

    const page = await sessions.withSession(userId, role, async (client) => {
      const { rows } = await client.query<VisitRow>(
        `SELECT v.id, v.mr_user_id, mr.full_name AS mr_name, v.route_plan_id, v.route_plan_stop_id,
                v.route_stop_target_id, s.origin::text AS stop_origin, v.target_type::text AS target_type,
                v.doctor_id, v.chemist_id, COALESCE(d.full_name, c.name) AS target_name, v.status::text AS status,
                v.met, v.did_not_meet_reason, v.divert_reason, v.deviation_status::text AS deviation_status,
                v.counts_toward_kpi, v.time_on_site_seconds,
                (SELECT count(*)::int
                   FROM public.questionnaire_instances AS qi
                   JOIN public.questionnaire_response_items AS ri ON ri.instance_id = qi.id
                  WHERE qi.visit_id = v.id AND ri.selected_value @> '["DID_NOT_GET_ANSWER"]'::jsonb) AS unanswered_count,
                COALESCE((
                  SELECT jsonb_agg(
                           jsonb_build_object('product_id', sc.product_id, 'product_name', pr.name,
                                              'packaging', pr.packaging, 'quantity', sc.quantity)
                           ORDER BY pr.name, pr.packaging, sc.product_id)
                    FROM public.visit_stock_checks AS sc
                    JOIN public.products AS pr ON pr.id = sc.product_id
                   WHERE sc.visit_id = v.id
                ), '[]'::jsonb) AS stock_checks,
                v.occurred_at, v.recorded_at, v.sync_lag_seconds
         FROM public.visits AS v
         JOIN public.users AS mr ON mr.id = v.mr_user_id
         JOIN public.route_plan_stops AS s ON s.id = v.route_plan_stop_id
         LEFT JOIN public.doctors AS d ON d.id = v.doctor_id
         LEFT JOIN public.chemists AS c ON c.id = v.chemist_id
         WHERE ($1::uuid IS NULL OR v.mr_user_id = $1::uuid)
           AND ($2::uuid IS NULL OR mr.manager_id = $2::uuid)
           AND ($3::uuid IS NULL OR v.doctor_id = $3::uuid)
           AND ($4::uuid IS NULL OR v.chemist_id = $4::uuid)
           AND ($5::text IS NULL OR v.status::text = $5::text)
           AND ($6::text IS NULL OR v.deviation_status::text = $6::text)
           AND ($7::date IS NULL OR (v.occurred_at AT TIME ZONE 'Asia/Kolkata')::date >= $7::date)
           AND ($8::date IS NULL OR (v.occurred_at AT TIME ZONE 'Asia/Kolkata')::date <= $8::date)
           AND ($9::text IS NULL OR mr.full_name ILIKE $9::text OR COALESCE(d.full_name, c.name) ILIKE $9::text)
           AND ($10::uuid IS NULL OR (v.occurred_at, v.id) < (SELECT x.occurred_at, x.id FROM public.visits AS x WHERE x.id = $10::uuid))
         ORDER BY v.occurred_at DESC, v.id DESC
         LIMIT $11`,
        [
          query.mrId ?? null, query.asmId ?? null, query.doctorId ?? null, query.chemistId ?? null,
          query.status ?? null, query.deviationStatus ?? null, query.from ?? null, query.to ?? null,
          search, cursor, query.limit + 1,
        ],
      );
      return toPage(rows, query.limit);
    });
    res.status(200).json({ items: page.items, nextCursor: page.next_cursor });
  };

  /**
   * The direct ASM approves or rejects an ad-hoc visit before 21:30 IST on the route date. Approval flips
   * deviation_status + counts_toward_kpi and fires visits_increment_visit_count (+1 only for a met ON_SITE /
   * SUBMITTED_VIA_WATERMARK visit); rejection fires visits_reject_invalidates_form and (0026)
   * visits_deviation_quarantine_forms. The 0004 policy is the authority on the cutoff; the pre-checks only give
   * precise, machine-readable errors. The MR and doctor are rescored after COMMIT.
   */
  const decideAdHoc: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(AdHocDecisionParamsSchema, req.params);
    const { decision } = parseInput(AdHocDecisionRequestSchema, req.body);

    try {
      const decided = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const { rows } = await client.query<{
          route_plan_stop_id: string;
          mr_user_id: string;
          doctor_id: string | null;
          deviation_status: string | null;
          review_open: boolean;
        }>(
          `SELECT v.route_plan_stop_id, v.mr_user_id, v.doctor_id, v.deviation_status::text AS deviation_status,
                  (now() < ((p.plan_date + time '21:30') AT TIME ZONE 'Asia/Kolkata')) AS review_open
           FROM public.visits AS v
           JOIN public.users AS mr ON mr.id = v.mr_user_id
           JOIN public.route_plans AS p ON p.id = v.route_plan_id
           WHERE v.id = $1 AND mr.manager_id = $2`,
          [id, actor.userId],
        );
        const visit = rows[0];
        if (!visit) throw new HttpError(404, "VISIT_NOT_FOUND");
        if (visit.deviation_status === null) throw new HttpError(409, "VISIT_NOT_AD_HOC");
        if (visit.deviation_status === "INVALIDATED") throw new HttpError(409, "AD_HOC_DECISION_WINDOW_CLOSED");
        if (visit.deviation_status !== "UNAPPROVED_DEVIATION") throw new HttpError(409, "AD_HOC_ALREADY_DECIDED");
        if (!visit.review_open) throw new HttpError(409, "AD_HOC_DECISION_WINDOW_CLOSED");

        const { rows: updated } = await client.query<{
          deviation_status: string;
          counts_toward_kpi: boolean;
          approved_at: Date | string;
        }>(
          `UPDATE public.visits
           SET deviation_status = $2::public.deviation_status, counts_toward_kpi = $3::boolean,
               approved_by = $4::uuid, approved_at = now()
           WHERE id = $1 AND deviation_status = 'UNAPPROVED_DEVIATION'
           RETURNING deviation_status::text AS deviation_status, counts_toward_kpi, approved_at`,
          [id, decision, decision === "APPROVED", actor.userId],
        );
        const row = updated[0];
        if (!row) throw new HttpError(409, "AD_HOC_DECISION_WINDOW_CLOSED");

        // Once every ad-hoc visit of the stop is decided (and nothing is still open), the stop mirrors the outcome.
        await settleStop(client, visit.route_plan_stop_id);
        return { ...row, mr_user_id: visit.mr_user_id, doctor_id: visit.doctor_id };
      });
      await rescore(scoringRunnerFor(sessions, actor), {
        mrIds: [decided.mr_user_id],
        doctorIds: decided.doctor_id === null ? [] : [decided.doctor_id],
      });
      res.status(200).json({
        visit_id: id,
        deviation_status: decided.deviation_status,
        counts_toward_kpi: decided.counts_toward_kpi,
        decided_at: decided.approved_at,
      });
    } catch (err) {
      throw translateDbError(err, DECISION_ERRORS);
    }
  };

  const stockHistory = (entity: "doctor" | "chemist"): RequestHandler => async (req, res) => {
    const { userId, role } = authOf(req);
    const { id } = parseInput(StockHistoryParamsSchema, req.params);
    const query = parseInput(StockHistoryQuerySchema, req.query);
    const cursor = uuidCursor(query.cursor);
    const sql = STOCK_HISTORY_SQL[entity];

    const page = await sessions.withSession(userId, role, async (client) => {
      const { rows: visible } = await client.query(sql.visible, [id]);
      if (visible.length === 0) throw new HttpError(404, entity === "doctor" ? "DOCTOR_NOT_FOUND" : "CHEMIST_NOT_FOUND");

      const { rows } = await client.query<StockRow>(sql.history, [id, query.productId ?? null, cursor, query.limit + 1]);
      return toPage(rows, query.limit);
    });
    res.status(200).json({ items: page.items, nextCursor: page.next_cursor });
  };

  return [
    { method: "get", path: "/api/visits", access: { kind: "protected", roles: ALL_ROLES }, handlers: [listVisits] },
    { method: "post", path: "/api/visits/:id/ad-hoc-decision", access: { kind: "protected", roles: ASM_ONLY }, handlers: [decideAdHoc] },
    {
      method: "get",
      path: "/api/doctors/:id/stock-history",
      access: { kind: "protected", roles: STOCK_HISTORY_ROLES },
      handlers: [stockHistory("doctor")],
    },
    {
      method: "get",
      path: "/api/chemists/:id/stock-history",
      access: { kind: "protected", roles: STOCK_HISTORY_ROLES },
      handlers: [stockHistory("chemist")],
    },
  ];
}

async function settleStop(client: DbClient, stopId: string): Promise<void> {
  await client.query(
    `UPDATE public.route_plan_stops AS s
     SET deviation_status = (CASE
           WHEN EXISTS (SELECT 1 FROM public.visits AS v WHERE v.route_plan_stop_id = s.id AND v.deviation_status = 'APPROVED')
             THEN 'APPROVED' ELSE 'REJECTED' END)::public.deviation_status,
         updated_at = now()
     WHERE s.id = $1
       AND s.deviation_status = 'UNAPPROVED_DEVIATION'
       AND NOT EXISTS (SELECT 1 FROM public.visits AS v WHERE v.route_plan_stop_id = s.id AND v.deviation_status = 'UNAPPROVED_DEVIATION')`,
    [stopId],
  );
}
