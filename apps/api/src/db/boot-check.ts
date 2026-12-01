import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "./schema.ts";
import type { TlsInfo } from "./pool.ts";
import type { Db } from "./types.ts";

/** Supabase API roles that must hold nothing on our objects (PostgREST / Realtime stay closed). */
export const SUPABASE_API_ROLES = ["anon", "authenticated", "service_role"] as const;

/** Every privilege an API role holds on tables, columns, sequences, schemas, or functions we own. */
export const API_ROLE_PRIVILEGES_SQL = `
  WITH ours(nspname) AS (VALUES ('public'), ('app'), ('app_private'), ('reporting'), ('drizzle'))
  SELECT g.rolname AS grantee, 'table' AS kind, c.relname AS object, a.privilege_type AS privilege
  FROM pg_class AS c
  JOIN pg_namespace AS n ON n.oid = c.relnamespace AND n.nspname IN (SELECT nspname FROM ours)
  CROSS JOIN LATERAL aclexplode(c.relacl) AS a
  JOIN pg_roles AS g ON g.oid = a.grantee
  WHERE g.rolname = ANY($1::text[])
  UNION ALL
  SELECT g.rolname, 'column', c.relname || '.' || att.attname, a.privilege_type
  FROM pg_attribute AS att
  JOIN pg_class AS c ON c.oid = att.attrelid
  JOIN pg_namespace AS n ON n.oid = c.relnamespace AND n.nspname IN (SELECT nspname FROM ours)
  CROSS JOIN LATERAL aclexplode(att.attacl) AS a
  JOIN pg_roles AS g ON g.oid = a.grantee
  WHERE g.rolname = ANY($1::text[])
  UNION ALL
  SELECT g.rolname, 'schema', n.nspname, a.privilege_type
  FROM pg_namespace AS n
  CROSS JOIN LATERAL aclexplode(n.nspacl) AS a
  JOIN pg_roles AS g ON g.oid = a.grantee
  WHERE n.nspname IN (SELECT nspname FROM ours) AND g.rolname = ANY($1::text[])
  UNION ALL
  SELECT g.rolname, 'function', p.proname, a.privilege_type
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace AND n.nspname IN (SELECT nspname FROM ours)
  CROSS JOIN LATERAL aclexplode(p.proacl) AS a
  JOIN pg_roles AS g ON g.oid = a.grantee
  WHERE g.rolname = ANY($1::text[])`;

/** The 34 tables declared in src/db/schema.ts. */
export const EXPECTED_PUBLIC_TABLES: readonly string[] = (Object.values(schema) as unknown[])
  .filter((value): value is PgTable => is(value, PgTable))
  .map((table) => getTableConfig(table).name)
  .sort();

export type BootCheckOptions = {
  db: Db;
  /** Production passes a probe of a live pooled connection; tests against PGlite omit it. */
  probeTls?: () => Promise<TlsInfo>;
};

export class BootCheckError extends Error {
  readonly failures: string[];
  constructor(failures: string[]) {
    super(`Boot check failed:\n  - ${failures.join("\n  - ")}`);
    this.name = "BootCheckError";
    this.failures = failures;
  }
}

/**
 * Runs before the HTTP port is bound. Any failure means the database is not in the state the
 * request path's security model assumes, so the server must refuse to start.
 */
export async function bootCheck({ db, probeTls }: BootCheckOptions): Promise<void> {
  const failures: string[] = [];

  if (probeTls) {
    const tls = await probeTls();
    if (!tls.encrypted || !tls.authorized || tls.protocol !== "TLSv1.3") {
      failures.push(`database connection is not verified TLS 1.3 (${JSON.stringify(tls)})`);
    }
  }

  const client = await db.connect();
  try {
    const { rows: tables } = await client.query<{
      relname: string;
      rls: boolean;
      forced: boolean;
      partition: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced, c.relispartition AS partition
       FROM pg_class AS c
       JOIN pg_namespace AS n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`,
    );

    const base = new Set(tables.filter((t) => !t.partition).map((t) => t.relname));
    const missing = EXPECTED_PUBLIC_TABLES.filter((name) => !base.has(name));
    const unexpected = [...base].filter((name) => !EXPECTED_PUBLIC_TABLES.includes(name));
    if (missing.length > 0) failures.push(`missing public tables: ${missing.join(", ")}`);
    if (unexpected.length > 0) failures.push(`unexpected public tables: ${unexpected.join(", ")}`);

    const unforced = tables.filter((t) => !t.rls || !t.forced).map((t) => t.relname);
    if (unforced.length > 0) failures.push(`RLS not enabled + forced on: ${unforced.join(", ")}`);

    const { rows: grants } = await client.query<{ grantee: string; kind: string; object: string; privilege: string }>(
      API_ROLE_PRIVILEGES_SQL,
      [SUPABASE_API_ROLES],
    );
    if (grants.length > 0) {
      const sample = grants.slice(0, 5).map((g) => `${g.grantee} ${g.privilege} on ${g.kind} ${g.object}`);
      failures.push(`Supabase API roles hold ${grants.length} privilege(s), e.g. ${sample.join("; ")}`);
    }

    // The approval workflow's anti-collusion locks live in triggers; without them an ASM could rename an
    // approved doctor or move its pin. Refuse to serve if they are missing or disabled.
    const { rows: guards } = await client.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger
       WHERE NOT tgisinternal AND tgenabled = 'O'
         AND tgname IN ('doctors_guard_update', 'chemists_guard_update', 'doctors_assign_code', 'chemists_assign_code',
                        'doctors_code_immutable', 'chemists_code_immutable')`,
    );
    if (guards.length !== 6) failures.push(`entity guard / code triggers missing or disabled (found ${guards.length} of 6)`);

    // Route planning rules the policies cannot express: the midnight-IST ASM cutoff, ACTIVE-in-MR-Area targets,
    // navigation only on the route date, and visit-number-correct frozen questionnaires (migration 0010).
    const { rows: routeGuards } = await client.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger
       WHERE NOT tgisinternal AND tgenabled = 'O'
         AND tgname IN ('route_plans_guard', 'route_plan_stops_guard', 'route_stop_targets_guard',
                        'questionnaire_instances_guard')`,
    );
    if (routeGuards.length !== 4) {
      failures.push(`route planning guard triggers missing or disabled (found ${routeGuards.length} of 4)`);
    }
  } finally {
    client.release();
  }

  if (failures.length > 0) throw new BootCheckError(failures);
}
