import {
  formatChemistAuditSummary,
  formatCoreVisitSummary,
  formatProfilingSummary,
  type DeviationStatus,
  type EodBagRollup,
  type EodChemistAudit,
  type EodAutoDivertReasonCode,
  type EodDayHeader,
  type EodDetail,
  type EodDivertedStop,
  type EodDoctorVisit,
  type EodRouteStatus,
  type SummaryOptions,
  type VisitSubmissionStatus,
} from "@dravya/shared";
import type { DbClient } from "../db/types.ts";
import {
  chemistSummaryInput,
  doctorSummaryInput,
  isoOf,
  outcomeOf,
  samplesOf,
  type ChemistSummaryRow,
  type DoctorSummaryRow,
} from "./visit-summary-rows.ts";

/**
 * Single-day, single-MR EOD detail for GET /api/reports/mr-summary. Every query runs under the caller's RLS, so a
 * manager sees exactly what their subtree scope allows. Lists are bounded by one route day's closing records.
 *
 *   viewer "MR"       2nd-person summaries; V1–V9 answers are never queried, so `profiling_summary` is absent.
 *   viewer "MANAGER"  3rd-person summaries named after the MR, plus `profiling_summary` per doctor visit.
 */
export type EodViewer = { kind: "MR" } | { kind: "MANAGER"; mrName: string };

const CLOSED_STATUSES = ["ON_SITE", "SUBMITTED_VIA_WATERMARK", "DID_NOT_MEET"];

/** An ad-hoc visit invalidated at the 9:30 PM IST cutoff is never part of the day (visit cards, KPIs or Areas). */
const VALID_VISIT = "v.deviation_status IS DISTINCT FROM 'INVALIDATED'";
/**
 * A REJECTED ad-hoc visit stays on the day's cards, but neither its POB (bag totals) nor its met count (`day_kpis`)
 * reaches the day (Rule A; team-summary and the MR profile mirror this).
 */
const COUNTS_POB = "(v.deviation_status IS DISTINCT FROM 'REJECTED') AS counts_pob";
const AD_HOC_COLUMNS = "v.deviation_status::text AS deviation_status, coalesce(rps.origin = 'MR_AD_HOC', false) AS is_ad_hoc";

type RouteRow = {
  id: string;
  route_started_at: Date | string | null;
  route_ended_at: Date | string | null;
  eod_note: string | null;
  auto_closed: boolean;
};

type VisitBase = {
  visit_id: string;
  visit_status: VisitSubmissionStatus;
  occurred_at: Date | string;
  micro_area_name: string | null;
  counts_pob: boolean;
  deviation_status: DeviationStatus | null;
  is_ad_hoc: boolean;
};
type DoctorVisitRow = VisitBase &
  DoctorSummaryRow & { visit_log_id: string | null; doctor_id: string; doctor_name: string | null; visit_stage: number | null; private_note: string | null };
type ChemistAuditRow = VisitBase &
  ChemistSummaryRow & { audit_id: string | null; chemist_id: string; chemist_name: string | null; pob_amount_inr: number | null };
type AnswerRow = { visit_log_id: string; question_code: string; option_code: string; other_text: string | null };
type DivertedStopRow = {
  target_id: string;
  visit_id: string | null;
  entity_type: EodDivertedStop["entity_type"];
  entity_id: string;
  entity_name: string | null;
  micro_area_name: string | null;
  status: EodDivertedStop["status"];
  divert_reason: string | null;
  occurred_at: Date | string | null;
};

function routeStatusOf(route: RouteRow | undefined): EodRouteStatus {
  if (!route) return "NO_ROUTE";
  if (route.route_ended_at) return route.auto_closed ? "AUTO_CLOSED" : "COMPLETED";
  return route.route_started_at ? "IN_PROGRESS" : "NOT_STARTED";
}

/**
 * Areas the day touched: those of the published route's planned (non ad-hoc) stops, plus those of every visit the
 * EOD lists below (same date, closed statuses and validity filter), so a valid ad-hoc visit in another of the MR's
 * Areas is named and an invalidated one is not.
 */
const DAY_AREAS_SQL = `
  SELECT DISTINCT a.name
  FROM (
    SELECT coalesce(d.micro_area_id, c.micro_area_id) AS micro_area_id
    FROM public.route_plans AS p
    JOIN public.route_plan_stops AS s ON s.route_plan_id = p.id
    JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
    LEFT JOIN public.doctors AS d ON d.id = t.doctor_id
    LEFT JOIN public.chemists AS c ON c.id = t.chemist_id
    WHERE p.mr_user_id = $1::uuid AND p.plan_date = $2::date AND p.status = 'PUBLISHED' AND s.origin <> 'MR_AD_HOC'
    UNION
    SELECT coalesce(d.micro_area_id, c.micro_area_id)
    FROM public.visits AS v
    JOIN public.route_plans AS rp ON rp.id = v.route_plan_id
    LEFT JOIN public.doctors AS d ON d.id = v.doctor_id
    LEFT JOIN public.chemists AS c ON c.id = v.chemist_id
    WHERE rp.mr_user_id = $1::uuid AND rp.plan_date = $2::date
      AND v.status::text = ANY($3::text[]) AND ${VALID_VISIT}
  ) AS src
  JOIN public.micro_areas AS m ON m.id = src.micro_area_id
  JOIN public.areas AS a ON a.id = m.area_id
  ORDER BY a.name`;

async function dayHeaderOf(client: DbClient, mrId: string, planDate: string): Promise<EodDayHeader> {
  const { rows } = await client.query<RouteRow>(
    `SELECT p.id, p.route_started_at, p.route_ended_at, p.eod_note,
            (p.route_ended_at IS NOT NULL AND p.eod_note IS NULL
             AND p.route_ended_at >= ((p.plan_date + time '23:30') AT TIME ZONE 'Asia/Kolkata')) AS auto_closed
     FROM public.route_plans AS p
     WHERE p.mr_user_id = $1::uuid AND p.plan_date = $2::date AND p.status = 'PUBLISHED'`,
    [mrId, planDate],
  );
  const route = rows[0];
  const { rows: areas } = await client.query<{ name: string }>(DAY_AREAS_SQL, [mrId, planDate, CLOSED_STATUSES]);
  let areaNames = areas.map((a) => a.name);
  if (areaNames.length === 0) {
    const { rows: current } = await client.query<{ name: string }>(
      `SELECT DISTINCT a.name
       FROM public.area_assignments AS aa JOIN public.areas AS a ON a.id = aa.area_id
       WHERE aa.mr_user_id = $1::uuid AND aa.unassigned_at IS NULL
       ORDER BY a.name`,
      [mrId],
    );
    areaNames = current.map((a) => a.name);
  }
  return {
    date: planDate,
    area_names: areaNames,
    route_plan_id: route?.id ?? null,
    route_status: routeStatusOf(route),
    started_at: route?.route_started_at ? isoOf(route.route_started_at) : null,
    ended_at: route?.route_ended_at ? isoOf(route.route_ended_at) : null,
    eod_note: route?.eod_note ?? null,
  };
}

const DOCTOR_VISITS_SQL = `
  SELECT v.id AS visit_id, l.id AS visit_log_id, v.doctor_id, d.full_name AS doctor_name, m.name AS micro_area_name,
         v.status::text AS visit_status, v.occurred_at, l.visit_stage,
         l.did_not_meet_reason_code AS dnm_reason_code,
         CASE WHEN l.did_not_meet_reason_code IS NOT NULL THEN l.did_not_meet_note ELSE v.did_not_meet_reason END AS dnm_reason,
         l.time_spent, l.evidence_ladder AS doctor_action,
         coalesce((
           SELECT jsonb_agg(p.name ORDER BY e.ord)
           FROM jsonb_array_elements_text(l.products_detailed_ids) WITH ORDINALITY AS e(product_id, ord)
           JOIN public.products AS p ON p.id::text = e.product_id
         ), '[]'::jsonb) AS products_discussed,
         coalesce((
           SELECT jsonb_agg(jsonb_build_object('product_id', p.id, 'product_name', p.name, 'units', (e.item ->> 'units')::int) ORDER BY e.ord)
           FROM jsonb_array_elements(l.samples_given) WITH ORDINALITY AS e(item, ord)
           JOIN public.products AS p ON p.id::text = e.item ->> 'productId'
         ), '[]'::jsonb) AS samples,
         l.dispensing_pob_amount_inr AS pob_amount_inr, l.next_step_agreed AS next_step, l.private_note, ${COUNTS_POB},
         ${AD_HOC_COLUMNS}
  FROM public.visits AS v
  JOIN public.route_plans AS rp ON rp.id = v.route_plan_id
  LEFT JOIN public.route_plan_stops AS rps ON rps.id = v.route_plan_stop_id
  LEFT JOIN LATERAL (
    SELECT x.id, x.visit_stage, x.did_not_meet_reason_code, x.did_not_meet_note, x.time_spent, x.evidence_ladder,
           x.products_detailed_ids, x.samples_given, x.dispensing_pob_amount_inr, x.next_step_agreed, x.private_note
    FROM public.doctor_visit_logs AS x
    WHERE x.route_target_id = v.route_stop_target_id AND x.doctor_id = v.doctor_id
    ORDER BY x.created_at DESC, x.id DESC
    LIMIT 1
  ) AS l ON true
  LEFT JOIN public.doctors AS d ON d.id = v.doctor_id
  LEFT JOIN public.micro_areas AS m ON m.id = d.micro_area_id
  WHERE rp.mr_user_id = $1::uuid AND rp.plan_date = $2::date AND v.doctor_id IS NOT NULL
    AND v.status::text = ANY($3::text[]) AND ${VALID_VISIT}
  ORDER BY v.occurred_at ASC, v.id ASC`;

const CHEMIST_AUDITS_SQL = `
  SELECT v.id AS visit_id, a.id AS audit_id, v.chemist_id, c.name AS chemist_name, m.name AS micro_area_name,
         v.status::text AS visit_status, v.occurred_at,
         a.did_not_meet_reason_code AS dnm_reason_code,
         CASE WHEN a.did_not_meet_reason_code IS NOT NULL THEN a.did_not_meet_note ELSE v.did_not_meet_reason END AS dnm_reason,
         a.pob_amount_inr, ${COUNTS_POB}, ${AD_HOC_COLUMNS},
         coalesce((
           SELECT jsonb_agg(jsonb_build_object('product_name', p.name, 'status', s.status, 'shelf_units', s.shelf_units) ORDER BY p.name, p.id)
           FROM public.chemist_shelf_stocks AS s JOIN public.products AS p ON p.id = s.product_id
           WHERE s.chemist_audit_id = a.id
         ), '[]'::jsonb) AS shelf_stocks,
         coalesce((
           SELECT jsonb_agg(jsonb_build_object('doctor_name', rd.full_name, 'writes_dravya', r.writes_dravya) ORDER BY rd.full_name, r.doctor_id)
           FROM public.chemist_doctor_rcpa AS r LEFT JOIN public.doctors AS rd ON rd.id = r.doctor_id
           WHERE r.chemist_audit_id = a.id
         ), '[]'::jsonb) AS rcpa
  FROM public.visits AS v
  JOIN public.route_plans AS rp ON rp.id = v.route_plan_id
  LEFT JOIN public.route_plan_stops AS rps ON rps.id = v.route_plan_stop_id
  LEFT JOIN LATERAL (
    SELECT x.id, x.did_not_meet_reason_code, x.did_not_meet_note, x.pob_amount_inr
    FROM public.chemist_visit_audits AS x
    WHERE x.route_target_id = v.route_stop_target_id AND x.chemist_id = v.chemist_id
    ORDER BY x.created_at DESC, x.id DESC
    LIMIT 1
  ) AS a ON true
  LEFT JOIN public.chemists AS c ON c.id = v.chemist_id
  LEFT JOIN public.micro_areas AS m ON m.id = c.micro_area_id
  WHERE rp.mr_user_id = $1::uuid AND rp.plan_date = $2::date AND v.chemist_id IS NOT NULL
    AND v.status::text = ANY($3::text[]) AND ${VALID_VISIT}
  ORDER BY v.occurred_at ASC, v.id ASC`;

/**
 * The route day's planned (non ad-hoc) targets closed as MR_DIVERTED or EOD_AUTO_DIVERT: exactly the targets behind the
 * `mr_diverted` / `eod_auto_divert` KPI counts. The visit row is joined only when it records that same outcome (the
 * 11:30 PM IST auto-close writes none, so its `finished_at` is the time). No GPS or form columns are read.
 */
const DIVERTED_STOPS_SQL = `
  SELECT t.id AS target_id, v.id AS visit_id, t.target_type::text AS entity_type, coalesce(t.doctor_id, t.chemist_id) AS entity_id,
         coalesce(d.full_name, c.name) AS entity_name, m.name AS micro_area_name, t.status::text AS status,
         v.divert_reason, coalesce(v.occurred_at, t.finished_at) AS occurred_at
  FROM public.route_plans AS p
  JOIN public.route_plan_stops AS s ON s.route_plan_id = p.id
  JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
  LEFT JOIN public.visits AS v ON v.route_stop_target_id = t.id AND v.status = t.status
  LEFT JOIN public.doctors AS d ON d.id = t.doctor_id
  LEFT JOIN public.chemists AS c ON c.id = t.chemist_id
  LEFT JOIN public.micro_areas AS m ON m.id = coalesce(d.micro_area_id, c.micro_area_id)
  WHERE p.mr_user_id = $1::uuid AND p.plan_date = $2::date AND p.status = 'PUBLISHED'
    AND s.origin <> 'MR_AD_HOC' AND t.status::text IN ('MR_DIVERTED', 'EOD_AUTO_DIVERT')
  ORDER BY (t.status::text = 'EOD_AUTO_DIVERT') ASC,
           CASE WHEN t.status::text = 'MR_DIVERTED' THEN coalesce(v.occurred_at, t.finished_at) END ASC NULLS LAST,
           s.sequence ASC, coalesce(d.full_name, c.name) ASC NULLS LAST, t.id ASC`;

async function divertedStopsOf(client: DbClient, mrId: string, planDate: string, routeStatus: EodRouteStatus): Promise<EodDivertedStop[]> {
  const { rows } = await client.query<DivertedStopRow>(DIVERTED_STOPS_SQL, [mrId, planDate]);
  const autoCode: EodAutoDivertReasonCode = routeStatus === "AUTO_CLOSED" ? "ROUTE_AUTO_CLOSED" : "ROUTE_ENDED";
  return rows.map((row) => ({
    target_id: row.target_id,
    visit_id: row.visit_id,
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    entity_name: row.entity_name,
    micro_area_name: row.micro_area_name,
    status: row.status,
    reason_code: row.status === "EOD_AUTO_DIVERT" ? autoCode : null,
    reason: row.status === "MR_DIVERTED" ? row.divert_reason?.trim() || null : null,
    occurred_at: row.occurred_at === null ? null : isoOf(row.occurred_at),
  }));
}

/** Samples summed per product (sorted by name, then id) and the day's POB rupees, over met visits only (POB skips REJECTED ad-hoc). */
function bagRollupOf(doctorRows: readonly DoctorVisitRow[], chemistRows: readonly ChemistAuditRow[]): EodBagRollup {
  const samples = new Map<string, { product_id: string; product_name: string; total_units: number }>();
  let doctorInr = 0;
  for (const row of doctorRows) {
    if (outcomeOf(row.visit_status) !== "MET") continue;
    if (row.counts_pob) doctorInr += Number(row.pob_amount_inr ?? 0);
    for (const s of samplesOf(row.samples)) {
      const entry = samples.get(s.product_id) ?? { product_id: s.product_id, product_name: s.product_name, total_units: 0 };
      entry.total_units += s.units;
      samples.set(s.product_id, entry);
    }
  }
  const chemistInr = chemistRows
    .filter((row) => outcomeOf(row.visit_status) === "MET" && row.counts_pob)
    .reduce((sum, row) => sum + Number(row.pob_amount_inr ?? 0), 0);
  return {
    samples: [...samples.values()].sort((a, b) => a.product_name.localeCompare(b.product_name) || a.product_id.localeCompare(b.product_id)),
    pob: { doctor_total_inr: doctorInr, chemist_total_inr: chemistInr },
  };
}

async function profilingAnswersOf(client: DbClient, logIds: readonly string[]): Promise<Map<string, AnswerRow[]>> {
  const byLog = new Map<string, AnswerRow[]>();
  if (logIds.length === 0) return byLog;
  const { rows } = await client.query<AnswerRow>(
    `SELECT a.visit_log_id, a.question_code, a.option_code, a.other_text
     FROM public.doctor_visit_answers AS a
     WHERE a.visit_log_id = ANY($1::uuid[])`,
    [logIds],
  );
  for (const row of rows) byLog.set(row.visit_log_id, [...(byLog.get(row.visit_log_id) ?? []), row]);
  return byLog;
}

export async function eodDetailOf(client: DbClient, input: { mrId: string; planDate: string; viewer: EodViewer }): Promise<EodDetail> {
  const { mrId, planDate, viewer } = input;
  const options: SummaryOptions = viewer.kind === "MR" ? { perspective: "MR" } : { perspective: "MANAGER", mrName: viewer.mrName };

  const dayHeader = await dayHeaderOf(client, mrId, planDate);
  const { rows: doctorRows } = await client.query<DoctorVisitRow>(DOCTOR_VISITS_SQL, [mrId, planDate, CLOSED_STATUSES]);
  const { rows: chemistRows } = await client.query<ChemistAuditRow>(CHEMIST_AUDITS_SQL, [mrId, planDate, CLOSED_STATUSES]);

  const answers =
    viewer.kind === "MANAGER"
      ? await profilingAnswersOf(client, doctorRows.flatMap((row) => (row.visit_log_id && outcomeOf(row.visit_status) === "MET" ? [row.visit_log_id] : [])))
      : null;

  const doctorVisits = doctorRows.map((row): EodDoctorVisit => {
    const outcome = outcomeOf(row.visit_status);
    const visit: EodDoctorVisit = {
      visit_id: row.visit_id,
      visit_log_id: row.visit_log_id,
      doctor_id: row.doctor_id,
      doctor_name: row.doctor_name,
      micro_area_name: row.micro_area_name,
      outcome,
      visit_status: row.visit_status,
      occurred_at: isoOf(row.occurred_at),
      core_summary: formatCoreVisitSummary(doctorSummaryInput(row, row.doctor_name), options),
      private_note: row.private_note,
      is_ad_hoc: row.is_ad_hoc,
      deviation_status: row.deviation_status,
    };
    if (answers === null) return visit;
    const logAnswers = row.visit_log_id && outcome === "MET" ? (answers.get(row.visit_log_id) ?? []) : [];
    const profiling = formatProfilingSummary({
      visitStage: Number(row.visit_stage ?? 0),
      answers: logAnswers.map((a) => ({ questionCode: a.question_code, optionCode: a.option_code, otherText: a.other_text })),
    });
    return { ...visit, profiling_summary: profiling };
  });

  const chemistAudits = chemistRows.map(
    (row): EodChemistAudit => ({
      visit_id: row.visit_id,
      audit_id: row.audit_id,
      chemist_id: row.chemist_id,
      chemist_name: row.chemist_name,
      micro_area_name: row.micro_area_name,
      outcome: outcomeOf(row.visit_status),
      visit_status: row.visit_status,
      occurred_at: isoOf(row.occurred_at),
      audit_summary: formatChemistAuditSummary(chemistSummaryInput(row, row.chemist_name), options),
      is_ad_hoc: row.is_ad_hoc,
      deviation_status: row.deviation_status,
    }),
  );

  const metCount = (rows: readonly VisitBase[]) => rows.filter((row) => outcomeOf(row.visit_status) === "MET" && row.counts_pob).length;
  return {
    day_header: dayHeader,
    day_kpis: {
      doctors_met: metCount(doctorRows),
      doctors_did_not_meet: doctorVisits.filter((v) => v.outcome === "DID_NOT_MEET").length,
      chemists_audited: metCount(chemistRows),
      chemists_did_not_meet: chemistAudits.filter((a) => a.outcome === "DID_NOT_MEET").length,
    },
    bag_rollup: bagRollupOf(doctorRows, chemistRows),
    doctor_visits: doctorVisits,
    chemist_audits: chemistAudits,
    diverted_stops: await divertedStopsOf(client, mrId, planDate, dayHeader.route_status),
  };
}
