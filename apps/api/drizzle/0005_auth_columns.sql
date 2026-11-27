-- =============================================================================
-- 0005 · First-party password authentication columns on users
--
--   password_hash         scrypt$N$r$p$salt$hash, written and read only through app_admin
--                         (login lookup, password change, user creation). Every other role,
--                         including app_request, has zero privileges on it.
--   must_change_password  true for every invited user until they replace the temporary password.
--   phone                 required, canonical Indian mobile (+91 + 10 digits starting 6–9);
--                         pattern mirrors packages/shared/src/users.ts.
--   id                    generated here now that the API issues its own credentials.
--   users_single_ceo_key  at most one CEO row, so the bootstrap script stays idempotent under races.
-- =============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.users) THEN
    RAISE EXCEPTION '0005 expects an empty users table (NOT NULL password_hash / phone need a backfill plan)';
  END IF;
END
$$;
--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "phone" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "password_hash" text NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "must_change_password" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "users_single_ceo_key" ON "users" USING btree ("role") WHERE role = 'CEO';--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_phone_format" CHECK (phone ~ '^\+91[6-9][0-9]{9}$');--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_password_hash_format" CHECK (password_hash ~ '^scrypt\$[0-9]+\$[0-9]+\$[0-9]+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$');--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- Column privileges. app_request reads users through an explicit column list (0001), so the new
-- columns start hidden; it gains only must_change_password (the /me profile and the
-- PASSWORD_CHANGE_REQUIRED gate). app_admin keeps its table-level grant.
-- -----------------------------------------------------------------------------
GRANT SELECT (must_change_password) ON public.users TO app_request;
REVOKE ALL (password_hash) ON public.users FROM app_request, app_reporting, app_import_matcher;
--> statement-breakpoint

DO $$
DECLARE
  v_bad text[] := ARRAY[]::text[];
  r text;
  p text;
BEGIN
  FOR r IN
    SELECT rolname FROM pg_roles
    WHERE rolname IN ('app_request', 'app_reporting', 'app_import_matcher', 'anon', 'authenticated', 'service_role')
  LOOP
    FOREACH p IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] LOOP
      IF has_column_privilege(r, 'public.users', 'password_hash', p) THEN
        v_bad := v_bad || (r || ':' || p);
      END IF;
    END LOOP;
  END LOOP;

  IF NOT has_column_privilege('app_admin', 'public.users', 'password_hash', 'SELECT')
     OR NOT has_column_privilege('app_admin', 'public.users', 'password_hash', 'UPDATE') THEN
    v_bad := v_bad || 'app_admin:missing';
  END IF;
  IF NOT has_column_privilege('app_request', 'public.users', 'must_change_password', 'SELECT') THEN
    v_bad := v_bad || 'app_request:must_change_password';
  END IF;

  IF cardinality(v_bad) > 0 THEN
    RAISE EXCEPTION '0005: password_hash privilege model violated: %', v_bad;
  END IF;
END
$$;
