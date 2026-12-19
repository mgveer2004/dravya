import type { Request, RequestHandler, Response } from "express";
import { runWithPasswordGate, type PasswordGate } from "../db/password-gate.ts";
import type { Sessions } from "../db/session.ts";
import { HttpError } from "../http/errors.ts";
import { authOf } from "./require-auth.ts";

/**
 * 403 PASSWORD_CHANGE_REQUIRED on every protected route, plus (through the session wrappers) the suspension
 * kill-switch (USER_SUSPENDED / USER_EXITED / ROLE_MISMATCH). Exempt routes (/api/auth/me, /api/auth/change-password)
 * opt out in the route registry.
 *
 * The flag is read inside the first transaction the route opens (src/db/password-gate.ts) instead of a transaction of
 * its own. A response that would leave before the gate passed (an early validation error, a handler that never
 * touches the database, a handler that swallowed the 403) is held until a standalone check settles it, so every route
 * answers exactly as if the gate ran in front of the handler.
 */
export function requirePasswordChanged(sessions: Sessions): RequestHandler {
  return (req, res, next) => {
    const { userId, role } = authOf(req);
    const gate: PasswordGate = { userId, role, state: "pending" };
    const standaloneCheck = () => runWithPasswordGate(gate, () => sessions.withSession(userId, role, async () => undefined));
    holdResponseUntilPassed(req, res, gate, standaloneCheck);
    runWithPasswordGate(gate, next);
  };
}

function holdResponseUntilPassed(req: Request, res: Response, gate: PasswordGate, check: () => Promise<void>): void {
  const end = res.end;
  const write = res.write;
  // Headers set before the handler ran (security headers, CORS, request id) are all an early rejection ever carried.
  const baseline = new Set(res.getHeaderNames());
  let held = false;
  let settled = false;

  const replaceWithError = (err: unknown) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const status = err instanceof HttpError ? err.status : 500;
    if (status >= 500) req.log.error({ err }, "password gate check failed");
    for (const name of res.getHeaderNames()) if (!baseline.has(name)) res.removeHeader(name);
    res.status(status).json({ error: { code: err instanceof HttpError ? err.code : "INTERNAL_ERROR" } });
  };

  res.end = function (this: Response, ...args: unknown[]) {
    if (settled || (gate.state === "passed" && !held)) return Reflect.apply(end, this, args) as Response;
    // A second end() while the first is held is dropped: nothing leaves until the verdict is in.
    if (held) return this;
    held = true;
    const verdict = gate.state === "pending" ? check() : Promise.reject(new HttpError(403, "PASSWORD_CHANGE_REQUIRED"));
    verdict
      .then(
        () => {
          settled = true;
          Reflect.apply(end, res, args);
        },
        (err: unknown) => {
          settled = true;
          replaceWithError(err);
        },
      )
      .catch((err: unknown) => {
        req.log.error({ err }, "password gate could not settle the response");
        res.destroy();
      });
    return this;
  } as Response["end"];

  // Streamed bodies (CSV exports) open a transaction before their first write, so this only trips on a programming error.
  res.write = function (this: Response, ...args: unknown[]) {
    if (gate.state !== "passed") throw new Error("response body written before the password gate passed");
    return Reflect.apply(write, this, args) as boolean;
  } as Response["write"];
}
