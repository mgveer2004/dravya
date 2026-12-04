import {
  LiveMapQuerySchema,
  MrTrailParamsSchema,
  MrTrailQuerySchema,
  type LiveMapResponse,
  type MrTrailResponse,
  type Role,
  type TrailPoint,
  type TrailStop,
  type TrailStopTarget,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import type { RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import type { LiveHub } from "../realtime/live-hub.ts";
import { istDayEnd, istDayStart, loadThresholds, toIso, toIsoOrNull, TRAIL_MAX_POINTS, visibleMrs } from "../realtime/queries.ts";

export type LiveMapDeps = { sessions: Sessions; hub: LiveHub };

/** Managers only: an MR never sees colleagues' positions. */
const MANAGER_ROLES: readonly Role[] = ["ASM", "RBM", "SENIOR_MANAGER", "CEO"];

type PingRow = {
  id: string;
  ping_kind: TrailPoint["ping_kind"];
  latitude: number;
  longitude: number;
  accuracy_meters: number;
  battery_percent: number | null;
  occurred_at: Date | string;
  is_latest: boolean;
};

type RouteRow = { id: string; route_started_at: Date | string | null; route_ended_at: Date | string | null };

type StopRow = {
  id: string;
  sequence: number;
  origin: TrailStop["origin"];
  status: TrailStop["status"];
  deviation_status: TrailStop["deviation_status"];
  arrived_at: Date | string | null;
  completed_at: Date | string | null;
  divert_reason: string | null;
};

type TargetRow = {
  id: string;
  route_plan_stop_id: string;
  target_type: TrailStopTarget["target_type"];
  doctor_id: string | null;
  chemist_id: string | null;
  name: string | null;
  latitude: number | null;
  longitude: number | null;
  status: TrailStopTarget["status"];
};

export function liveMapRoutes(deps: LiveMapDeps): RouteSpec[] {
  const { sessions, hub } = deps;

  /**
   * One latest pin per MR of the caller's subtree. The subtree (and the optional ASM narrowing) is resolved inside
   * the caller's RLS session; the positions themselves come from the hydrated in-memory store, so a map refresh
   * never scans `location_pings`.
   */
  const team: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(LiveMapQuerySchema, req.query);

    const { mrs, thresholds } = await sessions.withSession(userId, role, async (client) => ({
      mrs: await visibleMrs(client, query.asmId ?? null),
      thresholds: await loadThresholds(client),
    }));
    hub.store.setThresholds(thresholds);

    const body: LiveMapResponse = { items: hub.pinsFor(mrs) };
    res.status(200).json(body);
  };

  /** Every ping and every stop of one MR-day, in order. Unknown and out-of-subtree MRs are the same 404. */
  const trail: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const { mrId } = parseInput(MrTrailParamsSchema, req.params);
    const { date } = parseInput(MrTrailQuerySchema, req.query);

    const body = await sessions.withSession(userId, role, async (client): Promise<MrTrailResponse> => {
      const { rows: owner } = await client.query<{ id: string }>(
        `SELECT u.id FROM public.users AS u
         WHERE u.id = $1 AND u.role = 'MR' AND u.id IN (SELECT app.my_subtree_user_ids())`,
        [mrId],
      );
      if (!owner[0]) throw new HttpError(404, "MR_NOT_FOUND");

      const { rows: pings } = await client.query<PingRow>(
        `SELECT lp.id, lp.ping_kind::text AS ping_kind, lp.latitude, lp.longitude, lp.accuracy_meters,
                lp.battery_percent, lp.occurred_at, lp.is_latest
         FROM public.location_pings AS lp
         WHERE lp.mr_user_id = $1
           AND lp.occurred_at >= ${istDayStart(2)} AND lp.occurred_at < ${istDayEnd(2)}
         ORDER BY lp.occurred_at ASC, lp.id ASC
         LIMIT ${TRAIL_MAX_POINTS}`,
        [mrId, date],
      );

      const { rows: routes } = await client.query<RouteRow>(
        `SELECT p.id, p.route_started_at, p.route_ended_at
         FROM public.route_plans AS p
         WHERE p.mr_user_id = $1 AND p.plan_date = $2::date AND p.status = 'PUBLISHED'`,
        [mrId, date],
      );
      const route = routes[0] ?? null;

      const stops: TrailStop[] = [];
      if (route) {
        const { rows: stopRows } = await client.query<StopRow>(
          `SELECT s.id, s.sequence, s.origin::text AS origin, s.status::text AS status,
                  s.deviation_status::text AS deviation_status, s.arrived_at, s.completed_at, s.divert_reason
           FROM public.route_plan_stops AS s
           WHERE s.route_plan_id = $1
           ORDER BY s.sequence ASC, s.id ASC`,
          [route.id],
        );
        const targetsByStop = new Map<string, TrailStopTarget[]>();
        if (stopRows.length > 0) {
          const { rows: targetRows } = await client.query<TargetRow>(
            `SELECT t.id, t.route_plan_stop_id, t.target_type::text AS target_type, t.doctor_id, t.chemist_id,
                    COALESCE(d.full_name, c.name) AS name,
                    COALESCE(d.latitude, c.latitude) AS latitude, COALESCE(d.longitude, c.longitude) AS longitude,
                    t.status::text AS status
             FROM public.route_stop_targets AS t
             LEFT JOIN public.doctors AS d ON d.id = t.doctor_id
             LEFT JOIN public.chemists AS c ON c.id = t.chemist_id
             WHERE t.route_plan_stop_id = ANY($1::uuid[])
             ORDER BY t.route_plan_stop_id, (t.target_type = 'DOCTOR') DESC, t.created_at, t.id`,
            [stopRows.map((s) => s.id)],
          );
          for (const target of targetRows) {
            const list = targetsByStop.get(target.route_plan_stop_id) ?? [];
            list.push({
              id: target.id,
              target_type: target.target_type,
              doctor_id: target.doctor_id,
              chemist_id: target.chemist_id,
              name: target.name,
              latitude: target.latitude,
              longitude: target.longitude,
              status: target.status,
            });
            targetsByStop.set(target.route_plan_stop_id, list);
          }
        }
        for (const stop of stopRows) {
          stops.push({
            id: stop.id,
            sequence: Number(stop.sequence),
            origin: stop.origin,
            status: stop.status,
            deviation_status: stop.deviation_status,
            arrived_at: toIsoOrNull(stop.arrived_at),
            completed_at: toIsoOrNull(stop.completed_at),
            divert_reason: stop.divert_reason,
            targets: targetsByStop.get(stop.id) ?? [],
          });
        }
      }

      return {
        mr_user_id: mrId,
        date,
        route: route
          ? {
              id: route.id,
              route_started_at: toIsoOrNull(route.route_started_at),
              route_ended_at: toIsoOrNull(route.route_ended_at),
            }
          : null,
        items: pings.map((ping) => ({
          id: ping.id,
          ping_kind: ping.ping_kind,
          latitude: ping.latitude,
          longitude: ping.longitude,
          accuracy_meters: ping.accuracy_meters,
          battery_percent: ping.battery_percent,
          occurred_at: toIso(ping.occurred_at),
          is_latest: ping.is_latest,
        })),
        stops,
      };
    });
    res.status(200).json(body);
  };

  const protectedFor = (roles: readonly Role[]) => ({ kind: "protected", roles }) as const;
  return [
    { method: "get", path: "/api/live-map/team", access: protectedFor(MANAGER_ROLES), handlers: [team] },
    { method: "get", path: "/api/live-map/mr/:mrId/trail", access: protectedFor(MANAGER_ROLES), handlers: [trail] },
  ];
}
