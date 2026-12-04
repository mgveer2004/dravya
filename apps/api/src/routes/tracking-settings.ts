import { TrackingSettingsQuerySchema, type TrackingSettingsResponse } from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import { parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { toIso } from "../realtime/queries.ts";

export type TrackingSettingsDeps = { sessions: Sessions };

type SettingRow = { key: string; value: unknown; description: string; updated_at: Date | string };

export function trackingSettingsRoutes(deps: TrackingSettingsDeps): RouteSpec[] {
  /**
   * Runtime thresholds (geofence radii, dwell seconds, watermark expiry distances, heartbeat and stale minutes):
   * a small fixed reference table (`settings_request_select`), so it is intentionally unpaginated. `updated_by` is
   * deliberately not projected.
   */
  const list: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    parseInput(TrackingSettingsQuerySchema, req.query);

    const rows = await deps.sessions.withSession(userId, role, async (client) => {
      const { rows: settings } = await client.query<SettingRow>(
        "SELECT s.key, s.value, s.description, s.updated_at FROM public.system_settings AS s ORDER BY s.key",
      );
      return settings;
    });

    const body: TrackingSettingsResponse = {
      items: rows.map((row) => ({
        key: row.key,
        value: row.value as TrackingSettingsResponse["items"][number]["value"],
        description: row.description,
        updated_at: toIso(row.updated_at),
      })),
    };
    res.status(200).json(body);
  };

  return [{ method: "get", path: "/api/tracking-settings", access: { kind: "protected", roles: ALL_ROLES }, handlers: [list] }];
}
