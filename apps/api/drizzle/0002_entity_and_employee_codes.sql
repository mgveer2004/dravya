-- =============================================================================
-- 0002 · Immutable business codes for doctors, chemists, and staff
--
--   doctors.code         DHC26HCPA0001  (A0001 … A9999 → B0001 … Z9999)
--   chemists.code        DHC26PHRA0001
--   users.employee_code  DHC26SMA001 / DHC26RBMA001 / DHC26ASMA001 / DHC26MRA001 (A001 … Z999)
--                        CEO: always NULL
--
-- YY is the Asia/Kolkata year at insert. Each type/role draws from its own sequence, so
-- concurrent inserts (parallel ASMs/MRs, offline batch sync) never collide; sequences are
-- non-transactional, so rolled-back inserts leave gaps and codes are never reused. MAXVALUE
-- with NO CYCLE makes an exhausted series fail loudly instead of wrapping into duplicates.
-- Format patterns mirror packages/shared/src/codes.ts.
-- =============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.doctors) OR EXISTS (SELECT 1 FROM public.chemists)
     OR EXISTS (SELECT 1 FROM public.users) THEN
    RAISE EXCEPTION '0002 expects empty users/doctors/chemists (NOT NULL codes need a backfill plan)';
  END IF;
END
$$;
--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "employee_code" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "chemists" ADD COLUMN "code" text NOT NULL;--> statement-breakpoint
ALTER TABLE "doctors" ADD COLUMN "code" text NOT NULL;--> statement-breakpoint
ALTER TABLE "chemists" ADD CONSTRAINT "chemists_code_unique" UNIQUE("code");--> statement-breakpoint
ALTER TABLE "doctors" ADD CONSTRAINT "doctors_code_unique" UNIQUE("code");--> statement-breakpoint
ALTER TABLE "chemists" ADD CONSTRAINT "chemists_code_format" CHECK (code ~ '^DHC[0-9]{2}PHR[A-Z](?!0000)[0-9]{4}$');--> statement-breakpoint
ALTER TABLE "doctors" ADD CONSTRAINT "doctors_code_format" CHECK (code ~ '^DHC[0-9]{2}HCP[A-Z](?!0000)[0-9]{4}$');--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_only_ceo_has_no_employee_code" CHECK ((role = 'CEO') = (employee_code IS NULL));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_employee_code_format" CHECK (employee_code IS NULL OR employee_code ~ '^DHC[0-9]{2}(SM|RBM|ASM|MR)[A-Z](?!000)[0-9]{3}$');--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- Sequences (schema "app": already USAGE-granted to the app roles, invisible to drizzle-kit)
-- -----------------------------------------------------------------------------
-- 26 series × 9999 = 259974 entity codes; 26 series × 999 = 25974 codes per staff role.
CREATE SEQUENCE IF NOT EXISTS app.doctor_code_seq AS integer MINVALUE 1 MAXVALUE 259974 NO CYCLE;
CREATE SEQUENCE IF NOT EXISTS app.chemist_code_seq AS integer MINVALUE 1 MAXVALUE 259974 NO CYCLE;
CREATE SEQUENCE IF NOT EXISTS app.employee_code_sm_seq AS integer MINVALUE 1 MAXVALUE 25974 NO CYCLE;
CREATE SEQUENCE IF NOT EXISTS app.employee_code_rbm_seq AS integer MINVALUE 1 MAXVALUE 25974 NO CYCLE;
CREATE SEQUENCE IF NOT EXISTS app.employee_code_asm_seq AS integer MINVALUE 1 MAXVALUE 25974 NO CYCLE;
CREATE SEQUENCE IF NOT EXISTS app.employee_code_mr_seq AS integer MINVALUE 1 MAXVALUE 25974 NO CYCLE;

REVOKE ALL ON SEQUENCE app.doctor_code_seq, app.chemist_code_seq, app.employee_code_sm_seq,
  app.employee_code_rbm_seq, app.employee_code_asm_seq, app.employee_code_mr_seq FROM PUBLIC;

-- The code triggers run as the inserting role, which therefore needs USAGE (nextval) on the
-- sequence it draws from: app_request inserts doctors/chemists; only app_admin inserts users.
GRANT USAGE ON SEQUENCE app.doctor_code_seq, app.chemist_code_seq TO app_request;
GRANT USAGE ON SEQUENCE app.employee_code_sm_seq, app.employee_code_rbm_seq, app.employee_code_asm_seq,
  app.employee_code_mr_seq TO app_admin;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- BEFORE INSERT: assign codes, overwriting anything the client sent
-- -----------------------------------------------------------------------------
-- TG_ARGV: [0] type infix (HCP / PHR), [1] sequence.
CREATE FUNCTION app_private.assign_entity_code()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_n bigint := nextval(TG_ARGV[1]::regclass);
BEGIN
  NEW.code := 'DHC'
    || to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YY')
    || TG_ARGV[0]
    || chr(65 + ((v_n - 1) / 9999)::int)
    || lpad((((v_n - 1) % 9999) + 1)::text, 4, '0');
  RETURN NEW;
END
$$;

CREATE FUNCTION app_private.assign_employee_code()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_infix text;
  v_seq text;
  v_n bigint;
BEGIN
  IF NEW.role = 'CEO' THEN
    NEW.employee_code := NULL;
    RETURN NEW;
  END IF;

  CASE NEW.role::text
    WHEN 'SENIOR_MANAGER' THEN v_infix := 'SM'; v_seq := 'app.employee_code_sm_seq';
    WHEN 'RBM' THEN v_infix := 'RBM'; v_seq := 'app.employee_code_rbm_seq';
    WHEN 'ASM' THEN v_infix := 'ASM'; v_seq := 'app.employee_code_asm_seq';
    WHEN 'MR' THEN v_infix := 'MR'; v_seq := 'app.employee_code_mr_seq';
  END CASE;

  v_n := nextval(v_seq::regclass);
  NEW.employee_code := 'DHC'
    || to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YY')
    || v_infix
    || chr(65 + ((v_n - 1) / 999)::int)
    || lpad((((v_n - 1) % 999) + 1)::text, 3, '0');
  RETURN NEW;
END
$$;

CREATE TRIGGER doctors_assign_code
BEFORE INSERT ON public.doctors
FOR EACH ROW EXECUTE FUNCTION app_private.assign_entity_code('HCP', 'app.doctor_code_seq');

CREATE TRIGGER chemists_assign_code
BEFORE INSERT ON public.chemists
FOR EACH ROW EXECUTE FUNCTION app_private.assign_entity_code('PHR', 'app.chemist_code_seq');

CREATE TRIGGER users_assign_employee_code
BEFORE INSERT ON public.users
FOR EACH ROW EXECUTE FUNCTION app_private.assign_employee_code();
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- BEFORE UPDATE: codes are immutable for every role, including the table owner
-- -----------------------------------------------------------------------------
-- TG_ARGV: [0] code column name.
CREATE FUNCTION app_private.reject_code_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (to_jsonb(NEW) -> TG_ARGV[0]) IS DISTINCT FROM (to_jsonb(OLD) -> TG_ARGV[0]) THEN
    RAISE EXCEPTION '%.% is immutable', TG_TABLE_NAME, TG_ARGV[0] USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER doctors_code_immutable
BEFORE UPDATE ON public.doctors
FOR EACH ROW EXECUTE FUNCTION app_private.reject_code_change('code');

CREATE TRIGGER chemists_code_immutable
BEFORE UPDATE ON public.chemists
FOR EACH ROW EXECUTE FUNCTION app_private.reject_code_change('code');

CREATE TRIGGER users_employee_code_immutable
BEFORE UPDATE ON public.users
FOR EACH ROW EXECUTE FUNCTION app_private.reject_code_change('employee_code');

REVOKE ALL ON FUNCTION app_private.assign_entity_code(), app_private.assign_employee_code(),
  app_private.reject_code_change() FROM PUBLIC;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- Invariants: fail the migration if the privilege model does not hold
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_bad text[] := ARRAY[]::text[];
BEGIN
  IF NOT has_column_privilege('app_request', 'public.doctors', 'code', 'SELECT')
     OR NOT has_column_privilege('app_request', 'public.chemists', 'code', 'SELECT')
     OR NOT has_column_privilege('app_request', 'public.users', 'employee_code', 'SELECT') THEN
    v_bad := v_bad || 'app_request cannot SELECT codes'::text;
  END IF;
  IF has_column_privilege('app_request', 'public.doctors', 'code', 'UPDATE')
     OR has_column_privilege('app_request', 'public.chemists', 'code', 'UPDATE')
     OR has_column_privilege('app_request', 'public.users', 'employee_code', 'UPDATE') THEN
    v_bad := v_bad || 'app_request holds UPDATE on a code column'::text;
  END IF;
  IF NOT has_sequence_privilege('app_request', 'app.doctor_code_seq', 'USAGE')
     OR NOT has_sequence_privilege('app_request', 'app.chemist_code_seq', 'USAGE') THEN
    v_bad := v_bad || 'app_request lacks USAGE on entity code sequences'::text;
  END IF;
  IF NOT has_sequence_privilege('app_admin', 'app.employee_code_mr_seq', 'USAGE') THEN
    v_bad := v_bad || 'app_admin lacks USAGE on employee code sequences'::text;
  END IF;
  IF (SELECT count(*) FROM pg_trigger
      WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
        'doctors_assign_code', 'chemists_assign_code', 'users_assign_employee_code',
        'doctors_code_immutable', 'chemists_code_immutable', 'users_employee_code_immutable')) <> 6 THEN
    v_bad := v_bad || 'code triggers missing or disabled'::text;
  END IF;
  IF cardinality(v_bad) > 0 THEN
    RAISE EXCEPTION 'Business-code invariants violated: %', array_to_string(v_bad, '; ');
  END IF;
END
$$;
