import {
  contradictionRuleOf,
  KPI_COUNT_KEYS,
  MonthlyEntityAdditionsQuerySchema,
  MrSummaryQuerySchema,
  SOFT_NUDGE_CODES,
  TeamSummaryQuerySchema,
  type ChemistLifecycleCounts,
  type CoachingNote,
  type KpiCounts,
  type MrSummaryResponse,
  type Role,
  type TeamSummaryResponse,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import type { DbClient } from "../db/types.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { eodDetailOf } from "./eod-detail.ts";
import { isoOf } from "./visit-summary-rows.ts";
import { personOf, uuidCursor, type PersonDto } from "./territory-common.ts";

export type ReportDeps = { sessions: Sessions };

const REPORT_READERS: readonly Role[] = ["SENIOR_MANAGER", "CEO"];
const TEAM_REPORT_READERS: readonly Role[] = ["ASM", "RBM", "SENIOR_MANAGER", "CEO"];
/** SOFT_NUDGE coaching notes are for line managers only: never an MR (not even about their own visits), never the CEO. */
const COACHING_NOTE_READERS: readonly Role[] = ["ASM", "RBM", "SENIOR_MANAGER"];

/** Per-ASM rollup rows are naturally bounded by the number of ASMs; the cap only guards a runaway scope. */
const MAX_ASM_ROWS = 200;

/** Today's date in Asia/Kolkata as `YYYY-MM-DD`. */
export function istToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/**
 * Omitted bounds fall back to the other bound, and to today (IST) when both are omitted. The result is always
 * a valid range, so the schema's order / length checks (which only see supplied values) still hold.
 */
export function resolveReportRange(query: { from?: string | undefined; to?: string | undefined }): { from: string; to: string } {
  const today = istToday();
  return { from: query.from ?? query.to ?? today, to: query.to ?? query.from ?? today };
}

/**
 * KPI inputs: one row per route target of a PUBLISHED route plan in the period, evaluated over exactly what RLS
 * lets the session read. `mrs` (defined by each report) is the MR scope; $2 / $3 are the inclusive route dates.
 *
 *   planned     ASM-planned / ASM mid-day targets (a MR ad-hoc stop is a deviation, never "planned")
 *   warn        met visit (ON_SITE / SUBMITTED_VIA_WATERMARK) whose Section A has >= 3 of 5 "Did not get answer";
 *               rejected / invalidated ad-hoc visits are excluded
 */
export const targetsSelect = (mrScope: string, from: string, to: string): string => `
    SELECT p.plan_date, p.mr_user_id AS mr_id, s.origin::text AS origin, s.deviation_status::text AS dev, t.status::text AS status,
           t.target_type::text AS target_type,
           (v.id IS NOT NULL
            AND v.status::text IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK')
            AND (v.deviation_status IS NULL OR v.deviation_status::text IN ('APPROVED', 'UNAPPROVED_DEVIATION'))
            AND (SELECT count(*)
                   FROM public.questionnaire_instances AS qi
                   JOIN public.questionnaire_response_items AS ri ON ri.instance_id = qi.id
                  WHERE qi.visit_id = v.id AND ri.selected_value @> '["DID_NOT_GET_ANSWER"]'::jsonb) >= 3) AS warn
    FROM public.route_plans AS p
    JOIN public.route_plan_stops AS s ON s.route_plan_id = p.id
    JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
    LEFT JOIN public.visits AS v ON v.route_stop_target_id = t.id
    WHERE p.status = 'PUBLISHED'
      AND p.plan_date BETWEEN ${from}::date AND ${to}::date
      AND p.mr_user_id IN (${mrScope})`;

const TARGETS_CTE = `
  tgt AS (${targetsSelect("SELECT id FROM mrs", "$2", "$3")}
  )`;
/** Aggregates over `tgt` rows; a LEFT JOIN with no match contributes nothing (NULL never satisfies a FILTER). */
export const KPI_AGGREGATES = `
  count(*) FILTER (WHERE tgt.origin <> 'MR_AD_HOC')::int AS planned,
  count(*) FILTER (WHERE tgt.origin <> 'MR_AD_HOC' AND tgt.status IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK'))::int AS completed,
  count(*) FILTER (WHERE tgt.origin <> 'MR_AD_HOC' AND tgt.status = 'DID_NOT_MEET')::int AS did_not_meet,
  count(*) FILTER (WHERE tgt.origin <> 'MR_AD_HOC' AND tgt.status = 'MR_DIVERTED')::int AS mr_diverted,
  count(*) FILTER (WHERE tgt.origin <> 'MR_AD_HOC' AND tgt.status = 'LEFT_WITHOUT_SUBMIT')::int AS left_without_submit,
  count(*) FILTER (WHERE tgt.origin <> 'MR_AD_HOC' AND tgt.status = 'EOD_AUTO_DIVERT')::int AS eod_auto_divert,
  count(*) FILTER (WHERE tgt.origin <> 'MR_AD_HOC' AND tgt.status = 'PLANNED')::int AS still_planned,
  count(*) FILTER (WHERE tgt.origin = 'MR_AD_HOC' AND tgt.dev = 'APPROVED')::int AS ad_hoc_approved,
  count(*) FILTER (WHERE tgt.origin = 'MR_AD_HOC' AND tgt.dev = 'UNAPPROVED_DEVIATION')::int AS ad_hoc_pending,
  count(*) FILTER (WHERE tgt.origin = 'MR_AD_HOC' AND tgt.dev IN ('REJECTED', 'INVALIDATED'))::int AS ad_hoc_rejected,
  count(*) FILTER (WHERE tgt.warn)::int AS unanswered_warnings`;

/** `coalesce(sum(<alias>.<key>), 0)::int` for every KPI key: rolls per-MR rows up into ASM rows and totals. */
const rollupOf = (alias: string) => KPI_COUNT_KEYS.map((key) => `coalesce(sum(${alias}.${key}), 0)::int AS ${key}`).join(", ");
const zeroKpi = (): KpiCounts => Object.fromEntries(KPI_COUNT_KEYS.map((key) => [key, 0])) as KpiCounts;
const kpiOf = (row: Record<string, unknown>): KpiCounts =>
  Object.fromEntries(KPI_COUNT_KEYS.map((key) => [key, Number(row[key] ?? 0)])) as KpiCounts;
const addKpi = (a: KpiCounts, b: KpiCounts): KpiCounts =>
  Object.fromEntries(KPI_COUNT_KEYS.map((key) => [key, a[key] + b[key]])) as KpiCounts;

/** `completed` (same filter as KPI_AGGREGATES) split by target type, so doctors_met + chemists_met = completed. */
const MET_MIX_AGGREGATES = `
  count(*) FILTER (WHERE tgt.origin <> 'MR_AD_HOC' AND tgt.status IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK') AND tgt.target_type = 'DOCTOR')::int AS doctors_met,
  count(*) FILTER (WHERE tgt.origin <> 'MR_AD_HOC' AND tgt.status IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK') AND tgt.target_type = 'CHEMIST')::int AS chemists_met`;

/** Rolls per-MR met mix + POB up into ASM rows and totals; POB rupees stay bigint so month sums never overflow int. */
const MIX_POB_ROLLUP = `
  coalesce(sum(pm.doctors_met), 0)::int AS doctors_met,
  coalesce(sum(pm.chemists_met), 0)::int AS chemists_met,
  coalesce(sum(pm.pob_total_inr), 0)::bigint AS pob_total_inr,
  coalesce(sum(pm.pob_orders_count), 0)::int AS pob_orders_count`;

type KpiRow = Record<keyof KpiCounts, number>;
type PersonRow = { id: string; full_name: string; employee_code: string | null };
type ChemistRow = { new_chemists: number; existing_chemists: number; converted_in_period: number };
/** `pob_total_inr` is a bigint, which the driver may hand back as a string or a bigint. */
type MixPobRow = { doctors_met: number; chemists_met: number; pob_total_inr: number | string | bigint; pob_orders_count: number };

/**
 * Rule A visits: met (ON_SITE / SUBMITTED_VIA_WATERMARK), non-INVALIDATED / non-REJECTED visits of the route days in
 * range (one per route target), each priced by the latest doctor log / chemist audit of its route target. Mirrors
 * eod-detail.ts exactly, so team-summary, the MR profile and the EOD bag agree to the rupee.
 */
export const ruleAVisitsSelect = (mrScope: string, from: string, to: string): string => `
    SELECT rp.mr_user_id AS mr_id, v.target_type::text AS target_type, coalesce(dl.amount, 0) + coalesce(ca.amount, 0) AS amount
    FROM public.visits AS v
    JOIN public.route_plans AS rp ON rp.id = v.route_plan_id
    LEFT JOIN LATERAL (
      SELECT x.dispensing_pob_amount_inr AS amount
      FROM public.doctor_visit_logs AS x
      WHERE x.route_target_id = v.route_stop_target_id AND x.doctor_id = v.doctor_id
      ORDER BY x.created_at DESC, x.id DESC
      LIMIT 1
    ) AS dl ON true
    LEFT JOIN LATERAL (
      SELECT x.pob_amount_inr AS amount
      FROM public.chemist_visit_audits AS x
      WHERE x.route_target_id = v.route_stop_target_id AND x.chemist_id = v.chemist_id
      ORDER BY x.created_at DESC, x.id DESC
      LIMIT 1
    ) AS ca ON true
    WHERE rp.mr_user_id IN (${mrScope})
      AND rp.plan_date BETWEEN ${from}::date AND ${to}::date
      AND (v.doctor_id IS NOT NULL OR v.chemist_id IS NOT NULL)
      AND v.status::text IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK')
      AND v.deviation_status IS DISTINCT FROM 'INVALIDATED'
      AND v.deviation_status IS DISTINCT FROM 'REJECTED'`;

/** Per-MR KPI + met mix + POB (Rule A visits) + chemist lifecycle; used as a CTE (`per_mr`) by the team report. */
const PER_MR_CTE = `
  kpi AS (
    SELECT tgt.mr_id, ${KPI_AGGREGATES}, ${MET_MIX_AGGREGATES} FROM tgt GROUP BY tgt.mr_id
  ),
  pob_visits AS (${ruleAVisitsSelect("SELECT id FROM mrs", "$2", "$3")}
  ),
  pob AS (
    SELECT pv.mr_id, sum(pv.amount)::bigint AS pob_total_inr, count(*) FILTER (WHERE pv.amount > 0)::int AS pob_orders_count
    FROM pob_visits AS pv
    GROUP BY pv.mr_id
  ),
  areas_n AS (
    SELECT aa.mr_user_id AS mr_id, count(*)::int AS n
    FROM public.area_assignments AS aa
    WHERE aa.unassigned_at IS NULL AND aa.mr_user_id IN (SELECT id FROM mrs)
    GROUP BY aa.mr_user_id
  ),
  chem AS (
    -- Territory-based: approved chemists inside the Areas the MR currently holds.
    SELECT aa.mr_user_id AS mr_id,
           count(*) FILTER (WHERE c.customer_status = 'NEW')::int AS new_chemists,
           count(*) FILTER (WHERE c.customer_status = 'EXISTING')::int AS existing_chemists,
           count(*) FILTER (WHERE (c.converted_to_existing_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $2::date AND $3::date)::int AS converted_in_period
    FROM public.area_assignments AS aa
    JOIN public.micro_areas AS m ON m.area_id = aa.area_id
    JOIN public.chemists AS c ON c.micro_area_id = m.id
    WHERE aa.unassigned_at IS NULL
      AND aa.mr_user_id IN (SELECT id FROM mrs)
      AND c.status::text IN ('ACTIVE', 'INACTIVE')
    GROUP BY aa.mr_user_id
  ),
  per_mr AS (
    SELECT m.id, m.full_name, m.employee_code, m.manager_id, coalesce(an.n, 0) AS area_count,
           ${KPI_COUNT_KEYS.map((key) => `coalesce(kpi.${key}, 0) AS ${key}`).join(", ")},
           coalesce(kpi.doctors_met, 0) AS doctors_met,
           coalesce(kpi.chemists_met, 0) AS chemists_met,
           coalesce(pob.pob_total_inr, 0)::bigint AS pob_total_inr,
           coalesce(pob.pob_orders_count, 0) AS pob_orders_count,
           coalesce(chem.new_chemists, 0) AS new_chemists,
           coalesce(chem.existing_chemists, 0) AS existing_chemists,
           coalesce(chem.converted_in_period, 0) AS converted_in_period
    FROM mrs AS m
    LEFT JOIN kpi ON kpi.mr_id = m.id
    LEFT JOIN pob ON pob.mr_id = m.id
    LEFT JOIN areas_n AS an ON an.mr_id = m.id
    LEFT JOIN chem ON chem.mr_id = m.id
  )`;

type CoachingNoteRow = {
  visit_id: string;
  visit_log_id: string;
  doctor_id: string;
  doctor_name: string | null;
  mr_id: string;
  visit_stage: number;
  code: CoachingNote["code"];
  occurred_at: Date;
};

/**
 * One note per (visit, SOFT_NUDGE code) on the MR's met doctor forms of one route day. A day's forms are naturally
 * bounded by its route targets, so the list is not paginated. RLS scopes every table to the caller's subtree.
 */
async function coachingNotesOf(client: DbClient, mrId: string, planDate: string): Promise<CoachingNote[]> {
  const { rows } = await client.query<CoachingNoteRow>(
    `SELECT DISTINCT v.id AS visit_id, l.id AS visit_log_id, l.doctor_id, d.full_name AS doctor_name, l.mr_id, l.visit_stage,
            c.code, coalesce(v.occurred_at, l.form_submitted_at, l.created_at) AS occurred_at
     FROM public.doctor_visit_logs AS l
     JOIN public.route_plans AS p ON p.id = l.route_plan_id
     JOIN public.visits AS v ON v.route_stop_target_id = l.route_target_id
     JOIN public.doctor_visit_answers AS x ON x.visit_log_id = l.id
     CROSS JOIN LATERAL jsonb_array_elements_text(x.conflict_codes) AS c(code)
     LEFT JOIN public.doctors AS d ON d.id = l.doctor_id
     WHERE l.mr_id = $1::uuid AND p.plan_date = $2::date AND c.code = ANY($3::text[])
     ORDER BY occurred_at ASC, visit_log_id ASC, c.code ASC`,
    [mrId, planDate, SOFT_NUDGE_CODES],
  );
  return rows.map((row) => ({
    visit_id: row.visit_id,
    visit_log_id: row.visit_log_id,
    doctor_id: row.doctor_id,
    doctor_name: row.doctor_name,
    mr_id: row.mr_id,
    visit_stage: Number(row.visit_stage),
    code: row.code,
    message: contradictionRuleOf(row.code)?.message ?? "",
    occurred_at: new Date(row.occurred_at).toISOString(),
  }));
}

const chemistsOf = (row: ChemistRow): ChemistLifecycleCounts => ({
  new_chemists: Number(row.new_chemists),
  existing_chemists: Number(row.existing_chemists),
  converted_in_period: Number(row.converted_in_period),
});

const mixPobOf = (row: MixPobRow) => ({
  doctors_met: Number(row.doctors_met ?? 0),
  chemists_met: Number(row.chemists_met ?? 0),
  pob_total_inr: Number(row.pob_total_inr ?? 0),
  pob_orders_count: Number(row.pob_orders_count ?? 0),
});

/** The current calendar month in Asia/Kolkata as `YYYY-MM`. */
export function currentIstMonth(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit" }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}`;
}

/** The month before `now`'s IST month: what the month-end job reports on. */
export function previousIstMonth(now: Date = new Date()): string {
  const [year, month] = currentIstMonth(now).split("-").map(Number) as [number, number];
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
}

/**
 * "Added in month M" = approved in M: the instant the permanent code was stamped, evaluated in
 * Asia/Kolkata so a 00:30 IST approval on the 1st never lands in the previous month.
 * $1 is the first day of the month as text (`YYYY-MM-01`).
 */
const MONTH_BOUNDS = `
  bounds AS (
    SELECT ($1::text)::date::timestamp AT TIME ZONE 'Asia/Kolkata' AS s,
           (($1::text)::date + interval '1 month')::timestamp AT TIME ZONE 'Asia/Kolkata' AS e
  )`;

type ZoneCountRow = {
  region_name: string | null;
  zone_id: string | null;
  zone_name: string | null;
  new_doctors_count: number;
  new_chemists_count: number;
};

export function reportRoutes(deps: ReportDeps): RouteSpec[] {
  const { sessions } = deps;

  const monthlyEntityAdditions: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(MonthlyEntityAdditionsQuerySchema, req.query);
    const month = query.month ?? currentIstMonth();

    const rows = await sessions.withSession(userId, role, async (client) => {
      // RLS decides which Zones / entities the caller can see; counts are computed over exactly those.
      const result = await client.query<ZoneCountRow>(
        `WITH ${MONTH_BOUNDS},
         dc AS (
           SELECT a.zone_id, count(*)::int AS n
           FROM public.doctors AS d
           JOIN public.micro_areas AS m ON m.id = d.micro_area_id
           JOIN public.areas AS a ON a.id = m.area_id, bounds AS b
           WHERE d.status::text IN ('ACTIVE', 'INACTIVE') AND d.approved_at >= b.s AND d.approved_at < b.e
           GROUP BY a.zone_id
         ),
         cc AS (
           SELECT a.zone_id, count(*)::int AS n
           FROM public.chemists AS h
           JOIN public.micro_areas AS m ON m.id = h.micro_area_id
           JOIN public.areas AS a ON a.id = m.area_id, bounds AS b
           WHERE h.status::text IN ('ACTIVE', 'INACTIVE') AND h.approved_at >= b.s AND h.approved_at < b.e
           GROUP BY a.zone_id
         ),
         keys AS (
           SELECT zone_id FROM dc UNION SELECT zone_id FROM cc UNION SELECT id FROM public.zones
         )
         SELECT c.name AS region_name, z.id AS zone_id, z.name AS zone_name,
                coalesce(dc.n, 0) AS new_doctors_count, coalesce(cc.n, 0) AS new_chemists_count
         FROM keys AS k
         LEFT JOIN public.zones AS z ON z.id = k.zone_id
         LEFT JOIN public.cities AS c ON c.id = z.city_id
         LEFT JOIN dc ON dc.zone_id IS NOT DISTINCT FROM k.zone_id
         LEFT JOIN cc ON cc.zone_id IS NOT DISTINCT FROM k.zone_id
         ORDER BY c.name NULLS LAST, z.name NULLS LAST`,
        [`${month}-01`],
      );
      return result.rows;
    });

    const zones = rows.map((row) => ({
      region_name: row.region_name,
      zone_id: row.zone_id,
      // Areas not yet assigned to a Zone are still counted, under an explicit bucket.
      zone_name: row.zone_id ? row.zone_name : "Unassigned Areas",
      new_doctors_count: row.new_doctors_count,
      new_chemists_count: row.new_chemists_count,
    }));
    const totals = zones.reduce(
      (sum, zone) => ({
        new_doctors_count: sum.new_doctors_count + zone.new_doctors_count,
        new_chemists_count: sum.new_chemists_count + zone.new_chemists_count,
      }),
      { new_doctors_count: 0, new_chemists_count: 0 },
    );
    res.status(200).json({ month, zones, totals });
  };

  /**
   * Planned vs. completed KPIs for one MR, or for every MR in the caller's subtree, per route day and in total.
   * `?mrId=` names a single MR: an id outside the caller's subtree is indistinguishable from a missing one (404).
   * One MR on one route day (an MR's own day, or a manager's `?mrId=`) also gets `eod_detail`; an ASM / RBM / Senior
   * Manager asking about one MR for one route day also gets `coaching_notes` (never an MR or the CEO).
   */
  const mrSummary: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(MrSummaryQuerySchema, req.query);
    const range = resolveReportRange(query);

    const body = await sessions.withSession(userId, role, async (client): Promise<MrSummaryResponse> => {
      const scope = `
        mrs AS (
          SELECT u.id FROM public.users AS u
          WHERE u.role = 'MR' AND u.id IN (SELECT app.my_subtree_user_ids()) AND ($1::uuid IS NULL OR u.id = $1::uuid)
        )`;
      let mr: PersonDto | null = null;
      if (query.mrId) {
        const found = await client.query<PersonRow>(
          `SELECT u.id, u.full_name, u.employee_code FROM public.users AS u
           WHERE u.id = $1 AND u.role = 'MR' AND u.id IN (SELECT app.my_subtree_user_ids())`,
          [query.mrId],
        );
        const row = found.rows[0];
        if (!row) throw new HttpError(404, "MR_NOT_FOUND");
        mr = personOf(row.id, row.full_name, row.employee_code);
      }

      const params = [query.mrId ?? null, range.from, range.to];
      const { rows } = await client.query<KpiRow & { date: string }>(
        `WITH ${scope},${TARGETS_CTE},
         days AS (SELECT d::date AS day FROM generate_series($2::date, $3::date, interval '1 day') AS d)
         SELECT to_char(days.day, 'YYYY-MM-DD') AS date, ${KPI_AGGREGATES}
         FROM days LEFT JOIN tgt ON tgt.plan_date = days.day
         GROUP BY days.day
         ORDER BY days.day ASC`,
        params,
      );
      const count = await client.query<{ n: number }>(`WITH ${scope} SELECT count(*)::int AS n FROM mrs`, [query.mrId ?? null]);

      const days = rows.map((row) => ({ date: row.date, ...kpiOf(row) }));
      const singleDay = range.from === range.to;
      const coachingNotes =
        mr !== null && singleDay && COACHING_NOTE_READERS.includes(role) ? await coachingNotesOf(client, mr.id, range.from) : undefined;
      // An MR's own scope is exactly themselves, with or without `?mrId=`; a manager must name one MR.
      const eodMrId = role === "MR" ? userId : mr?.id;
      const eodDetail =
        singleDay && eodMrId !== undefined
          ? await eodDetailOf(client, {
              mrId: eodMrId,
              planDate: range.from,
              viewer: role === "MR" ? { kind: "MR" } : { kind: "MANAGER", mrName: mr?.full_name ?? "The MR" },
            })
          : undefined;
      return {
        from: range.from,
        to: range.to,
        mr,
        mr_count: count.rows[0]?.n ?? 0,
        totals: days.reduce<KpiCounts>((sum, day) => addKpi(sum, kpiOf(day)), zeroKpi()),
        days,
        ...(coachingNotes === undefined ? {} : { coaching_notes: coachingNotes }),
        ...(eodDetail === undefined ? {} : { eod_detail: eodDetail }),
      };
    });
    res.status(200).json(body);
  };

  /**
   * Per-MR (keyset-paginated) and per-ASM KPI rollups plus NEW vs. EXISTING chemist counts and the NEW -> EXISTING
   * conversions stamped inside the period. `totals` and `asms` always cover the whole scope, never just one page.
   */
  const teamSummary: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(TeamSummaryQuerySchema, req.query);
    const range = resolveReportRange(query);
    const cursor = uuidCursor(query.cursor);

    const body = await sessions.withSession(userId, role, async (client): Promise<TeamSummaryResponse> => {
      if (query.asmId) {
        const found = await client.query(
          "SELECT 1 FROM public.users AS u WHERE u.id = $1 AND u.role = 'ASM' AND u.id IN (SELECT app.my_subtree_user_ids())",
          [query.asmId],
        );
        if (found.rows.length === 0) throw new HttpError(404, "ASM_NOT_FOUND");
      }
      const prefix = `
        WITH mrs AS (
          SELECT u.id, u.full_name, u.employee_code, u.manager_id, u.status FROM public.users AS u
          WHERE u.role = 'MR' AND u.id IN (SELECT app.my_subtree_user_ids()) AND ($1::uuid IS NULL OR u.manager_id = $1::uuid)
        ),${TARGETS_CTE},${PER_MR_CTE}`;
      const base = [query.asmId ?? null, range.from, range.to];

      // last_active_at deliberately ignores from / to: it is the MR's most recent sign of life on any day.
      // Computed for the page rows only (two index probes per MR), never for the whole scope.
      // Exited MRs leave the roster only; their logged work stays in `totals` and the ASM rollups.
      const page = await client.query<
        KpiRow & ChemistRow & MixPobRow & PersonRow & { manager_id: string | null; area_count: number; last_active_at: Date | string | null }
      >(
        `${prefix},
         page AS (
           SELECT pm.* FROM per_mr AS pm
           JOIN mrs AS m ON m.id = pm.id
           WHERE m.status <> 'EXITED'
             AND ($4::uuid IS NULL OR (pm.full_name, pm.id) > (SELECT x.full_name, x.id FROM public.users AS x WHERE x.id = $4::uuid))
           ORDER BY pm.full_name ASC, pm.id ASC
           LIMIT $5
         )
         SELECT pg.*,
                greatest(
                  (SELECT lp.occurred_at FROM public.location_pings AS lp WHERE lp.mr_user_id = pg.id AND lp.is_latest = true LIMIT 1),
                  (SELECT coalesce(rp.route_ended_at, rp.route_started_at) FROM public.route_plans AS rp
                    WHERE rp.mr_user_id = pg.id AND rp.route_started_at IS NOT NULL
                    ORDER BY rp.plan_date DESC
                    LIMIT 1)
                ) AS last_active_at
         FROM page AS pg
         ORDER BY pg.full_name ASC, pg.id ASC`,
        [...base, cursor, query.limit + 1],
      );
      const asmRows = await client.query<KpiRow & ChemistRow & MixPobRow & PersonRow & { mr_count: number }>(
        `${prefix}
         SELECT a.id, a.full_name, a.employee_code, count(pm.id)::int AS mr_count, ${rollupOf("pm")}, ${MIX_POB_ROLLUP},
                coalesce(sum(pm.new_chemists), 0)::int AS new_chemists,
                coalesce(sum(pm.existing_chemists), 0)::int AS existing_chemists,
                coalesce(sum(pm.converted_in_period), 0)::int AS converted_in_period
         FROM public.users AS a
         LEFT JOIN per_mr AS pm ON pm.manager_id = a.id
         WHERE a.role = 'ASM' AND a.id IN (SELECT app.my_subtree_user_ids()) AND ($1::uuid IS NULL OR a.id = $1::uuid)
         GROUP BY a.id, a.full_name, a.employee_code
         ORDER BY a.full_name ASC, a.id ASC
         LIMIT ${MAX_ASM_ROWS}`,
        base,
      );
      const totals = await client.query<KpiRow & ChemistRow & MixPobRow>(
        `${prefix}
         SELECT ${rollupOf("pm")}, ${MIX_POB_ROLLUP},
                coalesce(sum(pm.new_chemists), 0)::int AS new_chemists,
                coalesce(sum(pm.existing_chemists), 0)::int AS existing_chemists,
                coalesce(sum(pm.converted_in_period), 0)::int AS converted_in_period
         FROM per_mr AS pm`,
        base,
      );

      const shown = page.rows.slice(0, query.limit);
      const totalRow = totals.rows[0];
      return {
        from: range.from,
        to: range.to,
        totals: {
          kpi: totalRow ? kpiOf(totalRow) : zeroKpi(),
          chemists: totalRow ? chemistsOf(totalRow) : { new_chemists: 0, existing_chemists: 0, converted_in_period: 0 },
          ...(totalRow ? mixPobOf(totalRow) : { doctors_met: 0, chemists_met: 0, pob_total_inr: 0, pob_orders_count: 0 }),
        },
        asms: asmRows.rows.map((row) => ({
          asm: { id: row.id, full_name: row.full_name, employee_code: row.employee_code },
          mr_count: Number(row.mr_count),
          kpi: kpiOf(row),
          chemists: chemistsOf(row),
          ...mixPobOf(row),
        })),
        mrs: shown.map((row) => ({
          mr: { id: row.id, full_name: row.full_name, employee_code: row.employee_code },
          asm_id: row.manager_id,
          assigned_area_count: Number(row.area_count),
          kpi: kpiOf(row),
          chemists: chemistsOf(row),
          ...mixPobOf(row),
          last_active_at: row.last_active_at === null ? null : isoOf(row.last_active_at),
        })),
        next_cursor: page.rows.length > query.limit ? (shown.at(-1)?.id ?? null) : null,
      };
    });
    res.status(200).json(body);
  };

  return [
    {
      method: "get",
      path: "/api/reports/monthly-entity-additions",
      access: { kind: "protected", roles: REPORT_READERS },
      handlers: [monthlyEntityAdditions],
    },
    { method: "get", path: "/api/reports/mr-summary", access: { kind: "protected", roles: ALL_ROLES }, handlers: [mrSummary] },
    { method: "get", path: "/api/reports/team-summary", access: { kind: "protected", roles: TEAM_REPORT_READERS }, handlers: [teamSummary] },
  ];
}

/**
 * Month-end job: one in-app MONTHLY_ENTITY_ADDITIONS notification per active CEO / Senior Manager with
 * the doctor and chemist counts for their scope (CEO: everything; Senior Manager: Regions whose RBM is
 * in their subtree). Idempotent per (user, month), so a retried or double-fired schedule never
 * notifies twice. Schedule it with pg_cron / the platform scheduler after month-end IST, e.g.
 * `notifyMonthlyEntityAdditions(sessions, previousIstMonth())`.
 */
export async function notifyMonthlyEntityAdditions(
  sessions: Sessions,
  month: string = previousIstMonth(),
): Promise<{ month: string; notified: number }> {
  const notified = await sessions.withAdminSession(async (client) => {
    const result = await client.query(
      `WITH ${MONTH_BOUNDS},
       recipients AS (
         SELECT u.id, u.role::text AS role FROM public.users AS u
         WHERE u.status = 'ACTIVE' AND u.role IN ('CEO', 'SENIOR_MANAGER')
       ),
       doc AS (
         SELECT a.city_id FROM public.doctors AS d
         JOIN public.micro_areas AS m ON m.id = d.micro_area_id
         JOIN public.areas AS a ON a.id = m.area_id, bounds AS b
         WHERE d.status::text IN ('ACTIVE', 'INACTIVE') AND d.approved_at >= b.s AND d.approved_at < b.e
       ),
       chem AS (
         SELECT a.city_id FROM public.chemists AS h
         JOIN public.micro_areas AS m ON m.id = h.micro_area_id
         JOIN public.areas AS a ON a.id = m.area_id, bounds AS b
         WHERE h.status::text IN ('ACTIVE', 'INACTIVE') AND h.approved_at >= b.s AND h.approved_at < b.e
       ),
       tally AS (
         SELECT r.id AS user_id,
                (SELECT count(*) FROM doc WHERE r.role = 'CEO' OR EXISTS (
                   SELECT 1 FROM public.region_rbm_assignments AS g
                   JOIN public.user_hierarchy_closure AS uc ON uc.descendant_id = g.rbm_id
                   WHERE g.city_id = doc.city_id AND uc.ancestor_id = r.id))::int AS doctors,
                (SELECT count(*) FROM chem WHERE r.role = 'CEO' OR EXISTS (
                   SELECT 1 FROM public.region_rbm_assignments AS g
                   JOIN public.user_hierarchy_closure AS uc ON uc.descendant_id = g.rbm_id
                   WHERE g.city_id = chem.city_id AND uc.ancestor_id = r.id))::int AS chemists
         FROM recipients AS r
       )
       INSERT INTO public.notifications (user_id, type, title, body, metadata)
       SELECT t.user_id, 'MONTHLY_ENTITY_ADDITIONS',
              'New doctors and chemists in ' || $2::text,
              format('%s new doctors and %s new chemists were approved in %s.', t.doctors, t.chemists, $2::text),
              jsonb_build_object('month', $2::text, 'new_doctors_count', t.doctors, 'new_chemists_count', t.chemists)
       FROM tally AS t
       WHERE NOT EXISTS (
         SELECT 1 FROM public.notifications AS n
         WHERE n.user_id = t.user_id AND n.type = 'MONTHLY_ENTITY_ADDITIONS' AND n.metadata ->> 'month' = $2::text
       )`,
      [`${month}-01`, month],
    );
    return result.rowCount ?? 0;
  });
  return { month, notified };
}
