import {
  MrPerformanceResponseSchema,
  MrPlannerQuerySchema,
  MrPlannerResponseSchema,
  MrPerformanceQuerySchema,
  MrPerformanceUncomparedResponseSchema,
  UpsertMrMonthlyTargetRequestSchema,
  UpsertMrMonthlyTargetResponseSchema,
  buildPerformanceComparison,
  isPerformanceMonthAllowed,
  MAX_MR_TARGET_EDITS,
  shiftMonthYear,
  type MrPerformanceComparison,
  type Role,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { DbClient } from "../db/types.ts";
import type { Sessions } from "../db/session.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import type { RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { translateDbError } from "./territory-common.ts";
import { istToday } from "./reports.ts";

/**
 * Step 4.6 MR scorecard and assigned-route calendar.
 * Selects visit outcomes, route assignments, sample units, and monthly targets only.
 */

export type MrInsightDeps = { sessions: Sessions };

const MR_ONLY: readonly Role[] = ["MR"];
const TARGET_WRITERS: readonly Role[] = ["ASM", "RBM", "SENIOR_MANAGER", "CEO"];

type PerformanceRow = {
  doctors_met: unknown;
  doctors_planned: unknown;
  chemists_met: unknown;
  chemists_planned: unknown;
  core_doctors_met: unknown;
  core_doctors_total: unknown;
  total_pob: unknown;
  active_field_days: unknown;
  avg_doctor_calls_per_day: unknown;
  samples_distributed: unknown;
  territory_breakdown: unknown;
};

type TargetRow = {
  month_year: string;
  pob_target: unknown;
  doctor_call_target: unknown;
  chemist_call_target: unknown;
  set_by_name: string;
};

type SavedTargetRow = TargetRow & { mr_user_id: string; edit_count: unknown };

type PlannerRow = {
  plan_date: string;
  route_id: string;
  territory_id: string | null;
  territory_name: string | null;
  status: string;
  is_joint_visit_day: unknown;
  doctor_count: unknown;
  core_doctor_count: unknown;
  chemist_count: unknown;
  doctors: unknown;
  chemists: unknown;
};

const PERFORMANCE_SQL = `
WITH bounds AS (
  SELECT
    (($2::date)::timestamp AT TIME ZONE 'Asia/Kolkata') AS start_at,
    ((($3::date + 1)::timestamp) AT TIME ZONE 'Asia/Kolkata') AS end_at
),
doctor_logs AS (
  SELECT
    l.doctor_id,
    l.outcome,
    l.dispensing_pob_amount_inr AS pob,
    l.samples_given,
    (COALESCE(l.form_submitted_at, l.created_at) AT TIME ZONE 'Asia/Kolkata')::date AS ist_date
  FROM public.doctor_visit_logs AS l
  CROSS JOIN bounds AS b
  WHERE l.mr_id = $1::uuid
    AND COALESCE(l.form_submitted_at, l.created_at) >= b.start_at
    AND COALESCE(l.form_submitted_at, l.created_at) < b.end_at
),
chemist_logs AS (
  SELECT
    c.chemist_id,
    c.outcome,
    c.pob_amount_inr AS pob,
    (COALESCE(c.form_submitted_at, c.created_at) AT TIME ZONE 'Asia/Kolkata')::date AS ist_date
  FROM public.chemist_visit_audits AS c
  CROSS JOIN bounds AS b
  WHERE c.mr_id = $1::uuid
    AND COALESCE(c.form_submitted_at, c.created_at) >= b.start_at
    AND COALESCE(c.form_submitted_at, c.created_at) < b.end_at
),
planned AS (
  SELECT
    (count(*) FILTER (WHERE t.target_type = 'DOCTOR'))::int AS doctors_planned,
    (count(*) FILTER (WHERE t.target_type = 'CHEMIST'))::int AS chemists_planned,
    (count(DISTINCT t.doctor_id) FILTER (
      WHERE t.target_type = 'DOCTOR' AND (d.category::text = 'A' OR d.doctor_tier = 'A')
    ))::int AS core_doctors_total
  FROM public.route_plans AS p
  JOIN public.route_plan_stops AS s ON s.route_plan_id = p.id
  JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
  LEFT JOIN public.doctors AS d ON d.id = t.doctor_id
  WHERE p.mr_user_id = $1::uuid
    AND p.status = 'PUBLISHED'
    AND p.plan_date BETWEEN $2::date AND $3::date
),
territory_rows AS (
  SELECT
    a.id AS territory_id,
    a.name AS territory_name,
    (count(*) FILTER (WHERE src.kind = 'DOCTOR' AND src.outcome = 'MET'))::int AS doctors_met,
    (count(*) FILTER (WHERE src.kind = 'CHEMIST' AND src.outcome = 'MET'))::int AS chemists_met,
    coalesce(sum(src.pob), 0)::float8 AS total_pob
  FROM (
    SELECT 'DOCTOR'::text AS kind, l.outcome, l.pob, d.micro_area_id
    FROM doctor_logs AS l
    JOIN public.doctors AS d ON d.id = l.doctor_id
    UNION ALL
    SELECT 'CHEMIST'::text, c.outcome, c.pob, ch.micro_area_id
    FROM chemist_logs AS c
    JOIN public.chemists AS ch ON ch.id = c.chemist_id
  ) AS src
  JOIN public.micro_areas AS m ON m.id = src.micro_area_id
  JOIN public.areas AS a ON a.id = m.area_id
  GROUP BY a.id, a.name
),
stats AS (
  SELECT
    (SELECT count(*)::int FROM doctor_logs WHERE outcome = 'MET') AS doctors_met,
    (SELECT doctors_planned FROM planned) AS doctors_planned,
    (SELECT count(*)::int FROM chemist_logs WHERE outcome = 'MET') AS chemists_met,
    (SELECT chemists_planned FROM planned) AS chemists_planned,
    (SELECT count(DISTINCT l.doctor_id)::int
     FROM doctor_logs AS l
     JOIN public.doctors AS d ON d.id = l.doctor_id
     WHERE l.outcome = 'MET' AND (d.category::text = 'A' OR d.doctor_tier = 'A')) AS core_doctors_met,
    (SELECT core_doctors_total FROM planned) AS core_doctors_total,
    (
      coalesce((SELECT sum(pob) FROM doctor_logs), 0)
      + coalesce((SELECT sum(pob) FROM chemist_logs), 0)
    )::float8 AS total_pob,
    -- Only a logged doctor visit or chemist audit (any outcome) makes a field day; Start Route alone does not.
    (
      SELECT count(*)::int FROM (
        SELECT ist_date FROM doctor_logs
        UNION
        SELECT ist_date FROM chemist_logs
      ) AS days
    ) AS active_field_days,
    coalesce((
      SELECT sum(CASE WHEN (elem->>'units') ~ '^[0-9]+$' THEN (elem->>'units')::int ELSE 0 END)::int
      FROM doctor_logs AS l
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(l.samples_given) = 'array' THEN l.samples_given ELSE '[]'::jsonb END
      ) AS elem
    ), 0) AS samples_distributed,
    coalesce((
      SELECT jsonb_agg(
        jsonb_build_object(
          'territoryId', t.territory_id,
          'territoryName', t.territory_name,
          'doctorsMet', t.doctors_met,
          'chemistsMet', t.chemists_met,
          'totalPob', t.total_pob
        )
        ORDER BY t.total_pob DESC, t.territory_name ASC, t.territory_id ASC
      )
      FROM territory_rows AS t
    ), '[]'::jsonb) AS territory_breakdown
  FROM (SELECT 1) AS anchor
)
SELECT
  stats.*,
  CASE
    WHEN stats.active_field_days = 0 THEN 0::float8
    ELSE round(stats.doctors_met::numeric / stats.active_field_days, 2)::float8
  END AS avg_doctor_calls_per_day
FROM stats
`;

const TARGET_SQL = `
SELECT t.month_year,
       t.pob_target::float8 AS pob_target,
       t.doctor_call_target,
       t.chemist_call_target,
       u.full_name AS set_by_name
FROM public.mr_monthly_targets AS t
JOIN public.users AS u ON u.id = t.set_by_user_id
WHERE t.mr_user_id = $1::uuid AND t.month_year = $2
`;

const PLANNER_SQL = `
SELECT
  to_char(p.plan_date, 'YYYY-MM-DD') AS plan_date,
  p.id AS route_id,
  terr.area_id AS territory_id,
  terr.area_name AS territory_name,
  CASE
    WHEN p.route_ended_at IS NOT NULL THEN 'COMPLETED'
    WHEN p.route_started_at IS NOT NULL THEN 'IN_PROGRESS'
    ELSE 'ASSIGNED'
  END AS status,
  p.is_joint_visit_day,
  (
    SELECT count(*)::int FROM (
      SELECT DISTINCT d.id
      FROM public.route_plan_stops AS s
      JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id AND t.doctor_id IS NOT NULL
      JOIN public.doctors AS d ON d.id = t.doctor_id
      WHERE s.route_plan_id = p.id
    ) AS docs
  ) AS doctor_count,
  (
    SELECT count(*)::int FROM (
      SELECT DISTINCT d.id
      FROM public.route_plan_stops AS s
      JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id AND t.doctor_id IS NOT NULL
      JOIN public.doctors AS d ON d.id = t.doctor_id
      WHERE s.route_plan_id = p.id
        AND (d.category::text = 'A' OR d.doctor_tier = 'A')
    ) AS docs
  ) AS core_doctor_count,
  (
    SELECT count(*)::int FROM (
      SELECT DISTINCT c.id
      FROM public.route_plan_stops AS s
      JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id AND t.chemist_id IS NOT NULL
      JOIN public.chemists AS c ON c.id = t.chemist_id
      WHERE s.route_plan_id = p.id
    ) AS shops
  ) AS chemist_count,
  coalesce((
    SELECT jsonb_agg(doc ORDER BY doc->>'name', doc->>'id')
    FROM (
      SELECT DISTINCT ON (d.id)
        jsonb_build_object(
          'id', d.id,
          'name', d.full_name,
          'clinicName', d.clinic_name,
          'isCore', (d.category::text = 'A' OR d.doctor_tier = 'A'),
          'tier', COALESCE(d.doctor_tier, d.category::text)
        ) AS doc
      FROM public.route_plan_stops AS s
      JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id AND t.doctor_id IS NOT NULL
      JOIN public.doctors AS d ON d.id = t.doctor_id
      WHERE s.route_plan_id = p.id
      ORDER BY d.id
    ) AS docs
  ), '[]'::jsonb) AS doctors,
  coalesce((
    SELECT jsonb_agg(shop ORDER BY shop->>'shopName', shop->>'id')
    FROM (
      SELECT DISTINCT ON (c.id)
        jsonb_build_object(
          'id', c.id,
          'name', COALESCE(NULLIF(btrim(c.owner_name), ''), c.name),
          'shopName', c.name
        ) AS shop
      FROM public.route_plan_stops AS s
      JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id AND t.chemist_id IS NOT NULL
      JOIN public.chemists AS c ON c.id = t.chemist_id
      WHERE s.route_plan_id = p.id
      ORDER BY c.id
    ) AS shops
  ), '[]'::jsonb) AS chemists
FROM public.route_plans AS p
LEFT JOIN LATERAL (
  SELECT counts.area_id, counts.area_name
  FROM (
    SELECT a.id AS area_id, a.name AS area_name, count(*) AS n
    FROM public.route_plan_stops AS s
    JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
    LEFT JOIN public.doctors AS d ON d.id = t.doctor_id
    LEFT JOIN public.chemists AS c ON c.id = t.chemist_id
    JOIN public.micro_areas AS m ON m.id = COALESCE(d.micro_area_id, c.micro_area_id)
    JOIN public.areas AS a ON a.id = m.area_id
    WHERE s.route_plan_id = p.id
    GROUP BY a.id, a.name
  ) AS counts
  ORDER BY counts.n DESC, counts.area_name ASC, counts.area_id ASC
  LIMIT 1
) AS terr ON true
WHERE p.mr_user_id = $1::uuid
  AND p.status = 'PUBLISHED'
  AND p.plan_date BETWEEN $2::date AND $3::date
ORDER BY p.plan_date ASC, p.id ASC
`;

const TARGET_MR_ELIGIBLE_SQL = `
SELECT 1 FROM public.users AS u
WHERE u.id = $1::uuid
  AND u.role = 'MR'
  AND u.status = 'ACTIVE'
  AND u.id IN (SELECT app.my_subtree_user_ids())
`;

const SAVED_TARGET_COLUMNS = `
RETURNING mr_user_id,
          month_year,
          pob_target::float8 AS pob_target,
          doctor_call_target,
          chemist_call_target,
          edit_count,
          (SELECT u.full_name FROM public.users AS u WHERE u.id = mr_monthly_targets.set_by_user_id) AS set_by_name
`;

/** edit_count is never inserted (no INSERT grant): a new row always starts at 0. A concurrent insert makes this a no-op. */
const INSERT_TARGET_SQL = `
INSERT INTO public.mr_monthly_targets (
  mr_user_id, month_year, pob_target, doctor_call_target, chemist_call_target, set_by_user_id
)
VALUES ($1::uuid, $2::text, $3::numeric, $4::int, $5::int, $6::uuid)
ON CONFLICT ON CONSTRAINT mr_monthly_targets_mr_month_key DO NOTHING
${SAVED_TARGET_COLUMNS}`;

const LOCK_TARGET_SQL = `
SELECT t.mr_user_id,
       t.month_year,
       t.pob_target::float8 AS pob_target,
       t.doctor_call_target,
       t.chemist_call_target,
       t.edit_count,
       u.full_name AS set_by_name
FROM public.mr_monthly_targets AS t
JOIN public.users AS u ON u.id = t.set_by_user_id
WHERE t.mr_user_id = $1::uuid AND t.month_year = $2
FOR UPDATE OF t
`;

/** The edit_count guard holds even without the row lock, so concurrent edits can never pass the cap. */
const EDIT_TARGET_SQL = `
UPDATE public.mr_monthly_targets
SET pob_target = $3::numeric,
    doctor_call_target = $4::int,
    chemist_call_target = $5::int,
    set_by_user_id = $6::uuid,
    updated_at = now(),
    edit_count = edit_count + 1
WHERE mr_user_id = $1::uuid AND month_year = $2 AND edit_count < $7::int
${SAVED_TARGET_COLUMNS}`;

function monthBounds(monthYear: string): { from: string; to: string } {
  const year = Number(monthYear.slice(0, 4));
  const month = Number(monthYear.slice(5, 7));
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from: `${monthYear}-01`, to: `${monthYear}-${String(last).padStart(2, "0")}` };
}

function asInt(value: unknown, field: string): number {
  if (value === null || value === undefined || value === "") throw new Error(`Invalid ${field}`);
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) throw new Error(`Invalid ${field}`);
  return Math.round(n);
}

function asMoney(value: unknown, field: string): number {
  if (value === null || value === undefined || value === "") throw new Error(`Invalid ${field}`);
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) throw new Error(`Invalid ${field}`);
  return Math.round(n * 100) / 100;
}

function asBool(value: unknown, field: string): boolean {
  if (value === true || value === "t" || value === "true" || value === 1) return true;
  if (value === false || value === "f" || value === "false" || value === 0 || value === null) return false;
  throw new Error(`Invalid ${field}`);
}

function asArray(value: unknown, field: string): unknown[] {
  const parsed = typeof value === "string" ? JSON.parse(value) as unknown : value;
  if (!Array.isArray(parsed)) throw new Error(`Invalid ${field}`);
  return parsed;
}

function requireContract<T>(parsed: { success: true; data: T } | { success: false; error: { message: string } }, label: string): T {
  if (!parsed.success) throw new Error(`${label} failed its response contract: ${parsed.error.message}`);
  return parsed.data;
}

async function performanceRow(client: DbClient, userId: string, from: string, to: string): Promise<PerformanceRow> {
  const metrics = await client.query<PerformanceRow>(PERFORMANCE_SQL, [userId, from, to]);
  const row = metrics.rows[0];
  if (!row) throw new Error("performance metrics returned no row");
  return row;
}

function savedTargetDto(row: SavedTargetRow) {
  return {
    mrUserId: row.mr_user_id,
    monthYear: row.month_year,
    pobTarget: asMoney(row.pob_target, "pobTarget"),
    doctorCallTarget: asInt(row.doctor_call_target, "doctorCallTarget"),
    chemistCallTarget: asInt(row.chemist_call_target, "chemistCallTarget"),
    setByName: row.set_by_name.trim(),
    editCount: asInt(row.edit_count, "editCount"),
  };
}

function performanceSnapshot(row: PerformanceRow): { totalPob: number; doctorsMet: number; chemistsMet: number } {
  return {
    totalPob: asMoney(row.total_pob, "totalPob"),
    doctorsMet: asInt(row.doctors_met, "doctorsMet"),
    chemistsMet: asInt(row.chemists_met, "chemistsMet"),
  };
}

export function mrInsightRoutes(deps: MrInsightDeps): RouteSpec[] {
  const { sessions } = deps;

  const getPerformance: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(MrPerformanceQuerySchema, req.query);
    const today = istToday();
    const currentMonth = today.slice(0, 7);
    const monthYear = query.month ?? currentMonth;
    if (!isPerformanceMonthAllowed(monthYear, currentMonth)) {
      throw new HttpError(400, "MONTH_OUT_OF_RANGE");
    }
    const range = query.period === "today" ? { from: today, to: today } : monthBounds(monthYear);
    const activeMonth = monthBounds(monthYear);
    const previousMonth = monthBounds(shiftMonthYear(monthYear, -1));
    const compare = query.compare !== "false";

    try {
      const body = await sessions.withSession(userId, role, async (client) => {
        const row = await performanceRow(client, userId, range.from, range.to);
        let comparison: MrPerformanceComparison | null = null;
        if (compare) {
          // Today still compares the active month with the month before it, not the single day against a full month.
          const activeRow = query.period === "month" ? row : await performanceRow(client, userId, activeMonth.from, activeMonth.to);
          const previousRow = await performanceRow(client, userId, previousMonth.from, previousMonth.to);
          const active = performanceSnapshot(activeRow);
          const previous = performanceSnapshot(previousRow);
          comparison = buildPerformanceComparison({
            monthYear,
            totalPob: active.totalPob,
            doctorsMet: active.doctorsMet,
            previousPob: previous.totalPob,
            previousDoctorsMet: previous.doctorsMet,
            previousChemistsMet: previous.chemistsMet,
          });
        }
        const target = await client.query<TargetRow>(TARGET_SQL, [userId, monthYear]);
        const set = target.rows[0] ?? null;
        const activeFieldDays = asInt(row.active_field_days, "activeFieldDays");
        const doctorsMet = asInt(row.doctors_met, "doctorsMet");
        return {
          period: query.period,
          monthYear,
          target: set
            ? {
                monthYear: set.month_year,
                pobTarget: asMoney(set.pob_target, "pobTarget"),
                doctorCallTarget: asInt(set.doctor_call_target, "doctorCallTarget"),
                chemistCallTarget: asInt(set.chemist_call_target, "chemistCallTarget"),
                setByName: set.set_by_name.trim(),
              }
            : null,
          metrics: {
            doctorsMet,
            doctorsPlanned: asInt(row.doctors_planned, "doctorsPlanned"),
            chemistsMet: asInt(row.chemists_met, "chemistsMet"),
            chemistsPlanned: asInt(row.chemists_planned, "chemistsPlanned"),
            coreDoctorsMet: asInt(row.core_doctors_met, "coreDoctorsMet"),
            coreDoctorsTotal: asInt(row.core_doctors_total, "coreDoctorsTotal"),
            totalPob: asMoney(row.total_pob, "totalPob"),
            activeFieldDays,
            avgDoctorCallsPerDay: activeFieldDays === 0 ? 0 : asMoney(row.avg_doctor_calls_per_day, "avgDoctorCallsPerDay"),
            samplesDistributed: asInt(row.samples_distributed, "samplesDistributed"),
          },
          territoryBreakdown: asArray(row.territory_breakdown, "territoryBreakdown").map((item) => {
            const territory = item as {
              territoryId: string;
              territoryName: string;
              doctorsMet: unknown;
              chemistsMet: unknown;
              totalPob: unknown;
            };
            return {
              territoryId: territory.territoryId,
              territoryName: territory.territoryName,
              doctorsMet: asInt(territory.doctorsMet, "territory.doctorsMet"),
              chemistsMet: asInt(territory.chemistsMet, "territory.chemistsMet"),
              totalPob: asMoney(territory.totalPob, "territory.totalPob"),
            };
          }),
          comparison,
        };
      });
      res.status(200).json(
        compare
          ? requireContract(MrPerformanceResponseSchema.safeParse(body), "performance")
          : requireContract(MrPerformanceUncomparedResponseSchema.safeParse(body), "performance"),
      );
    } catch (err) {
      throw translateDbError(err);
    }
  };

  const getPlanner: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(MrPlannerQuerySchema, req.query);

    try {
      const body = await sessions.withSession(userId, role, async (client) => {
        const { rows } = await client.query<PlannerRow>(PLANNER_SQL, [userId, query.from, query.to]);
        return {
          from: query.from,
          to: query.to,
          routes: rows.map((row) => ({
            date: row.plan_date,
            routeId: row.route_id,
            territoryId: row.territory_id,
            territoryName: row.territory_name,
            status: row.status,
            isJointVisitDay: asBool(row.is_joint_visit_day, "isJointVisitDay"),
            doctorCount: asInt(row.doctor_count, "doctorCount"),
            coreDoctorCount: asInt(row.core_doctor_count, "coreDoctorCount"),
            chemistCount: asInt(row.chemist_count, "chemistCount"),
            doctors: asArray(row.doctors, "doctors").map((item) => {
              const doctor = item as { id: string; name: string; clinicName: string | null; isCore: unknown; tier: string | null };
              return {
                id: doctor.id,
                name: doctor.name,
                clinicName: doctor.clinicName,
                isCore: asBool(doctor.isCore, "isCore"),
                tier: doctor.tier,
              };
            }),
            chemists: asArray(row.chemists, "chemists"),
          })),
        };
      });
      res.status(200).json(requireContract(MrPlannerResponseSchema.safeParse(body), "planner"));
    } catch (err) {
      throw translateDbError(err);
    }
  };

  const upsertTarget: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const body = parseInput(UpsertMrMonthlyTargetRequestSchema, req.body);
    const currentMonth = istToday().slice(0, 7);
    const nextMonth = shiftMonthYear(currentMonth, 1);
    if (body.monthYear !== currentMonth && body.monthYear !== nextMonth) {
      throw new HttpError(400, "TARGET_MONTH_NOT_EDITABLE", {
        message: "Targets can only be set or edited for the current or next month.",
        editable_months: [currentMonth, nextMonth],
      });
    }
    const pobTarget = Math.round(body.pobTarget * 100) / 100;

    try {
      const saved = await sessions.withSession(userId, role, async (client) => {
        const eligible = await client.query(TARGET_MR_ELIGIBLE_SQL, [body.mrUserId]);
        if (eligible.rows.length === 0) throw new HttpError(403, "FORBIDDEN");

        const inserted = await client.query<SavedTargetRow>(INSERT_TARGET_SQL, [
          body.mrUserId,
          body.monthYear,
          pobTarget,
          body.doctorCallTarget ?? 0,
          body.chemistCallTarget ?? 0,
          userId,
        ]);
        if (inserted.rows[0]) return { target: savedTargetDto(inserted.rows[0]) };

        const { rows: locked } = await client.query<SavedTargetRow>(LOCK_TARGET_SQL, [body.mrUserId, body.monthYear]);
        const existing = locked[0];
        if (!existing) throw new HttpError(403, "FORBIDDEN");
        const current = savedTargetDto(existing);
        const next = {
          pobTarget,
          doctorCallTarget: body.doctorCallTarget ?? current.doctorCallTarget,
          chemistCallTarget: body.chemistCallTarget ?? current.chemistCallTarget,
        };
        const unchanged =
          Math.round(next.pobTarget * 100) === Math.round(current.pobTarget * 100) &&
          next.doctorCallTarget === current.doctorCallTarget &&
          next.chemistCallTarget === current.chemistCallTarget;
        if (unchanged) return { target: current };

        const { rows: edited } = await client.query<SavedTargetRow>(EDIT_TARGET_SQL, [
          body.mrUserId,
          body.monthYear,
          next.pobTarget,
          next.doctorCallTarget,
          next.chemistCallTarget,
          userId,
          MAX_MR_TARGET_EDITS,
        ]);
        if (!edited[0]) {
          throw new HttpError(409, "TARGET_EDIT_LIMIT_REACHED", {
            message: `Monthly target can only be edited up to ${MAX_MR_TARGET_EDITS} times.`,
            max_edits: MAX_MR_TARGET_EDITS,
          });
        }
        return { target: savedTargetDto(edited[0]) };
      });
      res.status(200).json(requireContract(UpsertMrMonthlyTargetResponseSchema.safeParse(saved), "target"));
    } catch (err) {
      throw translateDbError(err);
    }
  };

  return [
    { method: "get", path: "/api/me/performance", access: { kind: "protected", roles: MR_ONLY }, handlers: [getPerformance] },
    { method: "get", path: "/api/me/planner", access: { kind: "protected", roles: MR_ONLY }, handlers: [getPlanner] },
    { method: "put", path: "/api/asm/targets", access: { kind: "protected", roles: TARGET_WRITERS }, handlers: [upsertTarget] },
  ];
}
