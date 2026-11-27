import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { postgis } from "@electric-sql/pglite-postgis";
import type { Db, DbClient } from "../../src/db/types.ts";

const MIGRATIONS = new URL("../../drizzle/", import.meta.url);

/** pgvector, pg_cron and pg_net do not exist in PGlite; cron is stubbed with the columns we use. */
const UNSUPPORTED_EXTENSIONS = /^\s*CREATE EXTENSION IF NOT EXISTS (vector|pg_cron|pg_net)\b.*$/gim;
const CRON_STUB = `
  CREATE SCHEMA IF NOT EXISTS cron;
  CREATE TABLE cron.job (
    jobid bigserial,
    jobname text PRIMARY KEY,
    schedule text NOT NULL,
    command text NOT NULL,
    active boolean NOT NULL DEFAULT true
  );
  CREATE FUNCTION cron.schedule(n text, s text, c text) RETURNS bigint LANGUAGE sql AS $$
    INSERT INTO cron.job (jobname, schedule, command) VALUES (n, s, c)
    ON CONFLICT (jobname) DO UPDATE SET schedule = EXCLUDED.schedule, command = EXCLUDED.command, active = true
    RETURNING jobid
  $$;
  CREATE FUNCTION cron.unschedule(n text) RETURNS boolean LANGUAGE sql AS $$
    DELETE FROM cron.job WHERE jobname = n RETURNING true
  $$;
`;

export type TestDatabase = { pg: PGlite; db: Db; close: () => Promise<void> };

/** A throwaway in-memory Postgres 17 with every journaled migration applied, exactly as drizzle splits them. */
export async function createTestDatabase(): Promise<TestDatabase> {
  const pg = new PGlite({ extensions: { postgis, pgcrypto } });
  await pg.exec(CRON_STUB);

  const journal = JSON.parse(readFileSync(new URL("meta/_journal.json", MIGRATIONS), "utf8")) as {
    entries: Array<{ tag: string }>;
  };
  for (const { tag } of journal.entries) {
    const sql = readFileSync(new URL(`${tag}.sql`, MIGRATIONS), "utf8").replace(UNSUPPORTED_EXTENSIONS, "");
    for (const [index, statement] of sql.split("--> statement-breakpoint").entries()) {
      if (!statement.trim()) continue;
      try {
        await pg.exec(statement);
      } catch (err) {
        throw new Error(`${tag} statement #${index} failed: ${(err as Error).message}`, { cause: err });
      }
    }
  }

  return { pg, db: serializedDb(pg), close: () => pg.close() };
}

/**
 * PGlite is one backend session, so "connections" are handed out one at a time; a transaction
 * can never interleave with another. The API never holds two connections at once, so this cannot
 * deadlock.
 */
function serializedDb(pg: PGlite): Db {
  let tail: Promise<void> = Promise.resolve();
  return {
    async connect(): Promise<DbClient> {
      let unlock!: () => void;
      const previous = tail;
      tail = new Promise((resolve) => (unlock = resolve));
      await previous;

      let released = false;
      return {
        async query(text, params) {
          if (released) throw new Error("query on a released test connection");
          const result = await pg.query(text, params as unknown[] | undefined);
          return { rows: result.rows as never[], rowCount: result.affectedRows ?? result.rows.length };
        },
        release() {
          if (released) return;
          released = true;
          unlock();
        },
      };
    },
  };
}
