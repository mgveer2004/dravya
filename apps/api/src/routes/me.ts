import {
  MeQuerySchema,
  RegisterPushTokenRequestSchema,
  type MeArea,
  type MeBootstrapResponse,
  type MeConsent,
  type MeConsentEntry,
  type MeTerritory,
  type Role,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import type { DbClient } from "../db/types.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";

export type MeDeps = { sessions: Sessions };

type ProfileRow = { id: string; employee_code: string | null; full_name: string; role: Role; status: "ACTIVE" | "SUSPENDED" | "EXITED" };
type CountsRow = { state_count: number; region_count: number; zone_count: number; area_count: number };
type ConsentRow = {
  consent_type: "DATA_PROCESSING" | "WHATSAPP_MEDICAL_UPDATES";
  granted: boolean;
  notice_version: string;
  target_type: "DOCTOR" | "CHEMIST";
  occurred_at: Date | string;
};

/** An MR's assigned Areas are a handful; the cap only guards against a corrupted assignment table. */
const MAX_LISTED_AREAS = 100;

/**
 * Territory the caller owns, from the caller's own ownership rows (never from a client-supplied id). RLS still
 * applies, so every count is also confined to what the session may see.
 */
const COUNTS_BY_ROLE: Readonly<Record<Role, string>> = {
  MR: `SELECT count(DISTINCT a.city_id)::int AS region_count,
              count(DISTINCT c.state_id)::int AS state_count,
              count(DISTINCT a.zone_id)::int AS zone_count,
              count(*)::int AS area_count
       FROM public.area_assignments AS aa
       JOIN public.areas AS a ON a.id = aa.area_id
       JOIN public.cities AS c ON c.id = a.city_id
       WHERE aa.mr_user_id = $1 AND aa.unassigned_at IS NULL`,
  ASM: `SELECT (SELECT count(DISTINCT z.city_id) FROM public.zones AS z WHERE z.asm_id = $1)::int AS region_count,
              (SELECT count(DISTINCT c.state_id) FROM public.zones AS z JOIN public.cities AS c ON c.id = z.city_id WHERE z.asm_id = $1)::int AS state_count,
              (SELECT count(*) FROM public.zones AS z WHERE z.asm_id = $1)::int AS zone_count,
              (SELECT count(*) FROM public.areas AS a JOIN public.zones AS z ON z.id = a.zone_id WHERE z.asm_id = $1)::int AS area_count`,
  RBM: `SELECT (SELECT count(*) FROM public.region_rbm_assignments AS g WHERE g.rbm_id = $1)::int AS region_count,
              (SELECT count(DISTINCT c.state_id) FROM public.region_rbm_assignments AS g JOIN public.cities AS c ON c.id = g.city_id WHERE g.rbm_id = $1)::int AS state_count,
              (SELECT count(*) FROM public.zones AS z JOIN public.region_rbm_assignments AS g ON g.city_id = z.city_id WHERE g.rbm_id = $1)::int AS zone_count,
              (SELECT count(*) FROM public.areas AS a JOIN public.region_rbm_assignments AS g ON g.city_id = a.city_id WHERE g.rbm_id = $1)::int AS area_count`,
  SENIOR_MANAGER: `SELECT (SELECT count(*) FROM public.cities AS c JOIN public.states AS s ON s.id = c.state_id WHERE s.senior_manager_user_id = $1)::int AS region_count,
              (SELECT count(*) FROM public.states AS s WHERE s.senior_manager_user_id = $1)::int AS state_count,
              (SELECT count(*) FROM public.zones AS z JOIN public.cities AS c ON c.id = z.city_id JOIN public.states AS s ON s.id = c.state_id WHERE s.senior_manager_user_id = $1)::int AS zone_count,
              (SELECT count(*) FROM public.areas AS a JOIN public.cities AS c ON c.id = a.city_id JOIN public.states AS s ON s.id = c.state_id WHERE s.senior_manager_user_id = $1)::int AS area_count`,
  // The CEO owns everything; $1 is bound only to keep one calling convention.
  CEO: `SELECT (SELECT count(*) FROM public.cities WHERE $1::uuid IS NOT NULL)::int AS region_count,
              (SELECT count(*) FROM public.states)::int AS state_count,
              (SELECT count(*) FROM public.zones)::int AS zone_count,
              (SELECT count(*) FROM public.areas)::int AS area_count`,
};

const SCOPE_BY_ROLE: Readonly<Record<Role, MeTerritory["scope"]>> = {
  MR: "AREAS",
  ASM: "ZONES",
  RBM: "REGIONS",
  SENIOR_MANAGER: "STATES",
  CEO: "COMPANY",
};

const toConsentEntry = (row: ConsentRow): MeConsentEntry => ({
  consent_type: row.consent_type,
  granted: row.granted,
  notice_version: row.notice_version,
  target_type: row.target_type,
  occurred_at: new Date(row.occurred_at).toISOString(),
});

async function loadTerritory(client: DbClient, userId: string, role: Role): Promise<MeTerritory> {
  const { rows } = await client.query<CountsRow>(COUNTS_BY_ROLE[role], [userId]);
  const counts = rows[0] ?? { state_count: 0, region_count: 0, zone_count: 0, area_count: 0 };

  let areas: MeArea[] = [];
  if (role === "MR") {
    const listed = await client.query<{
      id: string;
      code: string;
      name: string;
      region_name: string | null;
      zone_name: string | null;
      assigned_at: Date | string | null;
    }>(
      `SELECT a.id, a.code, a.name, c.name AS region_name, z.name AS zone_name, aa.assigned_at
       FROM public.area_assignments AS aa
       JOIN public.areas AS a ON a.id = aa.area_id
       LEFT JOIN public.cities AS c ON c.id = a.city_id
       LEFT JOIN public.zones AS z ON z.id = a.zone_id
       WHERE aa.mr_user_id = $1 AND aa.unassigned_at IS NULL
       ORDER BY a.code ASC, a.id ASC
       LIMIT $2`,
      [userId, MAX_LISTED_AREAS],
    );
    areas = listed.rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      region_name: row.region_name,
      zone_name: row.zone_name,
      assigned_at: row.assigned_at === null ? null : new Date(row.assigned_at).toISOString(),
    }));
  }

  return {
    scope: SCOPE_BY_ROLE[role],
    state_count: counts.state_count,
    region_count: counts.region_count,
    zone_count: counts.zone_count,
    assigned_area_count: counts.area_count,
    // Benched = an MR with no active Area assignment. Only an MR can be benched.
    is_benched: role === "MR" && counts.area_count === 0,
    areas,
  };
}

/** The most recent consent capture of each type this user recorded, plus the newest of either. */
async function loadConsent(client: DbClient, userId: string): Promise<MeConsent> {
  const { rows } = await client.query<ConsentRow>(
    `SELECT DISTINCT ON (consent_type) consent_type::text AS consent_type, granted, notice_version,
            target_type::text AS target_type, occurred_at
     FROM public.consent_records
     WHERE captured_by = $1
     ORDER BY consent_type, occurred_at DESC, recorded_at DESC, id DESC`,
    [userId],
  );
  const entries = rows.map(toConsentEntry);
  const byType = (type: MeConsentEntry["consent_type"]) => entries.find((entry) => entry.consent_type === type) ?? null;
  const latest = [...entries].sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at))[0] ?? null;
  return {
    latest,
    by_type: { DATA_PROCESSING: byType("DATA_PROCESSING"), WHATSAPP_MEDICAL_UPDATES: byType("WHATSAPP_MEDICAL_UPDATES") },
  };
}

export function meRoutes(deps: MeDeps): RouteSpec[] {
  const { sessions } = deps;

  /**
   * App bootstrap. `app.begin_session` has already re-verified ACTIVE status and role inside this transaction, so
   * a suspended user never reaches the profile read (401 USER_SUSPENDED instead).
   */
  const getMe: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    parseInput(MeQuerySchema, req.query);

    const body = await sessions.withSession(userId, role, async (client): Promise<MeBootstrapResponse> => {
      const { rows } = await client.query<ProfileRow>(
        "SELECT id, employee_code, full_name, role::text AS role, status::text AS status FROM public.users WHERE id = $1",
        [userId],
      );
      const profile = rows[0];
      if (!profile) throw new HttpError(401, "UNAUTHORIZED");

      const territory = await loadTerritory(client, userId, role);
      const consent = await loadConsent(client, userId);
      const unread = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM public.notifications WHERE user_id = $1 AND read_at IS NULL",
        [userId],
      );
      return {
        user: {
          id: profile.id,
          employee_code: profile.employee_code,
          full_name: profile.full_name,
          role: profile.role,
          status: profile.status,
        },
        territory,
        consent,
        unread_notification_count: unread.rows[0]?.count ?? 0,
      };
    });
    res.status(200).json(body);
  };

  /**
   * Registers the caller's own Expo push token. The token is a device credential, so it is handed to exactly one
   * user: any other user row still holding it (a shared handset after a logout / login) is cleared in the same
   * transaction, otherwise the previous owner's pushes would land on this device.
   */
  const registerPushToken: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const body = parseInput(RegisterPushTokenRequestSchema, req.body);

    let previousHolders: string[] = [];
    const updatedAt = await sessions.withActorAdminSession(actor, async (client) => {
      const { rows: previous } = await client.query<{ id: string }>(
        "UPDATE public.users SET push_token = NULL, updated_at = now() WHERE push_token = $1 AND id <> $2 RETURNING id",
        [body.push_token, actor.userId],
      );
      previousHolders = previous.map((row) => row.id);
      const { rows } = await client.query<{ updated_at: Date | string }>(
        `UPDATE public.users
         SET push_token = $2, device_platform = $3::public.device_platform, updated_at = now()
         WHERE id = $1
         RETURNING updated_at`,
        [actor.userId, body.push_token, body.device_platform],
      );
      const row = rows[0];
      if (!row) throw new HttpError(401, "UNAUTHORIZED");
      return row.updated_at;
    });
    // Moving a device credential between accounts is security-relevant (shared handset or hijack); ids only, never the token.
    for (const previousUserId of previousHolders) {
      req.log.warn({ actor_user_id: actor.userId, previous_user_id: previousUserId }, "push token reassigned between users");
    }
    res.status(200).json({
      registered: true,
      device_platform: body.device_platform,
      updated_at: new Date(updatedAt).toISOString(),
    });
  };

  const access = { kind: "protected", roles: ALL_ROLES } as const;
  return [
    { method: "get", path: "/api/me", access, handlers: [getMe] },
    { method: "post", path: "/api/users/push-token", access, handlers: [registerPushToken] },
  ];
}
