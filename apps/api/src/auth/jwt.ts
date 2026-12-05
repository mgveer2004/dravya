import { createHmac, timingSafeEqual } from "node:crypto";
import { RoleSchema, type Role } from "@dravya/shared";
import { z } from "zod";
import { HttpError } from "../http/errors.ts";

/** Short-lived: continuity comes from the rotating refresh token (src/routes/auth.ts), not a long access token. */
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const ISSUER = "dravya-api";
const AUDIENCE = "dravya";
const CLOCK_SKEW_SECONDS = 60;

const HEADER = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");

/** iss/aud pin tokens to this API, so an HS256 token minted elsewhere with the same secret is rejected. */
const ClaimsSchema = z.strictObject({
  sub: z.uuid(),
  role: RoleSchema,
  iss: z.literal(ISSUER),
  aud: z.literal(AUDIENCE),
  iat: z.number().int(),
  exp: z.number().int(),
});

export type AuthContext = { userId: string; role: Role };

export type JwtService = {
  sign(subject: AuthContext): { token: string; expiresAt: Date };
  /** Throws 401 TOKEN_EXPIRED for an expired but otherwise valid token, 401 UNAUTHORIZED for anything else. */
  verify(token: string): AuthContext;
  /** Same checks as `verify`, plus the token's expiry (long-lived WebSocket sessions close when it passes). */
  verifyWithExpiry(token: string): AuthContext & { expiresAt: Date };
};

export function createJwtService(secret: string, now: () => number = Date.now): JwtService {
  if (secret.length < 64) throw new Error("JWT secret must be at least 64 characters");
  const key = Buffer.from(secret, "utf8");
  const mac = (input: string) => createHmac("sha256", key).update(input).digest();

  function verifyClaims(token: string): AuthContext & { expiresAt: Date } {
    const unauthorized = new HttpError(401, "UNAUTHORIZED");
    const parts = token.split(".");
    if (parts.length !== 3) throw unauthorized;
    const [header, payload, signature] = parts as [string, string, string];

    // Only our exact header is accepted: no alg "none", no algorithm confusion.
    if (header !== HEADER) throw unauthorized;
    const expected = mac(`${header}.${payload}`);
    const given = Buffer.from(signature, "base64url");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw unauthorized;

    let claims: z.infer<typeof ClaimsSchema>;
    try {
      claims = ClaimsSchema.parse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
    } catch {
      throw unauthorized;
    }

    const nowSeconds = Math.floor(now() / 1000);
    if (claims.iat > nowSeconds + CLOCK_SKEW_SECONDS || claims.exp <= claims.iat) throw unauthorized;
    if (claims.exp <= nowSeconds) throw new HttpError(401, "TOKEN_EXPIRED");

    return { userId: claims.sub, role: claims.role, expiresAt: new Date(claims.exp * 1000) };
  }

  return {
    sign({ userId, role }) {
      const iat = Math.floor(now() / 1000);
      const exp = iat + ACCESS_TOKEN_TTL_SECONDS;
      const payload = Buffer.from(
        JSON.stringify({ sub: userId, role, iss: ISSUER, aud: AUDIENCE, iat, exp }),
      ).toString("base64url");
      const signingInput = `${HEADER}.${payload}`;
      return { token: `${signingInput}.${mac(signingInput).toString("base64url")}`, expiresAt: new Date(exp * 1000) };
    },

    verify(token) {
      const { userId, role } = verifyClaims(token);
      return { userId, role };
    },

    verifyWithExpiry: verifyClaims,
  };
}