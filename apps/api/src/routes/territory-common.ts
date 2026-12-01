import { HttpError } from "../http/errors.ts";
import { isPgError, type DbClient } from "../db/types.ts";

/** Escapes LIKE metacharacters so ?search= is always a literal substring match. */
export const likeContains = (term: string) => `%${term.replace(/[\\%_]/g, "\\$&")}%`;

export type Page<T> = { items: T[]; next_cursor: string | null };

/** Rows are fetched with LIMIT limit + 1; the extra row only signals that another page exists. */
export function toPage<T extends { id: string }>(rows: T[], limit: number): Page<T> {
  const items = rows.slice(0, limit);
  return { items, next_cursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
}

/**
 * Maps database failures to stable client codes. `map` is keyed by SQLSTATE or by constraint name;
 * an RLS / privilege denial (42501) that no pre-check caught becomes a plain 403, never a 500.
 */
export function translateDbError(err: unknown, map: Readonly<Record<string, HttpError>> = {}): unknown {
  if (!isPgError(err)) return err;
  const byConstraint = err.constraint ? map[err.constraint] : undefined;
  if (byConstraint) return byConstraint;
  const byCode = err.code ? map[err.code] : undefined;
  if (byCode) return byCode;
  if (err.code === "42501") return new HttpError(403, "FORBIDDEN");
  return err;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Keyset cursors are the id of the last row of the previous page; anything else is a clean 400. */
export function uuidCursor(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  if (!UUID_PATTERN.test(cursor)) {
    throw new HttpError(400, "VALIDATION_ERROR", [{ path: "cursor", message: "Invalid cursor" }]);
  }
  return cursor;
}

/** Serializes writers that derive a value from existing rows (next Area sequence, next ZONE n). */
export async function lockKey(client: DbClient, key: string): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
}

export type AreaDto = {
  id: string;
  code: string;
  name: string;
  city_id: string;
  zone_id: string | null;
  created_at: Date | string;
};

export const AREA_COLUMNS = "a.id, a.code, a.name, a.city_id, a.zone_id, a.created_at";

export type PersonDto = { id: string; full_name: string; employee_code: string | null };

export const personOf = (id: string | null, name: string | null, code: string | null): PersonDto | null =>
  id && name ? { id, full_name: name, employee_code: code } : null;
