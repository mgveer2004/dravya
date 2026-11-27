/**
 * The minimal client surface the API needs. Production wraps `pg.Pool` (src/db/pool.ts); the
 * integration tests wrap PGlite, so the same session / route code runs in both.
 */
export type QueryResult<R> = {
  rows: R[];
  rowCount: number | null;
};

export interface DbClient {
  query<R extends object = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<QueryResult<R>>;
  /** `true` destroys the connection instead of returning it to the pool. */
  release(destroy?: boolean): void;
}

export interface Db {
  connect(): Promise<DbClient>;
}

/** Shape of errors raised by both `pg` and PGlite. */
export type PgError = Error & { code?: string; constraint?: string };

export function isPgError(err: unknown, code?: string): err is PgError {
  return err instanceof Error && typeof (err as PgError).code === "string" && (!code || (err as PgError).code === code);
}
