-- =============================================================================
-- Dravya 0012: Phase 1 backend security audit hardening.
--
-- H1  Runtime connections stop logging in as `postgres`. Two zero-privilege LOGIN roles are created and
--     the pools connect as them; each can only step into its own constrained role (SET TRUE, INHERIT FALSE).
--       dravya_api_request -> app_request
--       dravya_api_admin   -> app_admin
--     No password is set here: an operator runs `ALTER ROLE ... PASSWORD` out-of-band (never in git).
-- H2  public.refresh_tokens: rotating, family-tracked refresh tokens (SHA-256 only), app_admin-only.
-- M1  users.status_changed_by / status_changed_by_role: remembers which tier last changed a status.
-- M4  app_admin can read user_hierarchy_closure (already true since 0001; asserted here so the batched
--     WebSocket visibility query cannot silently lose it).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. refresh_tokens (H2) and users columns (M1): drizzle-kit generated DDL
-- -----------------------------------------------------------------------------
CREATE TABLE "refresh_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"family_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refresh_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "refresh_tokens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "status_changed_by" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "status_changed_by_role" "user_role";--> statement-breakpoint
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "refresh_tokens_family_idx" ON "refresh_tokens" USING btree ("family_id");--> statement-breakpoint
CREATE INDEX "refresh_tokens_user_idx" ON "refresh_tokens" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_status_changed_by_users_id_fk" FOREIGN KEY ("status_changed_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 2. refresh_tokens: forced RLS, app_admin only (H2)
-- -----------------------------------------------------------------------------
ALTER TABLE public.refresh_tokens FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON public.refresh_tokens FROM PUBLIC;--> statement-breakpoint
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_request', 'app_reporting', 'app_import_matcher'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON public.refresh_tokens FROM %I', r);
    END IF;
  END LOOP;
END
$$;--> statement-breakpoint
-- Rotation marks the old row revoked and inserts its successor; reuse detection revokes a whole family.
-- DELETE exists for ON DELETE CASCADE from users and for future expiry housekeeping.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.refresh_tokens TO app_admin;--> statement-breakpoint
CREATE POLICY refresh_tokens_admin_all ON public.refresh_tokens TO app_admin USING (true) WITH CHECK (true);--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 3. users.status_changed_by*: app_admin already holds table-level privileges (0001). app_request keeps its
--    column-level SELECT list, so these two columns stay invisible to it.
-- -----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON public.users TO app_admin;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 4. app_admin reads the hierarchy closure for batched WebSocket fan-out checks (M4)
-- -----------------------------------------------------------------------------
GRANT SELECT ON public.user_hierarchy_closure TO app_admin;--> statement-breakpoint
DROP POLICY IF EXISTS closure_admin_select ON public.user_hierarchy_closure;--> statement-breakpoint
CREATE POLICY closure_admin_select ON public.user_hierarchy_closure FOR SELECT TO app_admin USING (true);--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 5. Zero-privilege login roles (H1)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['dravya_api_request', 'dravya_api_admin'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format(
        'CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION',
        r
      );
    ELSE
      EXECUTE format(
        'ALTER ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION',
        r
      );
    END IF;
  END LOOP;
END
$$;--> statement-breakpoint

-- INHERIT FALSE: the login role itself never accumulates app_* privileges; it can only
-- `SET ROLE` (SET TRUE), which app.begin_session / app.begin_service_session do per transaction.
GRANT app_request TO dravya_api_request WITH INHERIT FALSE, SET TRUE;--> statement-breakpoint
GRANT app_admin TO dravya_api_admin WITH INHERIT FALSE, SET TRUE;--> statement-breakpoint

-- Role-level defaults apply to anything run before a transaction drops to the app role (e.g. SELECT 1 probes).
ALTER ROLE dravya_api_request SET statement_timeout = '10s';--> statement-breakpoint
ALTER ROLE dravya_api_request SET idle_in_transaction_session_timeout = '15s';--> statement-breakpoint
ALTER ROLE dravya_api_admin SET statement_timeout = '60s';--> statement-breakpoint
ALTER ROLE dravya_api_admin SET idle_in_transaction_session_timeout = '15s';--> statement-breakpoint

-- The session bootstrap is all the login roles may call directly; every other privilege arrives via SET ROLE.
GRANT USAGE ON SCHEMA app, app_private TO dravya_api_request, dravya_api_admin;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app.begin_session(uuid, text),
  app_private.bind_session_context(uuid, text),
  app.begin_service_session(text)
TO dravya_api_request, dravya_api_admin;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 6. Fail the migration if any invariant above does not hold
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(rolname, ', ') INTO v_bad
  FROM pg_roles
  WHERE rolname IN ('dravya_api_request', 'dravya_api_admin')
    AND (rolsuper OR rolbypassrls OR NOT rolcanlogin OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'Login role safety violated: %', v_bad;
  END IF;

  SELECT string_agg(n.nspname || '.' || c.relname, ', ') INTO v_bad
  FROM pg_class AS c
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  JOIN pg_roles AS r ON r.oid = c.relowner
  WHERE r.rolname IN ('dravya_api_request', 'dravya_api_admin');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'API login roles must own nothing: %', v_bad;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_auth_members AS m
    JOIN pg_roles AS member ON member.oid = m.member
    JOIN pg_roles AS granted ON granted.oid = m.roleid
    WHERE member.rolname = 'dravya_api_request' AND granted.rolname = 'app_request'
      AND m.set_option AND NOT m.inherit_option
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_auth_members AS m
    JOIN pg_roles AS member ON member.oid = m.member
    JOIN pg_roles AS granted ON granted.oid = m.roleid
    WHERE member.rolname = 'dravya_api_admin' AND granted.rolname = 'app_admin'
      AND m.set_option AND NOT m.inherit_option
  ) THEN
    RAISE EXCEPTION 'API login roles must be SET-only members of exactly their app_* role';
  END IF;

  IF has_table_privilege('dravya_api_request', 'public.users', 'SELECT')
     OR has_table_privilege('dravya_api_admin', 'public.users', 'SELECT') THEN
    RAISE EXCEPTION 'API login roles must hold no table privileges of their own';
  END IF;

  IF NOT (SELECT c.relrowsecurity AND c.relforcerowsecurity FROM pg_class AS c WHERE c.oid = 'public.refresh_tokens'::regclass) THEN
    RAISE EXCEPTION 'refresh_tokens must ENABLE + FORCE ROW LEVEL SECURITY';
  END IF;
END
$$;
