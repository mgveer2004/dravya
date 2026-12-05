import type { Role } from "@dravya/shared";
import type { Express, RequestHandler } from "express";
import type { JwtService } from "../auth/jwt.ts";
import type { Sessions } from "../db/session.ts";
import { requireAuth } from "../middleware/require-auth.ts";
import { requirePasswordChanged } from "../middleware/require-password-changed.ts";
import { perUserRateLimiter, type Limit } from "../middleware/rate-limit.ts";
import { HttpError } from "./errors.ts";

type Method = "get" | "post" | "patch" | "put" | "delete";

export type RouteAccess =
  | { kind: "public" }
  | {
      kind: "protected";
      roles: readonly Role[];
      /** Only /api/auth/me and /api/auth/change-password may be reached with a temporary password. */
      allowPendingPasswordChange?: boolean;
    };

export type RouteSpec = {
  method: Method;
  path: string;
  access: RouteAccess;
  handlers: RequestHandler[];
};

/** The complete unauthenticated surface. Anything else declared public fails at startup. */
export const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  "GET /health",
  "GET /ready",
  "POST /api/auth/login",
  "POST /api/auth/refresh",
  "POST /api/auth/logout",
]);

export const ALL_ROLES: readonly Role[] = ["MR", "ASM", "RBM", "SENIOR_MANAGER", "CEO"];

const guards = new WeakSet<RequestHandler>();

export type RegistryDeps = { jwt: JwtService; sessions: Sessions; authenticatedPerUser: Limit };

export function registerRoutes(app: Express, specs: readonly RouteSpec[], deps: RegistryDeps): void {
  const authenticate = requireAuth(deps.jwt);
  const userLimiter = perUserRateLimiter(deps.authenticatedPerUser);
  const passwordGate = requirePasswordChanged(deps.sessions);

  for (const spec of specs) {
    const key = `${spec.method.toUpperCase()} ${spec.path}`;
    let chain: RequestHandler[];

    if (spec.access.kind === "public") {
      if (!PUBLIC_ROUTES.has(key)) throw new Error(`Route ${key} is declared public but is not allow-listed`);
      chain = [];
    } else {
      const { roles, allowPendingPasswordChange } = spec.access;
      if (roles.length === 0) throw new Error(`Route ${key} allows no roles`);
      const allowed = new Set(roles);
      const requireRole: RequestHandler = (req, _res, next) => {
        if (!req.auth || !allowed.has(req.auth.role)) throw new HttpError(403, "FORBIDDEN");
        next();
      };
      chain = [authenticate, userLimiter, requireRole];
      if (!allowPendingPasswordChange) chain.push(passwordGate);
    }

    const guard: RequestHandler = (_req, _res, next) => next();
    guards.add(guard);
    app[spec.method](spec.path, guard, ...chain, ...spec.handlers);
  }
}

/** Fails startup if any route on the app was mounted without going through registerRoutes. */
export function assertAllRoutesRegistered(app: Express): void {
  const stack = (app as unknown as { router?: { stack?: unknown[] } }).router?.stack;
  if (!Array.isArray(stack)) throw new Error("Cannot inspect the Express router stack");

  const unguarded: string[] = [];
  collectUnguarded(stack, unguarded);
  if (unguarded.length > 0) throw new Error(`Routes mounted outside the role allow-list: ${unguarded.join(", ")}`);
}

type Layer = { route?: { path?: unknown; stack?: Array<{ handle?: unknown }> }; handle?: unknown };

function collectUnguarded(stack: unknown[], out: string[]): void {
  for (const layer of stack as Layer[]) {
    if (layer.route) {
      const first = layer.route.stack?.[0]?.handle;
      if (typeof first !== "function" || !guards.has(first as RequestHandler)) out.push(String(layer.route.path));
      continue;
    }
    // Nested routers mounted with app.use() carry their own stack; their routes need guards too.
    const nested = (layer.handle as { stack?: unknown } | undefined)?.stack;
    if (Array.isArray(nested)) collectUnguarded(nested, out);
  }
}
