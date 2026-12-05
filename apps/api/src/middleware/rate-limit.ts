import { createHash } from "node:crypto";
import type { RequestHandler } from "express";
import { ipKeyGenerator, rateLimit, type Options } from "express-rate-limit";
import { HttpError } from "../http/errors.ts";

export type Limit = { limit: number; windowMs: number };

export type RateLimitConfig = {
  /** Failed login attempts per client IP. */
  loginPerIp: Limit;
  /** Failed login attempts per account identifier, across all IPs. */
  loginPerIdentifier: Limit;
  /** POST /api/auth/refresh per client IP, successes included (security standard: 60 / 15 min). */
  refreshPerIp: Limit;
  /** Wrong current-password attempts per signed-in user. */
  changePasswordPerUser: Limit;
  /** Global authenticated budget per user. */
  authenticatedPerUser: Limit;
  /** POST /api/sync/batch per user (security standard: 30 req / min). */
  syncBatchPerUser: Limit;
  /** CEO bulk CSV exports per user, shared by all four /api/exports/* endpoints (security standard: 3 / 15 min). */
  exportPerUser: Limit;
};

export const DEFAULT_RATE_LIMITS: RateLimitConfig = {
  loginPerIp: { limit: 10, windowMs: 15 * 60_000 },
  loginPerIdentifier: { limit: 10, windowMs: 15 * 60_000 },
  refreshPerIp: { limit: 60, windowMs: 15 * 60_000 },
  changePasswordPerUser: { limit: 10, windowMs: 15 * 60_000 },
  authenticatedPerUser: { limit: 120, windowMs: 60_000 },
  syncBatchPerUser: { limit: 30, windowMs: 60_000 },
  exportPerUser: { limit: 3, windowMs: 15 * 60_000 },
};

const BASE: Partial<Options> = {
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: (_req, _res, next) => next(new HttpError(429, "RATE_LIMITED")),
};

/**
 * Only failures count, so a shared office IP is never locked out by its own successful logins,
 * while guessing is capped both per IP and per targeted account.
 */
export function loginRateLimiters(config: RateLimitConfig): RequestHandler[] {
  return [
    rateLimit({ ...BASE, ...config.loginPerIp, skipSuccessfulRequests: true }),
    rateLimit({
      ...BASE,
      ...config.loginPerIdentifier,
      skipSuccessfulRequests: true,
      keyGenerator: (req) => {
        const identifier: unknown = (req.body as { identifier?: unknown } | undefined)?.identifier;
        if (typeof identifier !== "string" || identifier.trim() === "") return `ip:${ipKeyGenerator(req.ip ?? "")}`;
        return `id:${createHash("sha256").update(identifier.trim().toLowerCase()).digest("base64url")}`;
      },
    }),
  ];
}

/** Keyed by client IP; every request counts (a successful refresh is still a request an attacker could replay). */
export function refreshRateLimiter(config: RateLimitConfig): RequestHandler {
  return rateLimit({ ...BASE, ...config.refreshPerIp });
}

/** Keyed by user_id; must run after requireAuth. */
export function perUserRateLimiter(limit: Limit, options: { failuresOnly?: boolean } = {}): RequestHandler {
  return rateLimit({
    ...BASE,
    ...limit,
    skipSuccessfulRequests: options.failuresOnly ?? false,
    keyGenerator: (req) => (req.auth ? `user:${req.auth.userId}` : `ip:${ipKeyGenerator(req.ip ?? "")}`),
  });
}
