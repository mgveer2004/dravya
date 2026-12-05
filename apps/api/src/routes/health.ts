import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import type { RouteSpec } from "../http/routes.ts";

export type Readiness = { isReady: () => boolean };

/** An unauthenticated probe must not be able to turn into a database request per hit. */
export const READY_PROBE_TTL_MS = 5_000;

/**
 * Coalesces database pings: at most one is ever in flight, and its verdict is reused for `ttlMs`. Concurrent callers
 * all await the same promise, so a flood of `GET /ready` costs the pool one connection per window, not one per request.
 */
export function createCachedProbe(
  probe: () => Promise<boolean>,
  ttlMs: number = READY_PROBE_TTL_MS,
  now: () => number = Date.now,
): () => Promise<boolean> {
  let inFlight: Promise<boolean> | null = null;
  let cached: { value: boolean; at: number } | null = null;

  return () => {
    if (cached && now() - cached.at < ttlMs) return Promise.resolve(cached.value);
    inFlight ??= probe()
      .catch(() => false)
      .then((value) => {
        cached = { value, at: now() };
        return value;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };
}

export function healthRoutes(deps: { sessions: Sessions; readiness: Readiness; readyTtlMs?: number }): RouteSpec[] {
  const pingDatabase = createCachedProbe(() => deps.sessions.ping(), deps.readyTtlMs);

  const probeDatabase: RequestHandler = async (_req, res) => {
    const database = await pingDatabase();
    const ready = database && deps.readiness.isReady();
    res.status(ready ? 200 : 503).json({ status: ready ? "ok" : "unavailable", database: database ? "ok" : "unavailable" });
  };

  return [
    // Liveness: process only, never touches the database.
    {
      method: "get",
      path: "/health",
      access: { kind: "public" },
      handlers: [(_req, res) => void res.status(200).json({ status: "ok" })],
    },
    // Readiness: the database verdict is cached for 5s; the in-memory readiness flag is always evaluated live.
    { method: "get", path: "/ready", access: { kind: "public" }, handlers: [probeDatabase] },
  ];
}
