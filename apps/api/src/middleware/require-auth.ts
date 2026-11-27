import type { Request, RequestHandler } from "express";
import type { AuthContext, JwtService } from "../auth/jwt.ts";
import { HttpError } from "../http/errors.ts";

const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;

/** Tokens are accepted only from the Authorization header, never from query strings or bodies. */
export function requireAuth(jwt: JwtService): RequestHandler {
  return (req, _res, next) => {
    const match = BEARER.exec(req.headers.authorization ?? "");
    if (!match?.[1]) throw new HttpError(401, "UNAUTHORIZED");
    req.auth = jwt.verify(match[1]);
    next();
  };
}

export function authOf(req: Request): AuthContext {
  if (!req.auth) throw new HttpError(401, "UNAUTHORIZED");
  return req.auth;
}
