/**
 * Read-only live security audit (runs inside BEGIN READ ONLY; never writes). Exits 1 on any failure.
 *
 *   pnpm --filter api db:audit
 */
import { ROUTE_AUTO_CLOSE_CRON_UTC, ROUTE_AUTO_CLOSE_LABEL_IST, ROUTE_AUTO_CLOSE_UTC_LABEL } from "@dravya/shared";
import pg from "pg";
import { logger } from "../logger.ts";
import { pgConnectionParams } from "./connection.ts";

const APP_ROLES = ["app_request", "app_import_matcher", "app_reporting", "app_admin"] as const;
const API_ROLES = ["anon", "authenticated", "service_role"] as const;
const EXPECTED_PUBLIC_TABLES = 51;
/** Zero-privilege runtime logins (migration 0012) and the single constrained role each may SET ROLE into. */
const LOGIN_ROLES = [
  { login: "dravya_api_request", target: "app_request" },
  { login: "dravya_api_admin", target: "app_admin" },
] as const;

interface CheckResult {
  check: string;
  pass: boolean;
  detail: unknown;
}

async function main(): Promise<void> {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error("MIGRATION_DATABASE_URL is not set.");

  const client = new pg.Client({ ...pgConnectionParams(url, "5432"), connectionTimeoutMillis: 10_000 });
  await client.connect();
  const results: CheckResult[] = [];
  const record = (check: string, pass: boolean, detail: unknown) => results.push({ check, pass, detail });
  const rows = async <T extends pg.QueryResultRow>(text: string, values: unknown[] = []) =>
    (await client.query<T>(text, values)).rows;
  /** Runs a probe that is expected to fail without aborting the read-only transaction. */
  const probe = async (text: string, values: unknown[] = []): Promise<string | null> => {
    await client.query("SAVEPOINT audit_probe");
    try {
      await client.query(text, values);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    } finally {
      await client.query("ROLLBACK TO SAVEPOINT audit_probe");
    }
  };

  try {
    await client.query("BEGIN READ ONLY");

    const [server] = await rows<{ version: string; ro: string }>(
      "SELECT current_setting('server_version') AS version, current_setting('transaction_read_only') AS ro",
    );
    record("audit transaction is read-only", server?.ro === "on", server);

    // 1. RLS enabled + forced on every public table (and on every pii_access_audit partition).
    const tables = await rows<{ relname: string; rls: boolean; forced: boolean; partition: boolean }>(`
      SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced, c.relispartition AS partition
      FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      ORDER BY c.relname`);
    const logical = tables.filter((t) => !t.partition);
    const partitions = tables.filter((t) => t.partition);
    const unprotected = tables.filter((t) => !(t.rls && t.forced)).map((t) => t.relname);
    record(`public has exactly ${EXPECTED_PUBLIC_TABLES} tables`, logical.length === EXPECTED_PUBLIC_TABLES, {
      tables: logical.length,
      partitions: partitions.map((p) => p.relname),
    });
    record("every public table + partition has ENABLE + FORCE RLS", unprotected.length === 0, {
      checked: tables.length,
      unprotected,
    });

    // 2. Constrained app roles.
    const roles = await rows<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean; rolcanlogin: boolean; owned: number }>(
      `SELECT r.rolname, r.rolsuper, r.rolbypassrls, r.rolcanlogin,
              (SELECT count(*)::int FROM pg_class AS c WHERE c.relowner = r.oid) AS owned
       FROM pg_roles AS r WHERE r.rolname = ANY($1::text[]) ORDER BY r.rolname`,
      [APP_ROLES],
    );
    record("all 4 app roles exist", roles.length === APP_ROLES.length, roles.map((r) => r.rolname));
    for (const r of roles) {
      record(
        `${r.rolname}: no SUPERUSER / BYPASSRLS / LOGIN, owns 0 relations`,
        !r.rolsuper && !r.rolbypassrls && !r.rolcanlogin && r.owned === 0,
        r,
      );
    }
    // PG16+ keeps one membership row per grantor (the CREATEROLE self-grant carries ADMIN only).
    const membership = await rows<{ role: string; can_set: boolean; inherits: boolean; admin: boolean }>(
      `SELECT g.rolname AS role, bool_or(m.set_option) AS can_set, bool_or(m.inherit_option) AS inherits,
              bool_or(m.admin_option) AS admin
       FROM pg_auth_members AS m
       JOIN pg_roles AS g ON g.oid = m.roleid
       JOIN pg_roles AS u ON u.oid = m.member
       WHERE u.rolname = 'postgres' AND g.rolname = ANY($1::text[])
       GROUP BY g.rolname ORDER BY g.rolname`,
      [APP_ROLES],
    );
    record(
      "postgres can SET (but does not INHERIT) each app role",
      membership.length === APP_ROLES.length && membership.every((m) => m.can_set && !m.inherits),
      membership,
    );

    // 2b. Zero-privilege runtime LOGIN roles (migration 0012, H1): SET-only members of exactly one app_* role.
    const loginRoles = await rows<{
      rolname: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcanlogin: boolean;
      rolinherit: boolean;
      rolcreaterole: boolean;
      rolcreatedb: boolean;
      rolreplication: boolean;
      owned: number;
      member_of: string[] | null;
    }>(
      `SELECT r.rolname, r.rolsuper, r.rolbypassrls, r.rolcanlogin, r.rolinherit, r.rolcreaterole, r.rolcreatedb,
              r.rolreplication,
              (SELECT count(*)::int FROM pg_class AS c WHERE c.relowner = r.oid) AS owned,
              (SELECT array_agg(g.rolname || ':set=' || m.set_option::text || ':inherit=' || m.inherit_option::text ORDER BY g.rolname)
               FROM pg_auth_members AS m JOIN pg_roles AS g ON g.oid = m.roleid WHERE m.member = r.oid) AS member_of
       FROM pg_roles AS r WHERE r.rolname = ANY($1::text[]) ORDER BY r.rolname`,
      [LOGIN_ROLES.map((l) => l.login)],
    );
    record("both API login roles exist (dravya_api_request, dravya_api_admin)", loginRoles.length === LOGIN_ROLES.length, loginRoles.map((r) => r.rolname));
    for (const { login, target } of LOGIN_ROLES) {
      const r = loginRoles.find((row) => row.rolname === login);
      record(
        `${login}: LOGIN, no SUPERUSER / BYPASSRLS / INHERIT / CREATEROLE / CREATEDB / REPLICATION, owns 0 relations, member only of ${target} (SET, no INHERIT)`,
        !!r &&
          r.rolcanlogin &&
          !r.rolsuper &&
          !r.rolbypassrls &&
          !r.rolinherit &&
          !r.rolcreaterole &&
          !r.rolcreatedb &&
          !r.rolreplication &&
          r.owned === 0 &&
          r.member_of?.length === 1 &&
          r.member_of[0] === `${target}:set=true:inherit=false`,
        r ?? "missing",
      );
    }
    const [loginPrivs] = await rows<{ table_privs: number; bootstrap_exec: boolean; schema_usage: boolean }>(
      `SELECT (SELECT count(*)::int FROM pg_class AS c
              CROSS JOIN LATERAL aclexplode(c.relacl) AS a
              JOIN pg_roles AS g ON g.oid = a.grantee
              WHERE g.rolname = ANY($1::text[])) AS table_privs,
             bool_and(has_function_privilege(l, f, 'EXECUTE')) AS bootstrap_exec,
             bool_and(has_schema_privilege(l, 'app', 'USAGE') AND has_schema_privilege(l, 'app_private', 'USAGE')) AS schema_usage
       FROM unnest($1::text[]) AS l
       CROSS JOIN unnest(ARRAY['app.begin_session(uuid, text)', 'app_private.bind_session_context(uuid, text)',
                               'app.begin_service_session(text)']) AS f`,
      [LOGIN_ROLES.map((l) => l.login)],
    );
    record(
      "API login roles hold no table privileges of their own, and can execute only the session bootstrap",
      !!loginPrivs && loginPrivs.table_privs === 0 && loginPrivs.bootstrap_exec && loginPrivs.schema_usage,
      loginPrivs,
    );

    // 2c. Rotating refresh tokens + suspension provenance (migration 0012, H2 / M1).
    const [refreshShape] = await rows<{
      forced: boolean;
      admin_only: boolean;
      hash_unique: boolean;
      status_columns: number;
      closure_admin_select: boolean;
    }>(`
      SELECT (SELECT c.relrowsecurity AND c.relforcerowsecurity FROM pg_class AS c WHERE c.oid = 'public.refresh_tokens'::regclass) AS forced,
             NOT (SELECT bool_or(has_table_privilege(r, 'public.refresh_tokens', 'SELECT'))
                  FROM unnest(ARRAY['app_request', 'app_reporting', 'app_import_matcher', 'anon', 'authenticated']) AS r
                  WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r))
               AND has_table_privilege('app_admin', 'public.refresh_tokens', 'INSERT')
               AND has_table_privilege('app_admin', 'public.refresh_tokens', 'UPDATE') AS admin_only,
             EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.refresh_tokens'::regclass
                       AND contype = 'u' AND pg_get_constraintdef(oid) = 'UNIQUE (token_hash)') AS hash_unique,
             (SELECT count(*)::int FROM pg_attribute WHERE attrelid = 'public.users'::regclass AND NOT attisdropped
                AND attname IN ('status_changed_by', 'status_changed_by_role')) AS status_columns,
             has_table_privilege('app_admin', 'public.user_hierarchy_closure', 'SELECT') AS closure_admin_select`);
    record(
      "refresh_tokens: FORCE RLS, app_admin-only, UNIQUE token_hash; users.status_changed_by(_role) present; app_admin reads the hierarchy closure",
      !!refreshShape &&
        refreshShape.forced &&
        refreshShape.admin_only &&
        refreshShape.hash_unique &&
        refreshShape.status_columns === 2 &&
        refreshShape.closure_admin_select,
      refreshShape,
    );

    // 3. Supabase API roles hold nothing on our objects.
    const grants = await rows<{ grantee: string; kind: string; object: string; privilege: string }>(
      `SELECT g.rolname AS grantee, 'table' AS kind, c.relname AS object, a.privilege_type AS privilege
       FROM pg_class AS c
       JOIN pg_namespace AS n ON n.oid = c.relnamespace
       CROSS JOIN LATERAL aclexplode(c.relacl) AS a
       JOIN pg_roles AS g ON g.oid = a.grantee
       WHERE n.nspname IN ('public', 'app', 'app_private', 'reporting', 'drizzle') AND g.rolname = ANY($1::text[])
       UNION ALL
       SELECT g.rolname, 'column', c.relname || '.' || att.attname, a.privilege_type
       FROM pg_attribute AS att
       JOIN pg_class AS c ON c.oid = att.attrelid
       JOIN pg_namespace AS n ON n.oid = c.relnamespace
       CROSS JOIN LATERAL aclexplode(att.attacl) AS a
       JOIN pg_roles AS g ON g.oid = a.grantee
       WHERE n.nspname IN ('public', 'app', 'app_private', 'reporting', 'drizzle') AND g.rolname = ANY($1::text[])
       UNION ALL
       SELECT g.rolname, 'schema', n.nspname, a.privilege_type
       FROM pg_namespace AS n
       CROSS JOIN LATERAL aclexplode(n.nspacl) AS a
       JOIN pg_roles AS g ON g.oid = a.grantee
       WHERE n.nspname IN ('public', 'app', 'app_private', 'reporting', 'drizzle') AND g.rolname = ANY($1::text[])
       UNION ALL
       SELECT g.rolname, 'function', p.proname, a.privilege_type
       FROM pg_proc AS p
       JOIN pg_namespace AS n ON n.oid = p.pronamespace
       CROSS JOIN LATERAL aclexplode(p.proacl) AS a
       JOIN pg_roles AS g ON g.oid = a.grantee
       WHERE n.nspname IN ('public', 'app', 'app_private', 'reporting') AND g.rolname = ANY($1::text[])`,
      [API_ROLES],
    );
    for (const role of API_ROLES) {
      const mine = grants.filter((g) => g.grantee === role);
      const byKind = Object.fromEntries(
        ["table", "column", "schema", "function"].map((k) => [k, mine.filter((g) => g.kind === k).length]),
      );
      record(`${role}: 0 privileges on tables/columns/schemas/functions in our schemas`, mine.length === 0, {
        ...byKind,
        sample: mine.slice(0, 5),
      });
    }
    const defaults = await rows<{ schema: string; objtype: string; acl: string }>(
      `SELECT coalesce(n.nspname, '<all>') AS schema, d.defaclobjtype AS objtype, d.defaclacl::text AS acl
       FROM pg_default_acl AS d LEFT JOIN pg_namespace AS n ON n.oid = d.defaclnamespace
       WHERE d.defaclrole = 'postgres'::regrole AND (n.nspname IS NULL OR n.nspname = 'public')
         AND EXISTS (SELECT 1 FROM aclexplode(d.defaclacl) AS a WHERE a.grantee::regrole::text = ANY($1::text[]))`,
      [API_ROLES],
    );
    record("future postgres-created public objects grant nothing to API roles", defaults.length === 0, defaults);

    for (const role of ["anon", "authenticated"] as const) {
      const switchErr = await probe(`SET LOCAL ROLE ${role}`);
      if (switchErr) {
        record(`live probe as ${role}`, true, `skipped: postgres cannot assume ${role} (${switchErr})`);
        continue;
      }
      const denied: string[] = [];
      const allowed: string[] = [];
      for (const table of ["users", "doctors", "visits", "system_settings", "question_bank"]) {
        const err = await probe(`SET LOCAL ROLE ${role}; SELECT 1 FROM public.${table} LIMIT 1`);
        (err ? denied : allowed).push(table);
      }
      record(`live probe: ${role} cannot read public tables`, allowed.length === 0, { denied, allowed });
    }

    // 4. pg_cron jobs.
    const jobs = await rows<{ jobname: string; schedule: string; active: boolean; command: string }>(
      "SELECT jobname, schedule, active, command FROM cron.job WHERE jobname LIKE 'dravya-%' ORDER BY jobname",
    );
    const adhoc = jobs.find((j) => j.jobname === "dravya-invalidate-unapproved-adhoc");
    record(
      "cron: ad-hoc invalidation at 16:00 UTC (9:30 PM IST) is active",
      adhoc?.schedule === "0 16 * * *" && adhoc.active && adhoc.command.includes("invalidate_unapproved_adhoc_visits"),
      adhoc ?? "missing",
    );
    const eodClose = jobs.find((j) => j.jobname === "dravya-eod-auto-close-routes");
    record(
      `cron: EOD route auto-close at ${ROUTE_AUTO_CLOSE_UTC_LABEL} (${ROUTE_AUTO_CLOSE_LABEL_IST}) is active`,
      eodClose?.schedule === ROUTE_AUTO_CLOSE_CRON_UTC && eodClose.active && eodClose.command.includes("auto_close_eod_routes"),
      eodClose ?? "missing",
    );
    const cronHelpers = await rows<{ proname: string; secdef: boolean; config: string[] | null; public_exec: boolean }>(
      `SELECT p.proname, p.prosecdef AS secdef, p.proconfig AS config,
              has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
       FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
       WHERE n.nspname = 'app_private'
         AND p.proname IN ('invalidate_unapproved_adhoc_visits', 'auto_close_eod_routes')`,
    );
    record(
      "cron helpers: SECURITY DEFINER, pinned search_path, no PUBLIC execute",
      cronHelpers.length === 2 &&
        cronHelpers.every(
          (f) => f.secdef && !f.public_exec && (f.config ?? []).some((c) => c.startsWith("search_path=")),
        ),
      cronHelpers,
    );
    const partitionsJob = jobs.find((j) => j.jobname === "dravya-pii-access-audit-partitions");
    record("cron: pii_access_audit partition job is active", partitionsJob?.active === true, partitionsJob ?? "missing");

    // 4b. users.password_hash: app_admin only (migration 0005).
    const hashPrivileges = await rows<{ role: string; privilege: string; granted: boolean }>(
      `SELECT r.rolname AS role, p.privilege,
              has_column_privilege(r.rolname, 'public.users', 'password_hash', p.privilege) AS granted
       FROM pg_roles AS r
       CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) AS p(privilege)
       WHERE r.rolname = ANY($1::text[])`,
      [[...APP_ROLES, ...API_ROLES]],
    );
    const leaked = hashPrivileges.filter((h) => h.role !== "app_admin" && h.granted);
    record("users.password_hash: zero privileges for every role except app_admin", leaked.length === 0, leaked);
    const adminHash = hashPrivileges.filter((h) => h.role === "app_admin" && ["SELECT", "UPDATE"].includes(h.privilege));
    record(
      "users.password_hash: app_admin can SELECT and UPDATE (login, password change)",
      adminHash.length === 2 && adminHash.every((h) => h.granted),
      adminHash,
    );
    const hashProbe = await probe("SET LOCAL ROLE app_request; SELECT password_hash FROM public.users LIMIT 1");
    record("live probe: app_request SELECT password_hash is denied", hashProbe !== null, hashProbe ?? "allowed");
    const [mustChange] = await rows<{ granted: boolean }>(
      "SELECT has_column_privilege('app_request', 'public.users', 'must_change_password', 'SELECT') AS granted",
    );
    record("users.must_change_password: readable by app_request", mustChange?.granted === true, mustChange);

    // 5. Territory: State -> Region -> Zone -> Area -> Micro-Area; entities hang off a Micro-Area only (migration 0006).
    const entityTerritory = await rows<{
      table_name: string;
      not_null: boolean;
      fk_restrict: boolean;
      indexed: boolean;
      other_territory_fks: number;
    }>(`
      SELECT t.table_name,
             EXISTS (
               SELECT 1 FROM pg_attribute AS a
               WHERE a.attrelid = t.oid AND a.attname = 'micro_area_id' AND a.attnotnull AND NOT a.attisdropped
             ) AS not_null,
             EXISTS (
               SELECT 1
               FROM pg_constraint AS con
               JOIN pg_attribute AS a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
               WHERE con.conrelid = t.oid AND con.contype = 'f'
                 AND con.confrelid = 'public.micro_areas'::regclass
                 AND a.attname = 'micro_area_id' AND cardinality(con.conkey) = 1
                 AND con.confdeltype = 'r'
             ) AS fk_restrict,
             EXISTS (
               SELECT 1
               FROM pg_index AS i
               JOIN pg_attribute AS a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
               WHERE i.indrelid = t.oid AND a.attname = 'micro_area_id'
             ) AS indexed,
             (SELECT count(*)::int FROM pg_constraint AS con
              WHERE con.conrelid = t.oid AND con.contype = 'f'
                AND con.confrelid IN ('public.areas'::regclass, 'public.zones'::regclass, 'public.cities'::regclass)
             ) AS other_territory_fks
      FROM (VALUES
              ('doctors'::text, 'public.doctors'::regclass),
              ('chemists'::text, 'public.chemists'::regclass)
           ) AS t(table_name, oid)
      ORDER BY 1`);
    record(
      "entities: doctors/chemists link only via micro_area_id (NOT NULL, ON DELETE RESTRICT, indexed)",
      entityTerritory.length === 2 &&
        entityTerritory.every((r) => r.not_null && r.fk_restrict && r.indexed && r.other_territory_fks === 0),
      entityTerritory,
    );

    const [shape] = await rows<{
      old_tables: boolean;
      old_helper: boolean;
      helpers: boolean;
      micro_area_restrict: boolean;
      zone_city_fk: boolean;
      area_zone_nullable: boolean;
      area_city_not_null: boolean;
      zone_asm_nullable: boolean;
      region_unique: boolean;
      role_triggers: number;
    }>(`
      SELECT to_regclass('public.sub_localities') IS NOT NULL
               OR to_regclass('public.micro_area_assignments') IS NOT NULL AS old_tables,
             to_regprocedure('app.my_sub_locality_ids()') IS NOT NULL AS old_helper,
             to_regprocedure('app.my_territory()') IS NOT NULL AND to_regprocedure('app.my_region_ids()') IS NOT NULL
               AND to_regprocedure('app.my_area_ids()') IS NOT NULL
               AND to_regprocedure('app.my_micro_area_ids()') IS NOT NULL AS helpers,
             EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.micro_areas'::regclass AND contype = 'f'
                       AND confrelid = 'public.areas'::regclass AND confdeltype = 'r') AS micro_area_restrict,
             EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.areas'::regclass AND conname = 'areas_zone_city_fk'
                       AND confrelid = 'public.zones'::regclass AND confdeltype = 'n'
                       AND cardinality(confdelsetcols) = 1) AS zone_city_fk,
             NOT (SELECT attnotnull FROM pg_attribute WHERE attrelid = 'public.areas'::regclass AND attname = 'zone_id') AS area_zone_nullable,
             (SELECT attnotnull FROM pg_attribute WHERE attrelid = 'public.areas'::regclass AND attname = 'city_id') AS area_city_not_null,
             NOT (SELECT attnotnull FROM pg_attribute WHERE attrelid = 'public.zones'::regclass AND attname = 'asm_id') AS zone_asm_nullable,
             EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.region_rbm_assignments'::regclass
                       AND contype = 'u' AND conname = 'region_rbm_assignments_city_id_unique') AS region_unique,
             (SELECT count(*)::int FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O'
                AND tgname IN ('region_rbm_assignments_require_rbm', 'zones_require_asm', 'users_guard_territory_role',
                               'areas_end_mr_assignment', 'zones_end_mr_assignments')
             ) AS role_triggers`);
    record(
      "territory: areas/micro_areas/area_assignments/region_rbm_assignments shape, composite Zone-Region FK, role guards",
      !!shape &&
        !shape.old_tables &&
        !shape.old_helper &&
        shape.helpers &&
        shape.micro_area_restrict &&
        shape.zone_city_fk &&
        shape.area_zone_nullable &&
        shape.area_city_not_null &&
        shape.zone_asm_nullable &&
        shape.region_unique &&
        shape.role_triggers === 5,
      shape,
    );

    // 6. Immutable business codes (migration 0002).
    const codeColumns = await rows<{ col: string; not_null: boolean; is_unique: boolean }>(`
      SELECT c.relname || '.' || a.attname AS col, a.attnotnull AS not_null,
             EXISTS (SELECT 1 FROM pg_constraint AS k
                     WHERE k.conrelid = c.oid AND k.contype = 'u' AND k.conkey = ARRAY[a.attnum]) AS is_unique
      FROM pg_attribute AS a JOIN pg_class AS c ON c.oid = a.attrelid
      WHERE c.relnamespace = 'public'::regnamespace AND NOT a.attisdropped
        AND (c.relname, a.attname) IN (('doctors', 'code'), ('chemists', 'code'), ('users', 'employee_code'))
      ORDER BY 1`);
    const byCol = Object.fromEntries(codeColumns.map((c) => [c.col, c]));
    // Migration 0009: entity codes are stamped at approval. NULL while pending / pin re-drop / rejected,
    // NOT NULL (and, being UNIQUE and immutable, never reused) once ACTIVE or INACTIVE.
    const codeChecks = await rows<{ conname: string; def: string }>(`
      SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE contype = 'c' AND conname IN ('doctors_code_matches_status', 'chemists_code_matches_status')
      ORDER BY conname`);
    record(
      "codes: doctors/chemists.code nullable UNIQUE, NOT NULL exactly when ACTIVE/INACTIVE (CHECK); users.employee_code nullable UNIQUE",
      byCol["chemists.code"]?.not_null === false &&
        byCol["doctors.code"]?.not_null === false &&
        byCol["users.employee_code"]?.not_null === false &&
        codeColumns.length === 3 &&
        codeColumns.every((c) => c.is_unique) &&
        codeChecks.length === 2 &&
        codeChecks.every((c) => c.def.includes("ACTIVE") && c.def.includes("INACTIVE") && c.def.includes("code IS NOT NULL")),
      { codeColumns, codeChecks },
    );
    const entityTriggers = await rows<{ tgname: string }>(`
      SELECT tgname FROM pg_trigger
      WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
        'doctors_stamp_submitter', 'chemists_stamp_submitter', 'doctors_guard_update', 'chemists_guard_update',
        'doctors_notify_event', 'chemists_notify_event', 'doctors_detect_matches')
      ORDER BY tgname`);
    record(
      "entities: submitter stamp + anti-collusion guard + notify triggers on doctors/chemists, same-RBM match trigger on doctors",
      entityTriggers.length === 7,
      entityTriggers.map((t) => t.tgname),
    );
    const entityFunctions = await rows<{ proname: string; secdef: boolean; config: string[] | null; public_exec: boolean }>(`
      SELECT p.proname, p.prosecdef AS secdef, p.proconfig AS config,
             has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
      FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
      WHERE (n.nspname = 'app_private' AND p.proname IN (
              'assign_entity_code', 'reject_entity_code_change', 'stamp_entity_submitter', 'guard_entity_update',
              'notify_entity_event', 'detect_doctor_matches'))
         OR (n.nspname = 'app' AND p.proname = 'decide_doctor_match')
      ORDER BY p.proname`);
    const definerFunctions = new Set(["stamp_entity_submitter", "notify_entity_event", "detect_doctor_matches", "decide_doctor_match"]);
    record(
      "entity functions: 7 present, pinned search_path, no PUBLIC execute, SECURITY DEFINER only for submitter/notify/match/decide (guard + code triggers run as the caller)",
      entityFunctions.length === 7 &&
        entityFunctions.every(
          (f) =>
            !f.public_exec &&
            (f.config ?? []).some((c) => c.startsWith("search_path=")) &&
            f.secdef === definerFunctions.has(f.proname),
        ),
      entityFunctions,
    );
    const [entityPrivs] = await rows<Record<"identity_leak" | "locked_write" | "delete_or_forge", boolean>>(`
      SELECT (SELECT bool_or(has_column_privilege(r, 'public.doctors', 'identity_group_id', p))
              FROM unnest(ARRAY['app_request', 'app_import_matcher', 'app_reporting']) AS r,
                   unnest(ARRAY['SELECT', 'INSERT', 'UPDATE']) AS p) AS identity_leak,
             (SELECT bool_or(has_column_privilege('app_request', t, c, 'UPDATE') OR has_column_privilege('app_request', t, c, 'INSERT'))
              FROM (VALUES ('public.doctors', 'code'), ('public.chemists', 'code'),
                           ('public.doctors', 'total_visit_count'), ('public.chemists', 'total_visit_count'),
                           ('public.doctors', 'submitted_by_role'), ('public.chemists', 'submitted_by_role')) AS v(t, c)) AS locked_write,
             has_table_privilege('app_request', 'public.doctors', 'DELETE')
               OR has_table_privilege('app_request', 'public.chemists', 'DELETE')
               OR has_table_privilege('app_request', 'public.notifications', 'INSERT')
               OR has_table_privilege('app_request', 'public.doctor_match_reviews', 'INSERT')
               OR has_table_privilege('app_request', 'public.doctor_match_reviews', 'UPDATE') AS delete_or_forge`);
    record(
      "entities: identity_group_id unreachable on the request path; code / visit count / submitter not writable; no DELETE; notifications and match reviews not client-writable",
      !!entityPrivs && !entityPrivs.identity_leak && !entityPrivs.locked_write && !entityPrivs.delete_or_forge,
      entityPrivs,
    );
    const codeTriggers = await rows<{ tgname: string }>(`
      SELECT tgname FROM pg_trigger
      WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
        'doctors_assign_code', 'chemists_assign_code', 'users_assign_employee_code',
        'doctors_code_immutable', 'chemists_code_immutable', 'users_employee_code_immutable')
      ORDER BY tgname`);
    record("codes: 3 BEFORE INSERT + 3 BEFORE UPDATE triggers enabled", codeTriggers.length === 6, codeTriggers.map((t) => t.tgname));
    const [codePrivs] = await rows<Record<"req_seq" | "admin_seq" | "req_select" | "req_update" | "anon_seq", boolean>>(`
      SELECT has_sequence_privilege('app_request', 'app.doctor_code_seq', 'USAGE')
               AND has_sequence_privilege('app_request', 'app.chemist_code_seq', 'USAGE') AS req_seq,
             has_sequence_privilege('app_admin', 'app.employee_code_sm_seq', 'USAGE')
               AND has_sequence_privilege('app_admin', 'app.employee_code_rbm_seq', 'USAGE')
               AND has_sequence_privilege('app_admin', 'app.employee_code_asm_seq', 'USAGE')
               AND has_sequence_privilege('app_admin', 'app.employee_code_mr_seq', 'USAGE') AS admin_seq,
             has_column_privilege('app_request', 'public.doctors', 'code', 'SELECT')
               AND has_column_privilege('app_request', 'public.chemists', 'code', 'SELECT')
               AND has_column_privilege('app_request', 'public.users', 'employee_code', 'SELECT') AS req_select,
             has_column_privilege('app_request', 'public.doctors', 'code', 'UPDATE')
               OR has_column_privilege('app_request', 'public.chemists', 'code', 'UPDATE')
               OR has_column_privilege('app_request', 'public.users', 'employee_code', 'UPDATE') AS req_update,
             has_sequence_privilege('anon', 'app.doctor_code_seq', 'USAGE')
               OR has_sequence_privilege('authenticated', 'app.doctor_code_seq', 'USAGE') AS anon_seq`);
    record(
      "codes: app_request USAGE on entity sequences + SELECT on codes, no UPDATE; app_admin USAGE on staff sequences; anon none",
      !!codePrivs && codePrivs.req_seq && codePrivs.admin_seq && codePrivs.req_select && !codePrivs.req_update && !codePrivs.anon_seq,
      codePrivs,
    );

    // 6b. Route planning rules (migration 0010).
    const routeGuardTriggers = await rows<{ tgname: string }>(`
      SELECT tgname FROM pg_trigger
      WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
        'route_plans_guard', 'route_plan_stops_guard', 'route_stop_targets_guard', 'questionnaire_instances_guard')
      ORDER BY tgname`);
    record(
      "routes: midnight-IST cutoff, MR-Area target, navigation-date and frozen-questionnaire guard triggers enabled",
      routeGuardTriggers.length === 4,
      routeGuardTriggers.map((t) => t.tgname),
    );
    const routeGuardFunctions = await rows<{ proname: string; secdef: boolean; config: string[] | null; public_exec: boolean }>(`
      SELECT p.proname, p.prosecdef AS secdef, p.proconfig AS config,
             has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
      FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
      WHERE n.nspname = 'app_private' AND p.proname IN (
        'route_plans_guard', 'route_plan_stops_guard', 'route_stop_targets_guard', 'questionnaire_instances_guard')`);
    record(
      "route guards: SECURITY INVOKER, pinned search_path, no PUBLIC execute",
      routeGuardFunctions.length === 4 &&
        routeGuardFunctions.every(
          (f) => !f.secdef && !f.public_exec && (f.config ?? []).some((c) => c.startsWith("search_path=")),
        ),
      routeGuardFunctions,
    );

    // 6c. Field execution + unified offline sync (migration 0011).
    const fieldTriggers = await rows<{ tgname: string }>(`
      SELECT tgname FROM pg_trigger
      WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
        'visits_derive_deviation', 'visits_increment_visit_count', 'visits_guard',
        'location_pings_append_only', 'location_pings_stamp', 'location_pings_maintain_latest',
        'field_alerts_stamp', 'consent_records_stamp', 'joint_visit_cards_guard',
        'visits_reject_invalidates_form')
      ORDER BY tgname`);
    record(
      "field execution: visit / deviation / visit-count / ping / alert / consent / joint-card / ad-hoc-reject triggers enabled",
      fieldTriggers.length === 10,
      fieldTriggers.map((t) => t.tgname),
    );
    const fieldFunctions = await rows<{ proname: string; secdef: boolean; config: string[] | null; public_exec: boolean }>(`
      SELECT p.proname, p.prosecdef AS secdef, p.proconfig AS config,
             has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
      FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
      WHERE n.nspname = 'app_private' AND p.proname IN (
        'visits_guard', 'location_pings_stamp', 'location_pings_maintain_latest', 'stamp_device_event',
        'joint_visit_cards_guard', 'visits_reject_invalidates_form')`);
    record(
      "field guards: pinned search_path, no PUBLIC execute; only location_pings_maintain_latest and visits_reject_invalidates_form are SECURITY DEFINER",
      fieldFunctions.length === 6 &&
        fieldFunctions.every(
          (f) =>
            !f.public_exec &&
            (f.config ?? []).some((c) => c.startsWith("search_path=")) &&
            f.secdef === ["location_pings_maintain_latest", "visits_reject_invalidates_form"].includes(f.proname),
        ),
      fieldFunctions,
    );
    const [fieldPrivs] = await rows<{
      ping_update: boolean;
      count_update: boolean;
      flip_policy_absent: boolean;
      ping_unique_client: boolean;
      latest_unique: boolean;
      trail_index: boolean;
    }>(`
      SELECT has_table_privilege('app_request', 'public.location_pings', 'UPDATE')
               OR has_column_privilege('app_request', 'public.location_pings', 'is_latest', 'UPDATE') AS ping_update,
             has_column_privilege('app_request', 'public.doctors', 'total_visit_count', 'UPDATE')
               OR has_column_privilege('app_request', 'public.chemists', 'total_visit_count', 'UPDATE') AS count_update,
             NOT EXISTS (SELECT 1 FROM pg_policies
                         WHERE schemaname = 'public' AND tablename = 'location_pings'
                           AND policyname = 'pings_mr_latest_flip') AS flip_policy_absent,
             EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.location_pings'::regclass AND contype = 'u'
                       AND pg_get_constraintdef(oid) = 'UNIQUE (client_uuid)') AS ping_unique_client,
             EXISTS (SELECT 1 FROM pg_indexes
                     WHERE schemaname = 'public' AND tablename = 'location_pings'
                       AND indexdef LIKE 'CREATE UNIQUE INDEX%(mr_user_id)%WHERE%is_latest%') AS latest_unique,
             EXISTS (SELECT 1 FROM pg_indexes
                     WHERE schemaname = 'public' AND tablename = 'location_pings'
                       AND indexdef LIKE '%(mr_user_id, occurred_at)%') AS trail_index`);
    record(
      "field execution: app_request cannot UPDATE location_pings or total_visit_count; ping UNIQUE(client_uuid), one is_latest per MR, MR trail index",
      !!fieldPrivs &&
        !fieldPrivs.ping_update &&
        !fieldPrivs.count_update &&
        fieldPrivs.flip_policy_absent &&
        fieldPrivs.ping_unique_client &&
        fieldPrivs.latest_unique &&
        fieldPrivs.trail_index,
      fieldPrivs,
    );

    // 6d. End Route note + revisitable diverts (migration 0017).
    const [revisit] = await rows<{
      triggers: number;
      definer_ok: boolean;
      chain_locked: boolean;
      eod_note_nullable: boolean;
    }>(`
      SELECT (SELECT count(*)::int FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O'
                AND tgname IN ('visits_revisit_guard', 'visits_count_revisit')) AS triggers,
             (SELECT bool_and(p.prosecdef = (p.proname = 'visits_count_revisit')
                              AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
                              AND EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS c WHERE c LIKE 'search_path=%'))
                FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
               WHERE n.nspname = 'app_private' AND p.proname IN ('visits_revisit_guard', 'visits_count_revisit')) AS definer_ok,
             NOT (has_column_privilege('app_request', 'public.visits', 'mr_user_id', 'UPDATE')
                  OR has_column_privilege('app_request', 'public.visits', 'route_stop_target_id', 'UPDATE')
                  OR has_column_privilege('app_request', 'public.visits', 'divert_reason', 'UPDATE')) AS chain_locked,
             EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'public' AND table_name = 'route_plans' AND column_name = 'eod_note'
                       AND is_nullable = 'YES') AS eod_note_nullable`);
    record(
      "revisitable diverts: revisit guard + count triggers enabled and hardened, visit chain columns locked, route_plans.eod_note nullable",
      !!revisit && revisit.triggers === 2 && revisit.definer_ok && revisit.chain_locked && revisit.eod_note_nullable,
      revisit,
    );
    const [stockShape] = await rows<{
      products_read_only: boolean;
      products_unique: boolean;
      products_admin_write: boolean;
      stock_append_only: boolean;
      stock_xor_check: boolean;
      stock_qty_check: boolean;
      stock_indexes: boolean;
      stock_fks: boolean;
      stamp_server_owned: boolean;
      status_domain_check: boolean;
    }>(`
      SELECT NOT (has_table_privilege('app_request', 'public.products', 'INSERT')
                  OR has_table_privilege('app_request', 'public.products', 'UPDATE')
                  OR has_table_privilege('app_request', 'public.products', 'DELETE')) AS products_read_only,
             EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.products'::regclass AND contype = 'u'
                       AND pg_get_constraintdef(oid) = 'UNIQUE (name, packaging)') AS products_unique,
             has_table_privilege('app_admin', 'public.products', 'INSERT')
               AND has_table_privilege('app_admin', 'public.products', 'UPDATE') AS products_admin_write,
             has_table_privilege('app_request', 'public.visit_stock_checks', 'INSERT')
               AND NOT (has_table_privilege('app_request', 'public.visit_stock_checks', 'UPDATE')
                        OR has_table_privilege('app_request', 'public.visit_stock_checks', 'DELETE')) AS stock_append_only,
             EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.visit_stock_checks'::regclass AND contype = 'c'
                       AND conname = 'visit_stock_checks_exactly_one_party') AS stock_xor_check,
             EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.visit_stock_checks'::regclass AND contype = 'c'
                       AND conname = 'visit_stock_checks_quantity_positive') AS stock_qty_check,
             (SELECT count(*) FROM pg_indexes
              WHERE schemaname = 'public' AND tablename = 'visit_stock_checks'
                AND (indexdef LIKE '%(chemist_id, product_id, occurred_at)%'
                     OR indexdef LIKE '%(doctor_id, product_id, occurred_at)%')) = 2 AS stock_indexes,
             (SELECT array_agg(c.conname || ':' || c.confdeltype::text ORDER BY c.conname) FROM pg_constraint AS c
              WHERE c.conrelid = 'public.visit_stock_checks'::regclass AND c.contype = 'f')
               = ARRAY[
                 'visit_stock_checks_chemist_id_chemists_id_fk:c', 'visit_stock_checks_doctor_id_doctors_id_fk:c',
                 'visit_stock_checks_product_id_products_id_fk:r', 'visit_stock_checks_visit_id_visits_id_fk:c'
               ] AS stock_fks,
             has_column_privilege('app_request', 'public.chemists', 'customer_status', 'UPDATE')
               AND NOT has_column_privilege('app_request', 'public.chemists', 'converted_to_existing_at', 'UPDATE') AS stamp_server_owned,
             EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.chemists'::regclass AND conname = 'chemists_customer_status_domain') AS status_domain_check`);
    record(
      "shelf stock: products read-only for app_request, UNIQUE (name, packaging); visit_stock_checks append-only, XOR + quantity CHECKs, FKs, history indexes; customer_status ASM-writable, stamp server-owned",
      !!stockShape && Object.values(stockShape).every((ok) => ok === true),
      stockShape,
    );
    const [routeShape] = await rows<{ day_types: string[]; sunday_check_absent: boolean; sequence_deferrable: boolean }>(`
      SELECT (SELECT array_agg(e.enumlabel::text ORDER BY e.enumsortorder) FROM pg_enum AS e
              WHERE e.enumtypid = 'public.route_day_type'::regtype) AS day_types,
             NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.route_plans'::regclass
                           AND conname = 'route_plans_sunday_off') AS sunday_check_absent,
             EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.route_plan_stops'::regclass
                       AND conname = 'route_plan_stops_plan_sequence_key' AND contype = 'u'
                       AND condeferrable AND NOT condeferred) AS sequence_deferrable`);
    record(
      "routes: day types WORKDAY/LEAVE/HOLIDAY/TRAINING, no Sunday-off CHECK (Sunday WORKDAY allowed when planned), stop sequence DEFERRABLE",
      !!routeShape &&
        ["WORKDAY", "LEAVE", "HOLIDAY", "TRAINING"].every((d) => routeShape.day_types.includes(d)) &&
        routeShape.sunday_check_absent &&
        routeShape.sequence_deferrable,
      routeShape,
    );
    // An MR's own submissions are readable only while the Micro-Area is in a currently assigned Area.
    const entitySelectPolicies = await rows<{ tablename: string; policyname: string; qual: string | null }>(`
      SELECT tablename, policyname, qual FROM pg_policies
      WHERE schemaname = 'public' AND policyname IN ('doctors_request_select', 'chemists_request_select')
      ORDER BY tablename`);
    record(
      "entities: doctors/chemists SELECT gates an MR's own submissions on a currently assigned Area (my_micro_area_ids), not on created_by alone",
      entitySelectPolicies.length === 2 &&
        entitySelectPolicies.every((p) => {
          const qual = p.qual ?? "";
          return (
            qual.includes("my_subtree_user_ids") &&
            qual.includes("current_app_role") &&
            qual.includes("'MR'") &&
            (qual.match(/my_micro_area_ids/g) ?? []).length >= 2
          );
        }),
      entitySelectPolicies.map((p) => p.policyname),
    );
    // 6d. Tiered Doctor <-> Chemist links + pin-integrity triggers (migration 0014).
    const [linkShape] = await rows<{
      forced: boolean;
      triggers: number;
      definers: boolean;
      distance_check: boolean;
      one_primary: boolean;
      one_open_pair: boolean;
      server_owned: boolean;
      closed_to_others: boolean;
      client_uuid_unique: number;
    }>(`
      SELECT (SELECT c.relrowsecurity AND c.relforcerowsecurity FROM pg_class AS c WHERE c.oid = 'public.doctor_chemist_links'::regclass) AS forced,
             (SELECT count(*)::int FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
                'doctors_stamp_geo', 'chemists_stamp_geo', 'doctor_chemist_links_prepare', 'doctor_chemist_links_mirror',
                'doctors_resolve_links', 'chemists_resolve_links', 'entity_link_requests_measure',
                'doctors_remeasure_links', 'chemists_remeasure_links', 'entity_link_requests_clear_dispensing')) AS triggers,
             (SELECT bool_and(p.prosecdef AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
                              AND (p.proconfig::text LIKE '%search_path=%'))
              FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
              WHERE n.nspname = 'app_private' AND p.proname IN (
                'stamp_entity_geo', 'doctor_chemist_links_prepare', 'sync_chemist_linked_doctor',
                'resolve_entity_links', 'measure_link_request', 'remeasure_links_on_pin_move',
                'link_request_approved_clears_dispensing')) AS definers,
             EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.doctor_chemist_links'::regclass
                       AND conname = 'doctor_chemist_links_distance_range'
                       AND pg_get_constraintdef(oid) LIKE '%distance_meters <= (200)%') AS distance_check,
             EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'doctor_chemist_links_one_active_primary'
                       AND indexdef LIKE 'CREATE UNIQUE INDEX%(doctor_id)%PRIMARY%ACTIVE%') AS one_primary,
             EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'doctor_chemist_links_one_open_per_pair'
                       AND indexdef LIKE 'CREATE UNIQUE INDEX%(doctor_id, chemist_id)%') AS one_open_pair,
             NOT (has_column_privilege('app_request', 'public.doctor_chemist_links', 'distance_meters', 'INSERT')
                  OR has_column_privilege('app_request', 'public.doctor_chemist_links', 'distance_meters', 'UPDATE')
                  OR has_column_privilege('app_request', 'public.chemists', 'linked_doctor_id', 'UPDATE')
                  OR has_column_privilege('app_request', 'public.doctors', 'nearest_duplicate_distance_m', 'INSERT')
                  OR has_column_privilege('app_request', 'public.chemists', 'nearest_duplicate_distance_m', 'INSERT')) AS server_owned,
             NOT (has_table_privilege('app_reporting', 'public.doctor_chemist_links', 'SELECT')
                  OR has_table_privilege('app_import_matcher', 'public.doctor_chemist_links', 'SELECT')) AS closed_to_others,
             (SELECT count(*)::int FROM pg_indexes WHERE schemaname = 'public'
                AND indexname IN ('doctors_client_uuid_key', 'chemists_client_uuid_key')
                AND indexdef LIKE 'CREATE UNIQUE INDEX%client_uuid IS NOT NULL%') AS client_uuid_unique`);
    record(
      "links: doctor_chemist_links FORCE RLS, <= 200 m CHECK, one ACTIVE PRIMARY per doctor, one open link per pair; distance / mirror / duplicate distance server-owned; 10 definer triggers (incl. pin-move re-measure + approval clears dispensing); client_uuid UNIQUE on doctors + chemists",
      !!linkShape &&
        linkShape.forced &&
        linkShape.triggers === 10 &&
        linkShape.definers &&
        linkShape.distance_check &&
        linkShape.one_primary &&
        linkShape.one_open_pair &&
        linkShape.server_owned &&
        linkShape.closed_to_others &&
        linkShape.client_uuid_unique === 2,
      linkShape,
    );

    const [plannerPolicy] = await rows<{ policies: number; self_only: boolean; other_grantees: number }>(`
      SELECT (SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public' AND tablename = 'user_calendar_events') AS policies,
             (SELECT bool_and(cmd = 'ALL' AND roles = '{app_request}'
                              AND qual LIKE '%user_id%current_user_id%'
                              AND with_check LIKE '%user_id%current_user_id%')
              FROM pg_policies WHERE schemaname = 'public' AND tablename = 'user_calendar_events') AS self_only,
             (SELECT count(*)::int
              FROM unnest(ARRAY['app_import_matcher', 'app_reporting', 'app_admin']) AS r
              WHERE has_table_privilege(r, 'public.user_calendar_events', 'SELECT')) AS other_grantees`);
    record(
      "my planner: user_calendar_events has one self-only policy on app_request and no other grantee",
      !!plannerPolicy && plannerPolicy.policies === 1 && plannerPolicy.self_only === true && plannerPolicy.other_grantees === 0,
      plannerPolicy,
    );

    // 6e. Trust-weighted scoring + Joint Visit ASM verification (migration 0019).
    const [scoringShape] = await rows<{
      forced: boolean;
      triggers: number;
      request_read_only: boolean;
      summary_server_owned: boolean;
      admin_no_private_note: boolean;
    }>(`
      SELECT (SELECT bool_and(c.relrowsecurity AND c.relforcerowsecurity) FROM pg_class AS c
              WHERE c.oid IN ('public.mr_reliability_scores'::regclass, 'public.doctor_profile_snapshots'::regclass)) AS forced,
             (SELECT count(*)::int FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O'
                AND tgname IN ('doctor_visit_logs_asm_verification', 'doctor_profile_snapshots_sync_doctor')) AS triggers,
             NOT (has_table_privilege('app_request', 'public.mr_reliability_scores', 'INSERT')
                  OR has_table_privilege('app_request', 'public.mr_reliability_scores', 'UPDATE')
                  OR has_table_privilege('app_request', 'public.doctor_profile_snapshots', 'INSERT')
                  OR has_table_privilege('app_request', 'public.doctor_profile_snapshots', 'UPDATE')) AS request_read_only,
             NOT (has_column_privilege('app_request', 'public.doctors', 'primary_profile', 'UPDATE')
                  OR has_column_privilege('app_request', 'public.doctors', 'doctor_tier', 'UPDATE')
                  OR has_column_privilege('app_request', 'public.doctors', 'dravya_stage', 'UPDATE')) AS summary_server_owned,
             NOT has_column_privilege('app_admin', 'public.doctor_visit_logs', 'private_note', 'SELECT') AS admin_no_private_note`);
    record(
      "scoring: score tables FORCE RLS and read-only for app_request; doctors profile summary + ASM verification trigger-owned; app_admin never reads private notes",
      !!scoringShape &&
        scoringShape.forced &&
        scoringShape.triggers === 2 &&
        scoringShape.request_read_only &&
        scoringShape.summary_server_owned &&
        scoringShape.admin_no_private_note,
      scoringShape,
    );

    // 6f. 3-action Joint Visit verification, RBM integrity alerts and the asm_* column lock (migration 0020).
    const [jointShape] = await rows<{
      alerts_forced: boolean;
      triggers: number;
      functions_ok: boolean;
      asm_columns: number;
      request_readable_asm: string[] | null;
      request_unreadable_other: string[] | null;
      request_table_select: boolean;
      alerts_request_write: boolean;
      alerts_admin_insert_delete: boolean;
      admin_reads_status: boolean;
      legacy_shape: boolean;
    }>(`
      SELECT (SELECT c.relrowsecurity AND c.relforcerowsecurity FROM pg_class AS c
              WHERE c.oid = 'public.rbm_integrity_alerts'::regclass) AS alerts_forced,
             (SELECT count(*)::int FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O'
                AND tgname IN ('doctor_visit_logs_asm_verification', 'doctor_visit_logs_asm_outcome')) AS triggers,
             (SELECT bool_and(p.prosecdef = (p.proname = 'doctor_visit_logs_asm_outcome')
                              AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
                              AND EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS c WHERE c LIKE 'search_path=%'))
              FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
              WHERE n.nspname = 'app_private'
                AND p.proname IN ('doctor_visit_logs_asm_verification', 'doctor_visit_logs_asm_outcome')) AS functions_ok,
             (SELECT count(*)::int FROM pg_attribute AS a
              WHERE a.attrelid = 'public.doctor_visit_logs'::regclass AND a.attnum > 0 AND NOT a.attisdropped
                AND starts_with(a.attname, 'asm_')) AS asm_columns,
             (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute AS a
              WHERE a.attrelid = 'public.doctor_visit_logs'::regclass AND a.attnum > 0 AND NOT a.attisdropped
                AND starts_with(a.attname, 'asm_')
                AND has_column_privilege('app_request', 'public.doctor_visit_logs', a.attname, 'SELECT')) AS request_readable_asm,
             (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute AS a
              WHERE a.attrelid = 'public.doctor_visit_logs'::regclass AND a.attnum > 0 AND NOT a.attisdropped
                AND NOT starts_with(a.attname, 'asm_')
                AND NOT has_column_privilege('app_request', 'public.doctor_visit_logs', a.attname, 'SELECT')) AS request_unreadable_other,
             has_table_privilege('app_request', 'public.doctor_visit_logs', 'SELECT') AS request_table_select,
             has_table_privilege('app_request', 'public.rbm_integrity_alerts', 'INSERT')
               OR has_table_privilege('app_request', 'public.rbm_integrity_alerts', 'UPDATE')
               OR has_table_privilege('app_request', 'public.rbm_integrity_alerts', 'DELETE') AS alerts_request_write,
             has_table_privilege('app_admin', 'public.rbm_integrity_alerts', 'INSERT')
               OR has_table_privilege('app_admin', 'public.rbm_integrity_alerts', 'DELETE') AS alerts_admin_insert_delete,
             has_column_privilege('app_admin', 'public.doctor_visit_logs', 'asm_verified_status', 'SELECT') AS admin_reads_status,
             EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.doctor_visit_logs'::regclass
                       AND attname = 'asm_within_250m' AND NOT attisdropped) AS legacy_shape`);
    record(
      "joint visits: rbm_integrity_alerts FORCE RLS + trigger-written only; asm_* decision triggers hardened; app_request reads every doctor_visit_logs column except the 8 asm_* (column lock); scoring engine still reads asm_verified_status",
      !!jointShape &&
        jointShape.alerts_forced &&
        jointShape.triggers === 2 &&
        jointShape.functions_ok &&
        jointShape.asm_columns === 8 &&
        jointShape.request_readable_asm === null &&
        jointShape.request_unreadable_other === null &&
        !jointShape.request_table_select &&
        !jointShape.alerts_request_write &&
        !jointShape.alerts_admin_insert_delete &&
        jointShape.admin_reads_status &&
        !jointShape.legacy_shape,
      jointShape,
    );
    const asmProbe = await probe("SET LOCAL ROLE app_request; SELECT asm_verified_status FROM public.doctor_visit_logs LIMIT 1");
    record("live probe: app_request SELECT doctor_visit_logs.asm_verified_status is denied", asmProbe !== null, asmProbe ?? "allowed");

    // 6g. MR monthly targets (migrations 0021, 0027).
    const [targetShape] = await rows<{
      forced: boolean;
      policies: number;
      mr_self: boolean;
      manager_write: boolean;
      request_select: boolean;
      no_delete: boolean;
      key_locked: boolean;
      edit_count_update: boolean;
      edit_count_no_insert: boolean;
      edit_count_capped: boolean;
      closed: boolean;
    }>(`
      SELECT (SELECT c.relrowsecurity AND c.relforcerowsecurity FROM pg_class AS c
              WHERE c.oid = 'public.mr_monthly_targets'::regclass) AS forced,
             (SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public' AND tablename = 'mr_monthly_targets') AS policies,
             EXISTS (SELECT 1 FROM pg_policies
                     WHERE schemaname = 'public' AND policyname = 'mr_monthly_targets_mr_select'
                       AND qual LIKE '%current_user_id%' AND qual LIKE '%''MR''%'
                       AND qual NOT LIKE '%my_subtree_user_ids%') AS mr_self,
             EXISTS (SELECT 1 FROM pg_policies
                     WHERE schemaname = 'public' AND policyname = 'mr_monthly_targets_manager_insert'
                       AND with_check LIKE '%my_subtree_user_ids%' AND with_check LIKE '%''CEO''%'
                       AND with_check LIKE '%set_by_user_id%') AS manager_write,
             has_table_privilege('app_request', 'public.mr_monthly_targets', 'SELECT') AS request_select,
             NOT has_table_privilege('app_request', 'public.mr_monthly_targets', 'DELETE') AS no_delete,
             NOT has_column_privilege('app_request', 'public.mr_monthly_targets', 'mr_user_id', 'UPDATE') AS key_locked,
             has_column_privilege('app_request', 'public.mr_monthly_targets', 'edit_count', 'UPDATE') AS edit_count_update,
             NOT has_column_privilege('app_request', 'public.mr_monthly_targets', 'edit_count', 'INSERT') AS edit_count_no_insert,
             EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conrelid = 'public.mr_monthly_targets'::regclass
                       AND conname = 'mr_monthly_targets_edit_count_check' AND contype = 'c') AS edit_count_capped,
             NOT (has_table_privilege('app_reporting', 'public.mr_monthly_targets', 'SELECT')
                  OR has_table_privilege('app_import_matcher', 'public.mr_monthly_targets', 'SELECT')
                  OR has_table_privilege('app_admin', 'public.mr_monthly_targets', 'SELECT')) AS closed`);
    record(
      "mr monthly targets: FORCE RLS; an MR reads only their own row; managers write subtree MRs; the key is not updatable; edit_count is UPDATE-only (0..3); no other grantee",
      !!targetShape &&
        targetShape.forced &&
        targetShape.policies === 4 &&
        targetShape.mr_self &&
        targetShape.manager_write &&
        targetShape.request_select &&
        targetShape.no_delete &&
        targetShape.key_locked &&
        targetShape.edit_count_update &&
        targetShape.edit_count_no_insert &&
        targetShape.edit_count_capped &&
        targetShape.closed,
      targetShape,
    );

    // 7. Session bootstrap works live and fails closed.
    const sessionErr = await probe("SELECT app.begin_session($1, 'MR')", ["00000000-0000-4000-8000-000000000000"]);
    record("app.begin_session rejects unknown users with USER_EXITED", sessionErr === "USER_EXITED", sessionErr);

    // 8. Reference-only data: no people, entities, or routes were seeded.
    const [data] = await rows<{
      users: number;
      ceos: number;
      doctors: number;
      chemists: number;
      route_plans: number;
      visits: number;
      states: number;
      cities: number;
      system_settings: number;
      question_bank: number;
    }>(`
      SELECT (SELECT count(*)::int FROM public.users) AS users,
             (SELECT count(*)::int FROM public.users WHERE role = 'CEO') AS ceos,
             (SELECT count(*)::int FROM public.doctors) AS doctors,
             (SELECT count(*)::int FROM public.chemists) AS chemists,
             (SELECT count(*)::int FROM public.route_plans) AS route_plans,
             (SELECT count(*)::int FROM public.visits) AS visits,
             (SELECT count(*)::int FROM public.states) AS states,
             (SELECT count(*)::int FROM public.cities) AS cities,
             (SELECT count(*)::int FROM public.system_settings) AS system_settings,
             (SELECT count(*)::int FROM public.question_bank) AS question_bank`);
    record(
      "only the bootstrap CEO (seed:ceo); zero doctors / chemists / routes / visits",
      !!data &&
        data.users <= 1 &&
        data.ceos === data.users &&
        data.doctors + data.chemists + data.route_plans + data.visits === 0,
      data,
    );
    const perVisit = await rows<{ target_type: string; visit_number: number; n: number }>(
      `SELECT target_type::text, visit_number, count(*)::int AS n
       FROM public.question_bank WHERE layer = 1 AND is_active GROUP BY 1, 2 ORDER BY 1, 2`,
    );
    record(
      "question_bank covers visits 1–9 for DOCTOR and CHEMIST",
      ["DOCTOR", "CHEMIST"].every((t) => perVisit.filter((r) => r.target_type === t && r.n > 0).length === 9),
      perVisit.map((r) => `${r.target_type}:${r.visit_number}=${r.n}`).join(" "),
    );

  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.end();
  }

  for (const r of results) {
    (r.pass ? logger.info.bind(logger) : logger.error.bind(logger))({ pass: r.pass, detail: r.detail }, r.check);
  }
  const failed = results.filter((r) => !r.pass).length;
  logger.info({ passed: results.length - failed, failed }, "security audit complete");
  if (failed > 0) process.exitCode = 1;
}

main().catch((err: unknown) => {
  logger.error({ err }, "security audit crashed");
  process.exitCode = 1;
});
