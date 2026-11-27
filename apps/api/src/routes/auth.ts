import {
  ChangePasswordRequestSchema,
  EmployeeCodeSchema,
  LoginRequestSchema,
  type LoginResponse,
  type MeResponse,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import { z } from "zod";
import type { JwtService } from "../auth/jwt.ts";
import { hashPassword, verifyAgainstDummy, verifyPassword } from "../auth/password.ts";
import type { Sessions } from "../db/session.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { loginRateLimiters, perUserRateLimiter, type RateLimitConfig } from "../middleware/rate-limit.ts";
import { SAFE_USER_COLUMNS, toSafeUser, type SafeUserRow } from "./safe-user.ts";

export type AuthRouteDeps = {
  sessions: Sessions;
  jwt: JwtService;
  webOrigin: string;
  rateLimits: RateLimitConfig;
};

type CredentialRow = SafeUserRow & { password_hash: string };

const EmailSchema = z.email();

/** Email (case-insensitive) or employee code (e.g. dhc26mra001 → DHC26MRA001). */
function credentialLookup(identifier: string): { sql: string; value: string } | null {
  if (identifier.includes("@")) {
    const email = EmailSchema.safeParse(identifier.toLowerCase());
    return email.success
      ? { sql: `SELECT ${SAFE_USER_COLUMNS}, password_hash FROM public.users WHERE lower(email) = $1`, value: email.data }
      : null;
  }
  const code = EmployeeCodeSchema.safeParse(identifier.toUpperCase());
  return code.success
    ? { sql: `SELECT ${SAFE_USER_COLUMNS}, password_hash FROM public.users WHERE employee_code = $1`, value: code.data }
    : null;
}

const noStore: RequestHandler = (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
};

export function authRoutes(deps: AuthRouteDeps): RouteSpec[] {
  const { sessions, jwt } = deps;

  const login: RequestHandler = async (req, res) => {
    const body = parseInput(LoginRequestSchema, req.body);
    const lookup = credentialLookup(body.identifier);

    // The credential row is read in a short app_admin transaction; scrypt runs after it is released.
    const row = lookup
      ? await sessions.withAdminSession(async (client) => (await client.query<CredentialRow>(lookup.sql, [lookup.value])).rows[0])
      : undefined;
    const valid = row ? await verifyPassword(body.password, row.password_hash) : await verifyAgainstDummy(body.password);
    if (!row || !valid) throw new HttpError(401, "INVALID_CREDENTIALS");

    // Status is revealed only to someone who already proved the password.
    if (row.status === "SUSPENDED") throw new HttpError(403, "USER_SUSPENDED");
    if (row.status === "EXITED") throw new HttpError(403, "USER_EXITED");

    const { token, expiresAt } = jwt.sign({ userId: row.id, role: row.role });
    const response: LoginResponse = { token, expires_at: expiresAt.toISOString(), user: toSafeUser(row) };
    res.status(200).json(response);
  };

  const me: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const row = await sessions.withSession(userId, role, async (client) => {
      const { rows } = await client.query<SafeUserRow>(`SELECT ${SAFE_USER_COLUMNS} FROM public.users WHERE id = $1`, [
        userId,
      ]);
      return rows[0];
    });
    if (!row) throw new HttpError(401, "USER_EXITED");
    const response: MeResponse = { user: toSafeUser(row) };
    res.status(200).json(response);
  };

  const changePassword: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const body = parseInput(ChangePasswordRequestSchema, req.body);

    const currentHash = await sessions.withActorAdminSession(actor, async (client) => {
      const { rows } = await client.query<{ password_hash: string }>(
        "SELECT password_hash FROM public.users WHERE id = $1",
        [actor.userId],
      );
      return rows[0]?.password_hash;
    });
    if (!currentHash || !(await verifyPassword(body.current_password, currentHash))) {
      throw new HttpError(403, "INVALID_CURRENT_PASSWORD");
    }

    const newHash = await hashPassword(body.new_password);
    // Compare-and-swap on the hash we verified, so a concurrent change cannot be silently overwritten.
    const row = await sessions.withActorAdminSession(actor, async (client) => {
      const { rows } = await client.query<SafeUserRow>(
        `UPDATE public.users
         SET password_hash = $2, must_change_password = false, updated_at = now()
         WHERE id = $1 AND password_hash = $3
         RETURNING ${SAFE_USER_COLUMNS}`,
        [actor.userId, newHash, currentHash],
      );
      return rows[0];
    });
    if (!row) throw new HttpError(409, "PASSWORD_CHANGED_CONCURRENTLY");
    res.status(200).json({ user: toSafeUser(row) });
  };

  /**
   * Access tokens are stateless, so there is nothing to revoke server-side yet. When a cookie is
   * present (web dashboard) the Origin must match exactly, per the refresh/logout CSRF guard.
   */
  const logout: RequestHandler = (req, res) => {
    if (req.headers.cookie && req.headers.origin !== deps.webOrigin) throw new HttpError(403, "FORBIDDEN");
    res.status(200).json({ ok: true });
  };

  return [
    {
      method: "post",
      path: "/api/auth/login",
      access: { kind: "public" },
      handlers: [noStore, ...loginRateLimiters(deps.rateLimits), login],
    },
    { method: "post", path: "/api/auth/logout", access: { kind: "public" }, handlers: [noStore, logout] },
    {
      method: "get",
      path: "/api/auth/me",
      access: { kind: "protected", roles: ALL_ROLES, allowPendingPasswordChange: true },
      handlers: [noStore, me],
    },
    {
      method: "post",
      path: "/api/auth/change-password",
      access: { kind: "protected", roles: ALL_ROLES, allowPendingPasswordChange: true },
      handlers: [
        noStore,
        perUserRateLimiter(deps.rateLimits.changePasswordPerUser, { failuresOnly: true }),
        changePassword,
      ],
    },
  ];
}
