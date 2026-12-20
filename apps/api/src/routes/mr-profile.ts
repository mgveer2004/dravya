import {
  MAX_MR_TARGET_EDITS,
  MrProfileParamsSchema,
  MrProfileQuerySchema,
  type MrProfileArea,
  type MrProfileResponse,
  type MrProfileTarget,
  type Role,
  type UserStatus,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import type { RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { istToday, ruleAVisitsSelect, targetsSelect } from "./reports.ts";
import { isoOf } from "./visit-summary-rows.ts";

export type MrProfileDeps = { sessions: Sessions };

const PROFILE_READERS: readonly Role[] = ["ASM", "RBM", "SENIOR_MANAGER", "CEO"];
/** joint_visit_cards RLS: owning ASM + subtree RBM / Senior Manager. The CEO gets null, never a misleading 0. */
const JOINT_VISIT_SILO: readonly Role[] = ["ASM", "RBM", "SENIOR_MANAGER"];

type MrRow = {
  id: string;
  full_name: string;
  employee_code: string | null;
  email: string;
  phone: string;
  status: UserStatus;
  created_at: Date | string;
};
/** Rupee sums are bigint, which the driver may hand back as a string or a bigint. */
type MonthlyRow = {
  planned_targets: number;
  planned_completed: number;
  doctors_met: number;
  chemists_met: number;
  pob_total_inr: number | string | bigint;
  pob_orders_count: number;
};

/** ACTIVE doctors / chemists in the micro areas of the MR's current Areas (micro_area_id, status indexes). */
const TERRITORY_COUNTS_SQL = `
  WITH mine AS (
    SELECT m.id FROM public.micro_areas AS m
    WHERE m.area_id IN (SELECT aa.area_id FROM public.area_assignments AS aa WHERE aa.mr_user_id = $1 AND aa.unassigned_at IS NULL)
  )
  SELECT (SELECT count(*) FROM public.doctors AS d WHERE d.micro_area_id IN (SELECT id FROM mine) AND d.status = 'ACTIVE')::int AS doctors_count,
         (SELECT count(*) FROM public.chemists AS c WHERE c.micro_area_id IN (SELECT id FROM mine) AND c.status = 'ACTIVE')::int AS chemists_count`;

/** Planned KPIs exactly as `kpi.planned` / `kpi.completed`; met mix and POB from the Rule A visit set of team-summary. */
const MONTHLY_SQL = `
  WITH tgt AS (${targetsSelect("SELECT $1::uuid", "$2", "$3")}
  ),
  rule_a AS (${ruleAVisitsSelect("SELECT $1::uuid", "$2", "$3")}
  )
  SELECT pl.planned_targets, pl.planned_completed, ra.doctors_met, ra.chemists_met, ra.pob_total_inr, ra.pob_orders_count
  FROM (
    SELECT count(*) FILTER (WHERE tgt.origin <> 'MR_AD_HOC')::int AS planned_targets,
           count(*) FILTER (WHERE tgt.origin <> 'MR_AD_HOC' AND tgt.status IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK'))::int AS planned_completed
    FROM tgt
  ) AS pl
  CROSS JOIN (
    SELECT count(*) FILTER (WHERE r.target_type = 'DOCTOR')::int AS doctors_met,
           count(*) FILTER (WHERE r.target_type = 'CHEMIST')::int AS chemists_met,
           coalesce(sum(r.amount), 0)::bigint AS pob_total_inr,
           count(*) FILTER (WHERE r.amount > 0)::int AS pob_orders_count
    FROM rule_a AS r
  ) AS ra`;

/** Stamped cards of the MR's route days in range (keyed by plan_date like every KPI); one card per stop pin. */
const JOINT_VISITS_SQL = `
  SELECT count(*)::int AS n
  FROM public.joint_visit_cards AS j
  JOIN public.route_plans AS p ON p.id = j.route_plan_id
  WHERE j.mr_user_id = $1 AND j.status = 'JOINT_VISIT' AND p.plan_date BETWEEN $2::date AND $3::date`;

/** The setter is always on the MR's management chain, so users RLS (related ids) shows their name. */
const TARGET_SQL = `
  SELECT t.month_year, t.pob_target::float8 AS pob_target, t.doctor_call_target, t.chemist_call_target, t.edit_count,
         u.full_name AS set_by_name, t.updated_at
  FROM public.mr_monthly_targets AS t
  LEFT JOIN public.users AS u ON u.id = t.set_by_user_id
  WHERE t.mr_user_id = $1 AND t.month_year = $2`;

type TargetRow = {
  month_year: string;
  pob_target: number | string;
  doctor_call_target: number;
  chemist_call_target: number;
  edit_count: number;
  set_by_name: string | null;
  updated_at: Date | string;
};

function targetOf(row: TargetRow | undefined): MrProfileTarget | null {
  if (!row) return null;
  const editCount = Number(row.edit_count);
  return {
    month_year: row.month_year,
    pob_target: Math.round(Number(row.pob_target) * 100) / 100,
    doctor_call_target: Number(row.doctor_call_target),
    chemist_call_target: Number(row.chemist_call_target),
    edit_count: editCount,
    max_edits: MAX_MR_TARGET_EDITS,
    edits_remaining: Math.max(0, MAX_MR_TARGET_EDITS - editCount),
    set_by_name: row.set_by_name?.trim() ?? "",
    updated_at: isoOf(row.updated_at),
  };
}

/** Both bounds omitted: the current IST month, the 1st through today. The schema refuses only one bound. */
function resolveProfileRange(query: { from?: string | undefined; to?: string | undefined }): { from: string; to: string } {
  if (query.from !== undefined && query.to !== undefined) return { from: query.from, to: query.to };
  const today = istToday();
  return { from: `${today.slice(0, 8)}01`, to: today };
}

export function mrProfileRoutes(deps: MrProfileDeps): RouteSpec[] {
  const { sessions } = deps;

  /**
   * One MR's safe profile, current Areas, territory totals and Rule A performance over `from..to`. Every query runs
   * under the caller's RLS; an MR outside the caller's subtree is indistinguishable from a missing one (404).
   */
  const getMrProfile: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const { mrId } = parseInput(MrProfileParamsSchema, req.params);
    const period = resolveProfileRange(parseInput(MrProfileQuerySchema, req.query));

    const body = await sessions.withSession(userId, role, async (client): Promise<MrProfileResponse> => {
      const { rows: found } = await client.query<MrRow>(
        `SELECT u.id, u.full_name, u.employee_code, u.email, u.phone, u.status::text AS status, u.created_at
         FROM public.users AS u
         WHERE u.id = $1 AND u.role = 'MR' AND u.id IN (SELECT app.my_subtree_user_ids())`,
        [mrId],
      );
      const mr = found[0];
      if (!mr) throw new HttpError(404, "MR_NOT_FOUND");

      const { rows: areas } = await client.query<MrProfileArea>(
        `SELECT a.id, a.code, a.name, a.zone_id, z.name AS zone_name, c.code AS region_code
         FROM public.area_assignments AS aa
         JOIN public.areas AS a ON a.id = aa.area_id
         LEFT JOIN public.zones AS z ON z.id = a.zone_id
         LEFT JOIN public.cities AS c ON c.id = a.city_id
         WHERE aa.mr_user_id = $1 AND aa.unassigned_at IS NULL
         ORDER BY a.code, a.name, a.id`,
        [mrId],
      );
      const { rows: counts } = await client.query<{ doctors_count: number; chemists_count: number }>(TERRITORY_COUNTS_SQL, [mrId]);
      const { rows: monthly } = await client.query<MonthlyRow>(MONTHLY_SQL, [mrId, period.from, period.to]);
      const joint = JOINT_VISIT_SILO.includes(role)
        ? ((await client.query<{ n: number }>(JOINT_VISITS_SQL, [mrId, period.from, period.to])).rows[0]?.n ?? 0)
        : null;
      const targetMonth = period.from.slice(0, 7);
      const target =
        targetMonth === period.to.slice(0, 7)
          ? targetOf((await client.query<TargetRow>(TARGET_SQL, [mrId, targetMonth])).rows[0])
          : null;

      const m = monthly[0];
      const doctorsMet = Number(m?.doctors_met ?? 0);
      const chemistsMet = Number(m?.chemists_met ?? 0);
      return {
        mr: {
          id: mr.id,
          full_name: mr.full_name,
          employee_code: mr.employee_code,
          email: mr.email,
          phone: mr.phone,
          status: mr.status,
          created_at: isoOf(mr.created_at),
        },
        areas: areas.map((a) => ({ id: a.id, code: a.code, name: a.name, zone_id: a.zone_id, zone_name: a.zone_name, region_code: a.region_code })),
        territory_counts: { doctors_count: Number(counts[0]?.doctors_count ?? 0), chemists_count: Number(counts[0]?.chemists_count ?? 0) },
        period,
        monthly: {
          planned_targets: Number(m?.planned_targets ?? 0),
          planned_completed: Number(m?.planned_completed ?? 0),
          doctors_met: doctorsMet,
          chemists_met: chemistsMet,
          total_visits_met: doctorsMet + chemistsMet,
          pob_total_inr: Number(m?.pob_total_inr ?? 0),
          pob_orders_count: Number(m?.pob_orders_count ?? 0),
          joint_visits_count: joint === null ? null : Number(joint),
        },
        target,
      };
    });
    res.set("Cache-Control", "no-store");
    res.status(200).json(body);
  };

  return [{ method: "get", path: "/api/mrs/:mrId/profile", access: { kind: "protected", roles: PROFILE_READERS }, handlers: [getMrProfile] }];
}
