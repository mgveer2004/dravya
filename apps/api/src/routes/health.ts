import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import type { RouteSpec } from "../http/routes.ts";

export type Readiness = { isReady: () => boolean };

export function healthRoutes(deps: { sessions: Sessions; readiness: Readiness }): RouteSpec[] {
  const probeDatabase: RequestHandler = async (_req, res) => {
    const database = await deps.sessions.ping();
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
    { method: "get", path: "/ready", access: { kind: "public" }, handlers: [probeDatabase] },
    { method: "get", path: "/api/health", access: { kind: "public" }, handlers: [probeDatabase] },
  ];
}
