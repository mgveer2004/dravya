import { ExportEntitiesQuerySchema, ExportRangeQuerySchema, type Role } from "@dravya/shared";
import type { RequestHandler } from "express";
import { createExportGate, streamCsvExport, type ExportGate, type ExportSpec } from "../exports/csv-stream.ts";
import type { Sessions } from "../db/session.ts";
import type { DbClient } from "../db/types.ts";
import { parseInput } from "../http/errors.ts";
import type { RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { perUserRateLimiter, type Limit } from "../middleware/rate-limit.ts";
import { LINK_TIER_ORDER_SQL } from "./entity-links.ts";
import { istToday, KPI_AGGREGATES, targetsSelect } from "./reports.ts";

export type ExportDeps = {
  sessions: Sessions;
  /** CEO bulk exports per user (security standard: 3 / 15 min), shared by all four endpoints. */
  limit: Limit;
  /** Server-wide single-export slot; injectable so tests can hold it. */
  gate?: ExportGate;
};

const CEO_ONLY: readonly Role[] = ["CEO"];

type Row = Record<string, unknown>;
type KeyCursor = readonly [string, string];

/** Column names double as the CSV header and as the keys read from each row, so the two can never drift. */
const keyed = <C>(columns: readonly string[]): Pick<ExportSpec<Row, C>, "columns" | "cells"> => ({
  columns,
  cells: (row) => columns.map((column) => row[column]),
});

/** `[start, end)` instants of the inclusive IST dates bound to `$from` / `$to`; keeps `timestamptz` indexes usable. */
const istWindow = (column: string, from: string, to: string) =>
  `${column} >= (${from}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'
   AND ${column} < ((${to}::date) + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`;

/* -------------------------------------------------------------------------- */
/* Entities: every Doctor and Chemist                                         */
/* -------------------------------------------------------------------------- */

/**
 * Contact details (phone, e-mail, street address, licence / registration numbers) are deliberately not exported:
 * the CEO needs the commercial picture, and a flat file of personal contact data is the highest-risk artifact.
 */
const ENTITY_COLUMNS = [
  "entity_type", "code", "name", "specialty", "category", "facility_type", "customer_status", "converted_to_existing_at",
  "linked_names", "state", "region", "zone", "area", "area_code", "micro_area", "territory_path", "approval_status",
  "total_visit_count",
] as const;

const TERRITORY_JOINS = `
  JOIN public.micro_areas AS m ON m.id = x.micro_area_id
  JOIN public.areas AS a ON a.id = m.area_id
  JOIN public.cities AS ci ON ci.id = a.city_id
  JOIN public.states AS st ON st.id = ci.state_id
  LEFT JOIN public.zones AS z ON z.id = a.zone_id`;

const TERRITORY_COLUMNS = `
  st.name AS state, ci.name AS region, z.name AS zone, a.name AS area, a.code AS area_code, m.name AS micro_area,
  concat_ws(' > ', st.name, ci.name, coalesce(z.name, '(no zone)'), a.name, m.name) AS territory_path`;

/** $1 / $2 = (entity_type, id) of the last row of the previous page, $3 = page size. */
const ENTITIES_SQL = `
  (SELECT 'DOCTOR'::text AS entity_type, x.id, x.code, x.full_name AS name, x.specialty, x.category::text AS category,
          x.facility_type::text AS facility_type, NULL::text AS customer_status, NULL::timestamptz AS converted_to_existing_at,
          (SELECT string_agg(c.name, '; ' ORDER BY ${LINK_TIER_ORDER_SQL("l.link_tier")}, c.name, c.id)
            FROM public.doctor_chemist_links AS l JOIN public.chemists AS c ON c.id = l.chemist_id
            WHERE l.doctor_id = x.id AND l.status <> 'REJECTED' AND c.status::text <> 'REJECTED') AS linked_names,
          ${TERRITORY_COLUMNS}, x.status::text AS approval_status, x.total_visit_count
   FROM public.doctors AS x ${TERRITORY_JOINS}
   WHERE $1::text IS NULL OR ('DOCTOR'::text, x.id) > ($1::text, $2::uuid)
   ORDER BY x.id ASC LIMIT $3)
  UNION ALL
  (SELECT 'CHEMIST'::text, x.id, x.code, x.name, NULL::text, NULL::text, NULL::text, x.customer_status, x.converted_to_existing_at,
          (SELECT string_agg(ld.full_name, '; ' ORDER BY ${LINK_TIER_ORDER_SQL("l.link_tier")}, ld.full_name, ld.id)
            FROM public.doctor_chemist_links AS l JOIN public.doctors AS ld ON ld.id = l.doctor_id
            WHERE l.chemist_id = x.id AND l.status <> 'REJECTED' AND ld.status::text <> 'REJECTED') AS linked_names,
          ${TERRITORY_COLUMNS}, x.status::text, x.total_visit_count
   FROM public.chemists AS x ${TERRITORY_JOINS}
   WHERE $1::text IS NULL OR ('CHEMIST'::text, x.id) > ($1::text, $2::uuid)
   ORDER BY x.id ASC LIMIT $3)
  ORDER BY entity_type ASC, id ASC LIMIT $3`;

const entitiesSpec = (today: string): ExportSpec<Row, KeyCursor> => ({
  resource: "export:entities",
  filename: `dravya-entities-${today}.csv`,
  filters: { export: "entities" },
  ...keyed<KeyCursor>(ENTITY_COLUMNS),
  async fetchPage(client: DbClient, after, limit) {
    const { rows } = await client.query<Row>(ENTITIES_SQL, [after?.[0] ?? null, after?.[1] ?? null, limit]);
    return rows;
  },
  cursorOf: (row) => [String(row.entity_type), String(row.id)],
});

/* -------------------------------------------------------------------------- */
/* Visits                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Joint Visit status, ASM GPS proof and coaching notes live in `joint_visit_cards`, which no export query touches.
 * Questionnaire text of an INVALIDATED (rejected ad-hoc) form is dropped along with the visit it belonged to.
 */
const VISIT_COLUMNS = [
  "visit_id", "occurred_at", "route_date", "mr_name", "mr_code", "asm_name", "rbm_name", "senior_manager_name", "target_type",
  "entity_code", "entity_name", "status", "met", "did_not_meet_reason", "divert_reason", "ad_hoc_status", "time_on_site_seconds",
  "unanswered_count", "responses", "general_note",
] as const;

const VISITS_SQL = `
  SELECT v.id AS visit_id, v.occurred_at::text AS occurred_key, v.occurred_at, to_char(p.plan_date, 'YYYY-MM-DD') AS route_date,
         mr.full_name AS mr_name, mr.employee_code AS mr_code, asm.full_name AS asm_name, rbm.full_name AS rbm_name,
         sm.full_name AS senior_manager_name, v.target_type::text AS target_type,
         COALESCE(d.code, c.code) AS entity_code, COALESCE(d.full_name, c.name) AS entity_name,
         v.status::text AS status, v.met, v.did_not_meet_reason, v.divert_reason, v.deviation_status::text AS ad_hoc_status,
         v.time_on_site_seconds,
         (SELECT count(*)::int
            FROM public.questionnaire_instances AS qi2
            JOIN public.questionnaire_response_items AS ri2 ON ri2.instance_id = qi2.id
           WHERE qi2.visit_id = v.id AND ri2.selected_value @> '["DID_NOT_GET_ANSWER"]'::jsonb) AS unanswered_count,
         COALESCE((
           SELECT string_agg(
                    COALESCE(q.elem ->> 'question_text', ri.snapshot_question_key) || ': ' ||
                    CASE WHEN ri.selected_value @> '["DID_NOT_GET_ANSWER"]'::jsonb THEN 'Did not get answer'
                         ELSE concat_ws(' / ', (SELECT string_agg(o, ', ') FROM jsonb_array_elements_text(ri.selected_value) AS o), ri.value_text)
                    END,
                    ' | ' ORDER BY ri.snapshot_question_key)
             FROM public.questionnaire_response_items AS ri
             LEFT JOIN LATERAL (
               SELECT e AS elem FROM jsonb_array_elements(qi.questions_snapshot) AS e
               WHERE e ->> 'question_key' = ri.snapshot_question_key LIMIT 1
             ) AS q ON true
            WHERE ri.instance_id = qi.id
         ), '') AS responses,
         qi.general_note
  FROM public.visits AS v
  JOIN public.users AS mr ON mr.id = v.mr_user_id
  JOIN public.route_plans AS p ON p.id = v.route_plan_id
  LEFT JOIN public.users AS asm ON asm.id = mr.manager_id
  LEFT JOIN public.users AS rbm ON rbm.id = asm.manager_id
  LEFT JOIN public.users AS sm ON sm.id = rbm.manager_id
  LEFT JOIN public.doctors AS d ON d.id = v.doctor_id
  LEFT JOIN public.chemists AS c ON c.id = v.chemist_id
  LEFT JOIN public.questionnaire_instances AS qi ON qi.visit_id = v.id AND qi.status::text <> 'INVALIDATED'
  WHERE ${istWindow("v.occurred_at", "$1", "$2")}
    AND ($3::text IS NULL OR (v.occurred_at, v.id) > ($3::timestamptz, $4::uuid))
  ORDER BY v.occurred_at ASC, v.id ASC
  LIMIT $5`;

const visitsSpec = (from: string, to: string): ExportSpec<Row, KeyCursor> => ({
  resource: "export:visits",
  filename: `dravya-visits-${from}-to-${to}.csv`,
  filters: { export: "visits", from, to },
  ...keyed<KeyCursor>(VISIT_COLUMNS),
  async fetchPage(client: DbClient, after, limit) {
    const { rows } = await client.query<Row>(VISITS_SQL, [from, to, after?.[0] ?? null, after?.[1] ?? null, limit]);
    return rows;
  },
  cursorOf: (row) => [String(row.occurred_key), String(row.visit_id)],
});

/* -------------------------------------------------------------------------- */
/* Shelf stock checks                                                         */
/* -------------------------------------------------------------------------- */

const STOCK_COLUMNS = [
  "stock_check_id", "occurred_at", "check_date", "mr_name", "mr_code", "party_type", "party_code", "party_name",
  "product_name", "packaging", "quantity", "visit_status", "visit_id",
] as const;

const STOCK_SQL = `
  SELECT sc.id AS stock_check_id, sc.occurred_at::text AS occurred_key, sc.occurred_at,
         to_char(sc.occurred_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS check_date,
         mr.full_name AS mr_name, mr.employee_code AS mr_code,
         CASE WHEN sc.chemist_id IS NOT NULL THEN 'CHEMIST' ELSE 'DISPENSING_DOCTOR' END AS party_type,
         COALESCE(c.code, d.code) AS party_code, COALESCE(c.name, d.full_name) AS party_name,
         pr.name AS product_name, pr.packaging, sc.quantity, v.status::text AS visit_status, v.id AS visit_id
  FROM public.visit_stock_checks AS sc
  JOIN public.visits AS v ON v.id = sc.visit_id
  JOIN public.users AS mr ON mr.id = v.mr_user_id
  JOIN public.products AS pr ON pr.id = sc.product_id
  LEFT JOIN public.chemists AS c ON c.id = sc.chemist_id
  LEFT JOIN public.doctors AS d ON d.id = sc.doctor_id
  WHERE ${istWindow("sc.occurred_at", "$1", "$2")}
    AND (v.deviation_status IS NULL OR v.deviation_status::text NOT IN ('REJECTED', 'INVALIDATED'))
    AND ($3::text IS NULL OR (sc.occurred_at, sc.id) > ($3::timestamptz, $4::uuid))
  ORDER BY sc.occurred_at ASC, sc.id ASC
  LIMIT $5`;

const stockSpec = (from: string, to: string): ExportSpec<Row, KeyCursor> => ({
  resource: "export:stock-checks",
  filename: `dravya-stock-checks-${from}-to-${to}.csv`,
  filters: { export: "stock-checks", from, to },
  ...keyed<KeyCursor>(STOCK_COLUMNS),
  async fetchPage(client: DbClient, after, limit) {
    const { rows } = await client.query<Row>(STOCK_SQL, [from, to, after?.[0] ?? null, after?.[1] ?? null, limit]);
    return rows;
  },
  cursorOf: (row) => [String(row.occurred_key), String(row.stock_check_id)],
});

/* -------------------------------------------------------------------------- */
/* Team performance                                                           */
/* -------------------------------------------------------------------------- */

const TEAM_COLUMNS = [
  "employee_code", "full_name", "role", "status", "manager_name", "reporting_chain", "assigned_territories",
  "assigned_area_count", "planned", "completed", "did_not_meet", "mr_diverted", "left_without_submit", "eod_auto_divert",
  "still_planned", "ad_hoc_approved", "ad_hoc_pending", "ad_hoc_rejected", "unanswered_warnings", "red_alerts",
  "yellow_alerts", "dlp_incidents", "new_chemists", "existing_chemists", "new_to_existing_conversions",
] as const;

/**
 * The MRs at or below page user `usr` (an MR's subtree is itself), read from the `tree` CTE below. The hierarchy is
 * walked over `users.manager_id`, not `user_hierarchy_closure`: the closure's RLS policy only exposes rows that
 * involve the caller, which would hide every team below the CEO's direct reports from this company-wide file.
 */
const SUBTREE_MRS = `
  SELECT t.node_id FROM tree AS t
  JOIN public.users AS sub ON sub.id = t.node_id AND sub.role = 'MR'
  WHERE t.root_id = usr.id`;

/** $1 / $2 = from / to, $3 = last user id of the previous page, $4 = page size. */
const TEAM_SQL = `
  WITH RECURSIVE page AS (
    SELECT u.id, u.employee_code, u.full_name, u.role::text AS role, u.status::text AS status, u.manager_id
    FROM public.users AS u
    WHERE u.role::text IN ('MR', 'ASM', 'RBM', 'SENIOR_MANAGER') AND ($3::uuid IS NULL OR u.id > $3::uuid)
    ORDER BY u.id ASC
    LIMIT $4
  ),
  tree AS (
    SELECT pg.id AS root_id, pg.id AS node_id FROM page AS pg
    UNION ALL
    SELECT t.root_id, c.id FROM tree AS t JOIN public.users AS c ON c.manager_id = t.node_id
  ),
  chain AS (
    SELECT pg.id AS leaf_id, pg.manager_id AS anc_id, 1 AS depth FROM page AS pg WHERE pg.manager_id IS NOT NULL
    UNION ALL
    SELECT ch.leaf_id, m.manager_id, ch.depth + 1 FROM chain AS ch JOIN public.users AS m ON m.id = ch.anc_id WHERE m.manager_id IS NOT NULL
  )
  SELECT usr.id, usr.employee_code, usr.full_name, usr.role, usr.status, mgr.full_name AS manager_name,
         (SELECT string_agg(anc.full_name, ' > ' ORDER BY ch.depth DESC)
            FROM chain AS ch
            JOIN public.users AS anc ON anc.id = ch.anc_id
           WHERE ch.leaf_id = usr.id) AS reporting_chain,
         CASE usr.role
           WHEN 'MR' THEN (SELECT string_agg(ar.code, '; ' ORDER BY ar.code) FROM public.area_assignments AS aa
                             JOIN public.areas AS ar ON ar.id = aa.area_id WHERE aa.mr_user_id = usr.id AND aa.unassigned_at IS NULL)
           WHEN 'ASM' THEN (SELECT string_agg(rc.name || ' / ' || zn.name, '; ' ORDER BY rc.name, zn.name) FROM public.zones AS zn
                             JOIN public.cities AS rc ON rc.id = zn.city_id WHERE zn.asm_id = usr.id)
           WHEN 'RBM' THEN (SELECT string_agg(rc.name, '; ' ORDER BY rc.name) FROM public.region_rbm_assignments AS g
                             JOIN public.cities AS rc ON rc.id = g.city_id WHERE g.rbm_id = usr.id)
           ELSE (SELECT string_agg(s.name, '; ' ORDER BY s.name) FROM public.states AS s WHERE s.senior_manager_user_id = usr.id)
         END AS assigned_territories,
         CASE usr.role
           WHEN 'MR' THEN (SELECT count(*) FROM public.area_assignments AS aa WHERE aa.mr_user_id = usr.id AND aa.unassigned_at IS NULL)
           WHEN 'ASM' THEN (SELECT count(*) FROM public.areas AS ar JOIN public.zones AS zn ON zn.id = ar.zone_id WHERE zn.asm_id = usr.id)
           WHEN 'RBM' THEN (SELECT count(*) FROM public.areas AS ar JOIN public.region_rbm_assignments AS g ON g.city_id = ar.city_id WHERE g.rbm_id = usr.id)
           ELSE (SELECT count(*) FROM public.areas AS ar JOIN public.cities AS rc ON rc.id = ar.city_id
                   JOIN public.states AS s ON s.id = rc.state_id WHERE s.senior_manager_user_id = usr.id)
         END::int AS assigned_area_count,
         k.planned, k.completed, k.did_not_meet, k.mr_diverted, k.left_without_submit, k.eod_auto_divert, k.still_planned,
         k.ad_hoc_approved, k.ad_hoc_pending, k.ad_hoc_rejected, k.unanswered_warnings,
         al.red_alerts, al.yellow_alerts, al.dlp_incidents,
         chm.new_chemists, chm.existing_chemists, chm.new_to_existing_conversions
  FROM page AS usr
  LEFT JOIN public.users AS mgr ON mgr.id = usr.manager_id
  CROSS JOIN LATERAL (
    SELECT ${KPI_AGGREGATES}
    FROM (${targetsSelect(SUBTREE_MRS, "$1", "$2")}) AS tgt
  ) AS k
  CROSS JOIN LATERAL (
    SELECT count(*) FILTER (WHERE fa.alert_type::text = 'RED_ALERT')::int AS red_alerts,
           count(*) FILTER (WHERE fa.alert_type::text = 'YELLOW_ALERT')::int AS yellow_alerts,
           count(*) FILTER (WHERE fa.alert_type::text = 'DLP_INCIDENT')::int AS dlp_incidents
    FROM public.field_alerts AS fa
    WHERE fa.subject_user_id IN (${SUBTREE_MRS})
      AND ${istWindow("fa.occurred_at", "$1", "$2")}
  ) AS al
  CROSS JOIN LATERAL (
    -- Approved chemists inside the Areas the subtree's MRs currently hold.
    SELECT count(*) FILTER (WHERE c.customer_status = 'NEW')::int AS new_chemists,
           count(*) FILTER (WHERE c.customer_status = 'EXISTING')::int AS existing_chemists,
           count(*) FILTER (WHERE (c.converted_to_existing_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date)::int
             AS new_to_existing_conversions
    FROM public.area_assignments AS aa
    JOIN public.micro_areas AS m ON m.area_id = aa.area_id
    JOIN public.chemists AS c ON c.micro_area_id = m.id
    WHERE aa.unassigned_at IS NULL
      AND aa.mr_user_id IN (${SUBTREE_MRS})
      AND c.status::text IN ('ACTIVE', 'INACTIVE')
  ) AS chm
  ORDER BY usr.id ASC`;

const teamSpec = (from: string, to: string): ExportSpec<Row, string> => ({
  resource: "export:team-performance",
  filename: `dravya-team-performance-${from}-to-${to}.csv`,
  filters: { export: "team-performance", from, to },
  ...keyed<string>(TEAM_COLUMNS),
  async fetchPage(client: DbClient, after, limit) {
    const { rows } = await client.query<Row>(TEAM_SQL, [from, to, after, limit]);
    return rows;
  },
  cursorOf: (row) => String(row.id),
});

/** The four export definitions, exposed so tests can drive the keyset queries with a small page size. */
export const exportSpecs = { entities: entitiesSpec, visits: visitsSpec, stockChecks: stockSpec, teamPerformance: teamSpec } as const;

/* -------------------------------------------------------------------------- */
/* Routes                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * CEO-only streamed CSV exports (HTTPS REST; never a WebSocket). The role gate (403 for everyone else) runs before
 * the rate limiter, so a refused non-CEO never spends budget; the limiter (3 / 15 min per user) is one instance
 * shared by all four endpoints, i.e. the budget is per user, not per file.
 */
export function exportRoutes(deps: ExportDeps): RouteSpec[] {
  const { sessions } = deps;
  const gate = deps.gate ?? createExportGate();
  const limiter = perUserRateLimiter(deps.limit);

  const handler = (build: (query: Record<string, unknown>) => ExportSpec<Row, never>): RequestHandler => async (req, res) => {
    const actor = authOf(req);
    await streamCsvExport({ req, res, sessions, actor, gate, spec: build(req.query) as ExportSpec<Row, unknown> });
  };

  const entities = handler((query) => {
    parseInput(ExportEntitiesQuerySchema, query);
    return entitiesSpec(istToday()) as ExportSpec<Row, never>;
  });
  const visits = handler((query) => {
    const { from, to } = parseInput(ExportRangeQuerySchema, query);
    return visitsSpec(from, to) as ExportSpec<Row, never>;
  });
  const stock = handler((query) => {
    const { from, to } = parseInput(ExportRangeQuerySchema, query);
    return stockSpec(from, to) as ExportSpec<Row, never>;
  });
  const team = handler((query) => {
    const { from, to } = parseInput(ExportRangeQuerySchema, query);
    return teamSpec(from, to) as ExportSpec<Row, never>;
  });

  const access = { kind: "protected", roles: CEO_ONLY } as const;
  return [
    { method: "get", path: "/api/exports/entities", access, handlers: [limiter, entities] },
    { method: "get", path: "/api/exports/visits", access, handlers: [limiter, visits] },
    { method: "get", path: "/api/exports/stock-checks", access, handlers: [limiter, stock] },
    { method: "get", path: "/api/exports/team-performance", access, handlers: [limiter, team] },
  ];
}
