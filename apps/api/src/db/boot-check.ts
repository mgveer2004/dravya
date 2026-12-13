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

/** The 37 tables declared in src/db/schema.ts. */
export const EXPECTED_PUBLIC_TABLES: readonly string[] = (Object.values(schema) as unknown[])
  .filter((value): value is PgTable => is(value, PgTable))
  .map((table) => getTableConfig(table).name)
  .sort();

export type BootCheckOptions = {
  db: Db;
  /** Production passes a probe of a live pooled connection; tests against PGlite omit it. */
  probeTls?: () => Promise<TlsInfo>;
  /**
   * Production (split DATABASE_URL_REQUEST / DATABASE_URL_ADMIN): refuse to start when the pool logs in as a role
   * that is a superuser, bypasses RLS, or owns any relation. Left off for PGlite, whose only role is a superuser.
   */
  requireLeastPrivilegeLogin?: boolean;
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
 * Failures for the role this connection actually logs in as (`session_user`, which `SET ROLE` never changes). A
 * runtime login that is rolsuper / rolbypassrls / a table owner makes forced RLS meaningless, because the app role
 * a transaction drops into is the only thing standing between a SQL bug and every row.
 */
export async function leastPrivilegeLoginFailures(db: Db, label: string): Promise<string[]> {
  const client = await db.connect();
  try {
    const { rows } = await client.query<{ name: string; rolsuper: boolean; rolbypassrls: boolean; owns: boolean }>(
      `SELECT r.rolname AS name, r.rolsuper, r.rolbypassrls,
              EXISTS (SELECT 1 FROM pg_class AS c WHERE c.relowner = r.oid) AS owns
       FROM pg_roles AS r
       WHERE r.rolname = session_user`,
    );
    const login = rows[0];
    if (!login) return [`${label} pool: session_user is not visible in pg_roles`];
    const problems = [
      login.rolsuper ? "is a superuser" : null,
      login.rolbypassrls ? "has BYPASSRLS" : null,
      login.owns ? "owns relations" : null,
    ].filter((p): p is string => p !== null);
    return problems.length === 0
      ? []
      : [`${label} pool logs in as "${login.name}", which ${problems.join(" and ")}; use a zero-privilege login role (migration 0012)`];
  } finally {
    client.release();
  }
}

/**
 * Runs before the HTTP port is bound. Any failure means the database is not in the state the
 * request path's security model assumes, so the server must refuse to start.
 */
export async function bootCheck({ db, probeTls, requireLeastPrivilegeLogin }: BootCheckOptions): Promise<void> {
  const failures: string[] = [];

  if (requireLeastPrivilegeLogin) failures.push(...(await leastPrivilegeLoginFailures(db, "request")));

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

    // Field execution + offline sync rules (migration 0011): server-stamped recorded_at / sync lag, started-route
    // visits, trigger-maintained is_latest, verified joint-visit cards, and the visit-count trigger that is the
    // only writer of total_visit_count (app_request holds no UPDATE on it).
    const { rows: fieldGuards } = await client.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger
       WHERE NOT tgisinternal AND tgenabled = 'O'
         AND tgname IN ('visits_derive_deviation', 'visits_increment_visit_count', 'visits_guard',
                        'location_pings_append_only', 'location_pings_stamp', 'location_pings_maintain_latest',
                        'field_alerts_stamp', 'consent_records_stamp', 'joint_visit_cards_guard',
                        'visits_reject_invalidates_form')`,
    );
    if (fieldGuards.length !== 10) {
      failures.push(`field execution guard triggers missing or disabled (found ${fieldGuards.length} of 10)`);
    }

    // Revisitable diverts (migration 0017): only an MR_DIVERTED visit may be revised (outcome columns only), and a
    // met revisit is counted exactly once.
    const { rows: revisitGuards } = await client.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger
       WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN ('visits_revisit_guard', 'visits_count_revisit')`,
    );
    if (revisitGuards.length !== 2) {
      failures.push(`visit revisit guard triggers missing or disabled (found ${revisitGuards.length} of 2)`);
    }

    // Shelf Stock (migration 0011): the products catalog is CEO-managed (app_request reads only) and
    // visit_stock_checks is append-only for the request path; chemists' customer_status is writable but its
    // conversion stamp is server-owned.
    const {
      rows: [stockPrivs],
    } = await client.query<{ products_write: boolean; stock_mutate: boolean; stamp_write: boolean; status_write: boolean }>(
      `SELECT has_table_privilege('app_request', 'public.products', 'INSERT')
                OR has_table_privilege('app_request', 'public.products', 'UPDATE')
                OR has_table_privilege('app_request', 'public.products', 'DELETE') AS products_write,
              has_table_privilege('app_request', 'public.visit_stock_checks', 'UPDATE')
                OR has_table_privilege('app_request', 'public.visit_stock_checks', 'DELETE') AS stock_mutate,
              has_column_privilege('app_request', 'public.chemists', 'converted_to_existing_at', 'UPDATE') AS stamp_write,
              has_column_privilege('app_request', 'public.chemists', 'customer_status', 'UPDATE') AS status_write`,
    );
    if (!stockPrivs || stockPrivs.products_write || stockPrivs.stock_mutate || stockPrivs.stamp_write || !stockPrivs.status_write) {
      failures.push(`shelf stock / customer lifecycle privileges are wrong (${JSON.stringify(stockPrivs)})`);
    }
  } finally {
    client.release();
  }

  if (failures.length > 0) throw new BootCheckError(failures);
}
