import { MonthlyEntityAdditionsQuerySchema, type Role } from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import { parseInput } from "../http/errors.ts";
import type { RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";

export type ReportDeps = { sessions: Sessions };

const REPORT_READERS: readonly Role[] = ["SENIOR_MANAGER", "CEO"];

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

  return [
    {
      method: "get",
      path: "/api/reports/monthly-entity-additions",
      access: { kind: "protected", roles: REPORT_READERS },
      handlers: [monthlyEntityAdditions],
    },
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
