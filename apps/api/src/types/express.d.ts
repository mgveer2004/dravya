import type { AuthContext } from "../auth/jwt.ts";

declare global {
  namespace Express {
    interface Request {
      /** Set by requireAuth from a verified access token. */
      auth?: AuthContext;
    }
  }
}

export {};
