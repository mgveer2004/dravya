import {
  ChangePasswordRequestSchema,
  EmployeeCodeSchema,
  LoginRequestSchema,
  LogoutRequestSchema,
  RefreshTokenRequestSchema,
  type LoginResponse,
  type MeResponse,
  type RefreshTokenResponse,
} from "@dravya/shared";
import type { RequestHandler, Response } from "express";
import { z } from "zod";
import type { JwtService } from "../auth/jwt.ts";
import { hashPassword, verifyAgainstDummy, verifyPassword } from "../auth/password.ts";
import {
  issueRefreshToken,
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_OPTIONS,
  REFRESH_TOKEN_TTL_SECONDS,
  revokeFamilyOf,
  rotateRefreshToken,
  type IssuedRefreshToken,
} from "../auth/refresh-tokens.ts";
import type { Sessions } from "../db/session.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { loginRateLimiters, perUserRateLimiter, refreshRateLimiter, type RateLimitConfig } from "../middleware/rate-limit.ts";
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

/** Refresh tokens are opaque 43-char values; anything longer is garbage and is never hashed or looked up. */
const MAX_REFRESH_TOKEN_LENGTH = 128;

const noStore: RequestHandler = (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
};

export function authRoutes(deps: AuthRouteDeps): RouteSpec[] {
  const { sessions, jwt } = deps;

  /** Web dashboard requests carry the exact dashboard Origin; native mobile clients send none. */
  const isWebRequest = (origin: string | undefined) => origin !== undefined && origin === deps.webOrigin;

  const setRefreshCookie = (res: Response, refresh: IssuedRefreshToken) =>
    res.cookie(REFRESH_COOKIE_NAME, refresh.token, { ...REFRESH_COOKIE_OPTIONS, maxAge: REFRESH_TOKEN_TTL_SECONDS * 1000 });
  const clearRefreshCookie = (res: Response) => res.clearCookie(REFRESH_COOKIE_NAME, REFRESH_COOKIE_OPTIONS);

  /**
   * CSRF guard for the cookie-authenticated endpoints: a request carrying any Cookie header is a browser request
   * and must come from the exact dashboard origin. Cookie-less (mobile) requests skip the check.
   */
  const assertWebOrigin = (headers: { cookie?: string | undefined; origin?: string | undefined }) => {
    if (headers.cookie && headers.origin !== deps.webOrigin) throw new HttpError(403, "FORBIDDEN");
  };

  /** Cookie first (web); else the JSON body (mobile). `viaCookie` decides where the rotated token goes back. */
  const presentedToken = (req: { cookies?: Record<string, unknown> }, bodyToken: string | undefined) => {
    const fromCookie = req.cookies?.[REFRESH_COOKIE_NAME];
    if (typeof fromCookie === "string" && fromCookie !== "") return { token: fromCookie, viaCookie: true };
    return { token: bodyToken, viaCookie: false };
  };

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
    const refresh = await sessions.withAdminSession((client) => issueRefreshToken(client, row.id));

    // Web: refresh token only as an HttpOnly cookie. Mobile (no dashboard Origin): in the JSON body.
    const web = isWebRequest(req.headers.origin);
    if (web) setRefreshCookie(res, refresh);
    const response: LoginResponse = {
      token,
      expires_at: expiresAt.toISOString(),
      ...(web ? {} : { refresh_token: refresh.token }),
      user: toSafeUser(row),
    };
    res.status(200).json(response);
  };

  /**
   * Rotating refresh. Each token works once; presenting one that was already rotated is treated as theft and
   * revokes the whole family (every device that descends from that login). The kill-switch applies here too: a
   * suspended / exited user can never mint another access token.
   */
  const refresh: RequestHandler = async (req, res) => {
    assertWebOrigin(req.headers);
    const body = parseInput(RefreshTokenRequestSchema, req.body ?? {});
    const { token: presented, viaCookie } = presentedToken(req, body.refresh_token);
    if (!presented || presented.length > MAX_REFRESH_TOKEN_LENGTH) throw new HttpError(401, "UNAUTHORIZED");

    const result = await sessions.withAdminSession((client) => rotateRefreshToken(client, presented));
    if (result.kind !== "rotated") {
      if (viaCookie) clearRefreshCookie(res);
      if (result.kind === "reused") req.log.warn({ user_id: result.userId }, "refresh token reuse detected; family revoked");
      if (result.kind === "inactive") throw new HttpError(401, result.status === "EXITED" ? "USER_EXITED" : "USER_SUSPENDED");
      throw new HttpError(401, "UNAUTHORIZED");
    }

    const { token, expiresAt } = jwt.sign({ userId: result.userId, role: result.role });
    if (viaCookie) setRefreshCookie(res, result.refresh);
    const response: RefreshTokenResponse = {
      token,
      expires_at: expiresAt.toISOString(),
      ...(viaCookie ? {} : { refresh_token: result.refresh.token }),
    };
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
   * Revokes the presented refresh token's whole family (cookie for web, JSON body for mobile). The short-lived access
   * token simply expires. Always answers 200: an unknown or already-revoked token is not an error worth leaking.
   */
  const logout: RequestHandler = async (req, res) => {
    assertWebOrigin(req.headers);
    const body = parseInput(LogoutRequestSchema, req.body ?? {});
    const { token: presented, viaCookie } = presentedToken(req, body.refresh_token);
    if (presented && presented.length <= MAX_REFRESH_TOKEN_LENGTH) {
      await sessions.withAdminSession((client) => revokeFamilyOf(client, presented));
    }
    if (viaCookie || req.headers.cookie) clearRefreshCookie(res);
    res.status(200).json({ ok: true });
  };

  return [
    {
      method: "post",
      path: "/api/auth/login",
      access: { kind: "public" },
      handlers: [noStore, ...loginRateLimiters(deps.rateLimits), login],
    },
    {
      method: "post",
      path: "/api/auth/refresh",
      access: { kind: "public" },
      handlers: [noStore, refreshRateLimiter(deps.rateLimits), refresh],
    },
    {
      method: "post",
      path: "/api/auth/logout",
      access: { kind: "public" },
      handlers: [noStore, refreshRateLimiter(deps.rateLimits), logout],
    },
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
