import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import { HttpError } from "../http/errors.ts";
import { authOf } from "./require-auth.ts";

/**
 * Reads the live flag through withSession, so this gate also enforces the suspension
 * kill-switch (USER_SUSPENDED / USER_EXITED / ROLE_MISMATCH) on every protected route.
 * Exempt routes (/api/auth/me, /api/auth/change-password) opt out in the route registry.
 */
export function requirePasswordChanged(sessions: Sessions): RequestHandler {
  return async (req, _res, next) => {
    const { userId, role } = authOf(req);
    const mustChange = await sessions.withSession(userId, role, async (client) => {
      const { rows } = await client.query<{ must_change_password: boolean }>(
        "SELECT must_change_password FROM public.users WHERE id = $1",
        [userId],
      );
      return rows[0]?.must_change_password ?? true;
    });
    if (mustChange) throw new HttpError(403, "PASSWORD_CHANGE_REQUIRED");
    next();
  };
}
