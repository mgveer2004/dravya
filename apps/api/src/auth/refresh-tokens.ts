import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Role } from "@dravya/shared";
import type { CookieOptions } from "express";
import type { DbClient } from "../db/types.ts";

/** Idle refresh tokens die after 30 days; every rotation hands out a fresh 30-day token. */
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

export const REFRESH_COOKIE_NAME = "dravya_refresh";

/** HttpOnly + Secure + SameSite=Lax, scoped to the auth endpoints so it is never sent to any other API route. */
export const REFRESH_COOKIE_OPTIONS: CookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  path: "/api/auth",
};

/** 32 random bytes → 43 base64url characters. Only its SHA-256 is ever stored. */
export const newRefreshTokenValue = (): string => randomBytes(32).toString("base64url");

export const hashRefreshToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export type IssuedRefreshToken = { token: string; familyId: string; expiresAt: Date };

/** Starts a new family (login) or extends one (rotation). Must run in an app_admin transaction. */
export async function issueRefreshToken(
  client: DbClient,
  userId: string,
  familyId: string = randomUUID(),
): Promise<IssuedRefreshToken> {
  const token = newRefreshTokenValue();
  const { rows } = await client.query<{ expires_at: Date | string }>(
    `INSERT INTO public.refresh_tokens (user_id, family_id, token_hash, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(secs => $4::int))
     RETURNING expires_at`,
    [userId, familyId, hashRefreshToken(token), REFRESH_TOKEN_TTL_SECONDS],
  );
  const row = rows[0];
  if (!row) throw new Error("INSERT ... RETURNING produced no row");
  return { token, familyId, expiresAt: new Date(row.expires_at) };
}

export type RotationResult =
  | { kind: "rotated"; userId: string; role: Role; refresh: IssuedRefreshToken }
  | { kind: "unknown" }
  | { kind: "expired" }
  /** An already-rotated token came back: the whole family has been revoked. */
  | { kind: "reused"; userId: string }
  /** The owner is no longer ACTIVE: the family has been revoked. */
  | { kind: "inactive"; status: "SUSPENDED" | "EXITED" };

type TokenRow = {
  id: string;
  user_id: string;
  family_id: string;
  expired: boolean;
  revoked: boolean;
  role: Role;
  status: string;
};

const revokeFamily = (client: DbClient, familyId: string) =>
  client.query("UPDATE public.refresh_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL", [familyId]);

/**
 * One-time-use rotation. The row is locked, so two concurrent presentations of the same token serialize and the
 * loser sees it as already rotated (= reuse). Verdicts that revoke state are returned, not thrown, so the caller's
 * transaction still commits the revocation before it answers 401.
 */
export async function rotateRefreshToken(client: DbClient, presented: string): Promise<RotationResult> {
  const { rows } = await client.query<TokenRow>(
    `SELECT rt.id, rt.user_id, rt.family_id,
            rt.expires_at <= now() AS expired, rt.revoked_at IS NOT NULL AS revoked,
            u.role, u.status
     FROM public.refresh_tokens AS rt
     JOIN public.users AS u ON u.id = rt.user_id
     WHERE rt.token_hash = $1
     FOR UPDATE OF rt`,
    [hashRefreshToken(presented)],
  );
  const row = rows[0];
  if (!row) return { kind: "unknown" };

  if (row.revoked) {
    await revokeFamily(client, row.family_id);
    return { kind: "reused", userId: row.user_id };
  }
  if (row.status !== "ACTIVE") {
    await revokeFamily(client, row.family_id);
    return { kind: "inactive", status: row.status === "EXITED" ? "EXITED" : "SUSPENDED" };
  }
  if (row.expired) {
    await revokeFamily(client, row.family_id);
    return { kind: "expired" };
  }

  await client.query("UPDATE public.refresh_tokens SET revoked_at = now() WHERE id = $1", [row.id]);
  const refresh = await issueRefreshToken(client, row.user_id, row.family_id);
  return { kind: "rotated", userId: row.user_id, role: row.role, refresh };
}

/** Logout: revokes every token in the presented token's family. Unknown tokens are a silent no-op. */
export async function revokeFamilyOf(client: DbClient, presented: string): Promise<void> {
  await client.query(
    `UPDATE public.refresh_tokens SET revoked_at = now()
     WHERE revoked_at IS NULL
       AND family_id = (SELECT family_id FROM public.refresh_tokens WHERE token_hash = $1)`,
    [hashRefreshToken(presented)],
  );
}
