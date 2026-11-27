-- =============================================================================
-- 0001 · Security, roles, RLS, reporting views, partitions & cron
--
-- Runs as `postgres` over the Supavisor Session Pooler (port 5432). Tables are owned by
-- postgres; the four app roles are NOLOGIN, never own anything, and hold no BYPASSRLS.
-- Runtime connections log in as postgres (port 6543) and drop privileges per transaction
-- via app.begin_session / app.begin_reporting_session / app.begin_service_session.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Extensions
-- -----------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
-- pg_cron's control file pins it to pg_catalog (WITH SCHEMA extensions is rejected); its
-- objects live in the dedicated "cron" schema.
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 2. Constrained roles
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['app_request', 'app_import_matcher', 'app_reporting', 'app_admin'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format(
        'CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',
        r
      );
    ELSE
      EXECUTE format(
        'ALTER ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',
        r
      );
    END IF;
    -- SET TRUE lets pooled postgres sessions SET LOCAL ROLE; INHERIT FALSE keeps postgres from
    -- silently accumulating app-role privileges.
    EXECUTE format('GRANT %I TO postgres WITH INHERIT FALSE, SET TRUE', r);
  END LOOP;
END
$$;

-- Role-level settings only take effect when a role LOGS IN. Because these roles are entered via
-- SET LOCAL ROLE, the session bootstrap functions below re-apply the same values
-- transaction-locally; these ALTER ROLE values are the declared source of truth.
ALTER ROLE app_request SET statement_timeout = '10s';
ALTER ROLE app_reporting SET statement_timeout = '15s';
ALTER ROLE app_import_matcher SET statement_timeout = '60s';
ALTER ROLE app_admin SET statement_timeout = '60s';
ALTER ROLE app_request SET idle_in_transaction_session_timeout = '15s';
ALTER ROLE app_reporting SET idle_in_transaction_session_timeout = '15s';
ALTER ROLE app_import_matcher SET idle_in_transaction_session_timeout = '15s';
ALTER ROLE app_admin SET idle_in_transaction_session_timeout = '15s';
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 3. Schemas & baseline privileges
-- -----------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS app;
CREATE SCHEMA IF NOT EXISTS app_private;
CREATE SCHEMA IF NOT EXISTS reporting;

REVOKE ALL ON SCHEMA app, app_private, reporting FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;

GRANT USAGE ON SCHEMA public, app, extensions TO app_request, app_import_matcher, app_reporting, app_admin;
GRANT USAGE ON SCHEMA reporting TO app_reporting;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 4. Signed, transaction-local session context
--
-- app.user_id / app.role are plain GUCs, so anything that can run SQL could set them. Every
-- read therefore goes through app.current_user_id() / app.current_app_role(), which only trust
-- the values when app.session_sig is a valid HMAC (secret readable by postgres alone) bound to
-- this backend and this transaction. A forged or replayed context resolves to NULL = deny all.
-- -----------------------------------------------------------------------------
CREATE TABLE app_private.session_secret (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  secret bytea NOT NULL DEFAULT extensions.gen_random_bytes(32),
  rotated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO app_private.session_secret DEFAULT VALUES ON CONFLICT DO NOTHING;

CREATE FUNCTION app_private.session_signature(p_user_id text, p_role text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT encode(
    extensions.hmac(
      convert_to(
        p_user_id || '|' || p_role || '|' || pg_backend_pid()::text || '|'
          || extract(epoch FROM transaction_timestamp())::text,
        'UTF8'
      ),
      s.secret,
      'sha256'
    ),
    'hex'
  )
  FROM app_private.session_secret AS s
$$;

-- Verifies the user against `users` and binds the signed context. SECURITY DEFINER so the
-- lookup and the secret never depend on the caller's privileges.
CREATE FUNCTION app_private.bind_session_context(p_user_id uuid, p_role text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_status public.user_status;
  v_role public.user_role;
BEGIN
  IF p_user_id IS NULL OR p_role IS NULL THEN
    RAISE EXCEPTION 'ROLE_MISMATCH' USING ERRCODE = 'DV401';
  END IF;

  SELECT u.status, u.role INTO v_status, v_role
  FROM public.users AS u
  WHERE u.id = p_user_id;

  IF NOT FOUND OR v_status = 'EXITED' THEN
    RAISE EXCEPTION 'USER_EXITED' USING ERRCODE = 'DV401';
  ELSIF v_status = 'SUSPENDED' THEN
    RAISE EXCEPTION 'USER_SUSPENDED' USING ERRCODE = 'DV401';
  ELSIF v_status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'USER_SUSPENDED' USING ERRCODE = 'DV401';
  ELSIF v_role::text <> p_role THEN
    RAISE EXCEPTION 'ROLE_MISMATCH' USING ERRCODE = 'DV401';
  END IF;

  PERFORM set_config('app.user_id', p_user_id::text, true);
  PERFORM set_config('app.role', p_role, true);
  PERFORM set_config('app.session_sig', app_private.session_signature(p_user_id::text, p_role), true);
END
$$;

-- Request-path entry point: SELECT app.begin_session($1, $2) as the first statement of every
-- withSession() transaction. SECURITY INVOKER on purpose: PostgreSQL rejects changing "role"
-- inside a SECURITY DEFINER function, so the definer work lives in bind_session_context.
CREATE FUNCTION app.begin_session(p_user_id uuid, p_role text)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app_private.bind_session_context(p_user_id, p_role);
  PERFORM set_config('statement_timeout', '10s', true);
  PERFORM set_config('idle_in_transaction_session_timeout', '15s', true);
  PERFORM set_config('role', 'app_request', true);
END
$$;

-- CEO Text-to-SQL entry point on the isolated reporting pool: read-only, 15s, app_reporting.
CREATE FUNCTION app.begin_reporting_session(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app_private.bind_session_context(p_user_id, 'CEO');
  PERFORM set_config('transaction_read_only', 'on', true);
  PERFORM set_config('statement_timeout', '15s', true);
  PERFORM set_config('idle_in_transaction_session_timeout', '15s', true);
  PERFORM set_config('role', 'app_reporting', true);
END
$$;

-- Userless background pools (stockist matching, partition / erasure / purge maintenance).
CREATE FUNCTION app.begin_service_session(p_role text)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_role NOT IN ('app_import_matcher', 'app_admin') THEN
    RAISE EXCEPTION 'UNSUPPORTED_SERVICE_ROLE: %', p_role USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('statement_timeout', '60s', true);
  PERFORM set_config('idle_in_transaction_session_timeout', '15s', true);
  PERFORM set_config('role', p_role, true);
END
$$;

CREATE FUNCTION app.current_user_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_user_id text := current_setting('app.user_id', true);
  v_role text := current_setting('app.role', true);
  v_sig text := current_setting('app.session_sig', true);
BEGIN
  IF coalesce(v_user_id, '') = '' OR coalesce(v_role, '') = '' OR coalesce(v_sig, '') = '' THEN
    RETURN NULL;
  END IF;
  IF v_sig IS DISTINCT FROM app_private.session_signature(v_user_id, v_role) THEN
    RETURN NULL;
  END IF;
  RETURN v_user_id::uuid;
END
$$;

CREATE FUNCTION app.current_app_role()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_user_id text := current_setting('app.user_id', true);
  v_role text := current_setting('app.role', true);
  v_sig text := current_setting('app.session_sig', true);
BEGIN
  IF coalesce(v_user_id, '') = '' OR coalesce(v_role, '') = '' OR coalesce(v_sig, '') = '' THEN
    RETURN NULL;
  END IF;
  IF v_sig IS DISTINCT FROM app_private.session_signature(v_user_id, v_role) THEN
    RETURN NULL;
  END IF;
  RETURN v_role;
END
$$;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 5. Scope helpers used by policies (always wrapped as IN (SELECT ...) so they run once per query)
-- -----------------------------------------------------------------------------

-- Caller plus everyone beneath them (CEO = everyone).
CREATE FUNCTION app.my_subtree_user_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.descendant_id
  FROM public.user_hierarchy_closure AS c
  WHERE c.ancestor_id = app.current_user_id()
$$;

-- Subtree plus the caller's management chain (e.g. an MR can read their ASM's name).
CREATE FUNCTION app.my_related_user_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.descendant_id FROM public.user_hierarchy_closure AS c WHERE c.ancestor_id = app.current_user_id()
  UNION
  SELECT c.ancestor_id FROM public.user_hierarchy_closure AS c WHERE c.descendant_id = app.current_user_id()
$$;

-- Territory rows visible to the caller: CEO everything; Senior Manager their states; RBM their
-- cities; ASM their zones; MR their actively assigned Micro-Areas (with parent ids for labels).
CREATE FUNCTION app.my_territory()
RETURNS TABLE (state_id uuid, city_id uuid, zone_id uuid, micro_area_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH me AS (
    SELECT app.current_user_id() AS uid, app.current_app_role() AS role
  )
  SELECT s.id, c.id, z.id, m.id
  FROM me
  CROSS JOIN public.states AS s
  LEFT JOIN public.cities AS c ON c.state_id = s.id
  LEFT JOIN public.zones AS z ON z.city_id = c.id
  LEFT JOIN public.micro_areas AS m ON m.zone_id = z.id
  WHERE me.uid IS NOT NULL
    AND (
      me.role = 'CEO'
      OR s.senior_manager_user_id = me.uid
      OR c.rbm_user_id = me.uid
      OR z.asm_user_id = me.uid
      OR EXISTS (
        SELECT 1
        FROM public.micro_area_assignments AS a
        WHERE a.micro_area_id = m.id
          AND a.mr_user_id = me.uid
          AND a.unassigned_at IS NULL
      )
    )
$$;

CREATE FUNCTION app.my_micro_area_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.micro_area_id FROM app.my_territory() AS t WHERE t.micro_area_id IS NOT NULL
$$;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 6. Triggers: hierarchy closure, integrity guards, append-only enforcement
-- -----------------------------------------------------------------------------

-- Every user reports to exactly the next tier up; no cycles; no role change while managing anyone.
CREATE FUNCTION app_private.users_validate_hierarchy()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_expected public.user_role;
  v_manager_role public.user_role;
BEGIN
  v_expected := CASE NEW.role
    WHEN 'MR' THEN 'ASM'
    WHEN 'ASM' THEN 'RBM'
    WHEN 'RBM' THEN 'SENIOR_MANAGER'
    WHEN 'SENIOR_MANAGER' THEN 'CEO'
    ELSE NULL
  END::public.user_role;

  IF NEW.manager_id IS NOT NULL THEN
    SELECT u.role INTO v_manager_role FROM public.users AS u WHERE u.id = NEW.manager_id;
    IF v_manager_role IS DISTINCT FROM v_expected THEN
      RAISE EXCEPTION 'A % must report to a %, not %', NEW.role, v_expected, v_manager_role
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.manager_id IS DISTINCT FROM OLD.manager_id
       AND NEW.manager_id IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM public.user_hierarchy_closure AS c
         WHERE c.ancestor_id = NEW.id AND c.descendant_id = NEW.manager_id
       ) THEN
      RAISE EXCEPTION 'Reporting cycle: % cannot report to their own descendant', NEW.id
        USING ERRCODE = '23514';
    END IF;
    IF NEW.role IS DISTINCT FROM OLD.role
       AND EXISTS (SELECT 1 FROM public.users AS u WHERE u.manager_id = NEW.id) THEN
      RAISE EXCEPTION 'Reassign the direct reports of % before changing their role', NEW.id
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END
$$;

CREATE TRIGGER users_validate_hierarchy
BEFORE INSERT OR UPDATE OF role, manager_id ON public.users
FOR EACH ROW EXECUTE FUNCTION app_private.users_validate_hierarchy();

-- Keeps user_hierarchy_closure exact: self row on insert, subtree detach + re-attach on manager change.
-- Deletes cascade via the closure foreign keys.
CREATE FUNCTION app_private.users_maintain_closure()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.user_hierarchy_closure (ancestor_id, descendant_id, depth)
    SELECT NEW.id, NEW.id, 0
    UNION ALL
    SELECT c.ancestor_id, NEW.id, c.depth + 1
    FROM public.user_hierarchy_closure AS c
    WHERE c.descendant_id = NEW.manager_id;
    RETURN NULL;
  END IF;

  IF NEW.manager_id IS NOT DISTINCT FROM OLD.manager_id THEN
    RETURN NULL;
  END IF;

  DELETE FROM public.user_hierarchy_closure AS link
  USING public.user_hierarchy_closure AS sub, public.user_hierarchy_closure AS sup
  WHERE sub.ancestor_id = NEW.id
    AND link.descendant_id = sub.descendant_id
    AND sup.descendant_id = NEW.id
    AND sup.ancestor_id <> NEW.id
    AND link.ancestor_id = sup.ancestor_id;

  IF NEW.manager_id IS NOT NULL THEN
    INSERT INTO public.user_hierarchy_closure (ancestor_id, descendant_id, depth)
    SELECT sup.ancestor_id, sub.descendant_id, sup.depth + sub.depth + 1
    FROM public.user_hierarchy_closure AS sup
    JOIN public.user_hierarchy_closure AS sub ON sub.ancestor_id = NEW.id
    WHERE sup.descendant_id = NEW.manager_id;
  END IF;

  RETURN NULL;
END
$$;

CREATE TRIGGER users_maintain_closure
AFTER INSERT OR UPDATE OF manager_id ON public.users
FOR EACH ROW EXECUTE FUNCTION app_private.users_maintain_closure();

-- Append-only: rejects UPDATE/DELETE from every role. Changes issued by foreign-key actions
-- (pg_trigger_depth() > 1, e.g. DPDP erasure cascades / SET NULL) are allowed through.
CREATE FUNCTION app_private.reject_append_only_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  RAISE EXCEPTION '% is append-only; % rejected', TG_TABLE_NAME, TG_OP USING ERRCODE = '42501';
END
$$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'entity_approval_logs', 'questionnaire_response_items', 'field_alerts',
    'pii_access_audit', 'exec_query_log', 'consent_records'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app_private.reject_append_only_mutation()',
      t || '_append_only', t
    );
  END LOOP;
END
$$;

-- location_pings is append-only except for flipping is_latest.
CREATE FUNCTION app_private.location_pings_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'DELETE' OR (to_jsonb(NEW) - 'is_latest') IS DISTINCT FROM (to_jsonb(OLD) - 'is_latest') THEN
    RAISE EXCEPTION 'location_pings is append-only (only is_latest may change)' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER location_pings_append_only
BEFORE UPDATE OR DELETE ON public.location_pings
FOR EACH ROW EXECUTE FUNCTION app_private.location_pings_guard();

-- MR sessions may only touch the listed execution columns; planning columns stay ASM-owned.
CREATE FUNCTION app_private.enforce_mr_column_allowlist()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF current_user = 'app_request'
     AND app.current_app_role() = 'MR'
     AND (to_jsonb(NEW) - TG_ARGV::text[]) IS DISTINCT FROM (to_jsonb(OLD) - TG_ARGV::text[]) THEN
    RAISE EXCEPTION 'MR may only update (%) on %', array_to_string(TG_ARGV, ', '), TG_TABLE_NAME
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER route_plans_mr_columns
BEFORE UPDATE ON public.route_plans
FOR EACH ROW EXECUTE FUNCTION app_private.enforce_mr_column_allowlist(
  'route_started_at', 'navigation_started_at', 'route_ended_at', 'updated_at'
);

CREATE TRIGGER route_plan_stops_mr_columns
BEFORE UPDATE ON public.route_plan_stops
FOR EACH ROW EXECUTE FUNCTION app_private.enforce_mr_column_allowlist(
  'status', 'arrived_at', 'completed_at', 'divert_reason', 'updated_at'
);

CREATE TRIGGER route_stop_targets_mr_columns
BEFORE UPDATE ON public.route_stop_targets
FOR EACH ROW EXECUTE FUNCTION app_private.enforce_mr_column_allowlist(
  'status', 'finished_at', 'updated_at'
);

-- Deviation state is derived from the stop, never from the client payload.
CREATE FUNCTION app_private.visits_derive_deviation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_origin public.stop_origin;
BEGIN
  SELECT s.origin INTO v_origin FROM public.route_plan_stops AS s WHERE s.id = NEW.route_plan_stop_id;
  IF v_origin = 'MR_AD_HOC' THEN
    NEW.deviation_status := 'UNAPPROVED_DEVIATION';
    NEW.counts_toward_kpi := false;
  ELSE
    NEW.deviation_status := NULL;
    NEW.counts_toward_kpi := true;
  END IF;
  NEW.approved_by := NULL;
  NEW.approved_at := NULL;
  NEW.invalidated_at := NULL;
  RETURN NEW;
END
$$;

CREATE TRIGGER visits_derive_deviation
BEFORE INSERT ON public.visits
FOR EACH ROW EXECUTE FUNCTION app_private.visits_derive_deviation();

-- total_visit_count drives the 9-visit questionnaire: +1 only for a met submission
-- (ON_SITE / SUBMITTED_VIA_WATERMARK), and for ad-hoc visits only once the ASM approves.
CREATE FUNCTION app_private.visits_increment_visit_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_counts boolean;
BEGIN
  v_counts := NEW.met IS TRUE
    AND NEW.status IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK')
    AND CASE
      WHEN TG_OP = 'INSERT' THEN NEW.deviation_status IS NULL
      ELSE OLD.deviation_status = 'UNAPPROVED_DEVIATION' AND NEW.deviation_status = 'APPROVED'
    END;

  IF v_counts THEN
    IF NEW.target_type = 'DOCTOR' THEN
      UPDATE public.doctors SET total_visit_count = total_visit_count + 1 WHERE id = NEW.doctor_id;
    ELSE
      UPDATE public.chemists SET total_visit_count = total_visit_count + 1 WHERE id = NEW.chemist_id;
    END IF;
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER visits_increment_visit_count
AFTER INSERT OR UPDATE OF deviation_status ON public.visits
FOR EACH ROW EXECUTE FUNCTION app_private.visits_increment_visit_count();
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 7. pii_access_audit monthly partitions
-- -----------------------------------------------------------------------------
CREATE FUNCTION app_private.ensure_pii_access_audit_partitions(p_months_ahead integer DEFAULT 3)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_month date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  v_from date;
  v_name text;
  i integer;
BEGIN
  FOR i IN 0..p_months_ahead LOOP
    v_from := (v_month + make_interval(months => i))::date;
    v_name := 'pii_access_audit_' || to_char(v_from, 'YYYY_MM');
    IF to_regclass('public.' || quote_ident(v_name)) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE public.%I PARTITION OF public.pii_access_audit FOR VALUES FROM (%L) TO (%L)',
        v_name,
        v_from::timestamptz,
        (v_from + interval '1 month')::timestamptz
      );
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_name);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', v_name);
      EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', v_name);
    END IF;
  END LOOP;
END
$$;

-- Current month + next 3.
SELECT app_private.ensure_pii_access_audit_partitions(3);
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 8. Reporting views (CEO Text-to-SQL surface) + allowlist registry
--
-- security_invoker = true: app_reporting's own grants and RLS apply to every base table.
-- Excluded by construction: joint visits & coaching notes, calendars, DLP incidents,
-- free-text MR notes/reasons, contact PII, and INVALIDATED ad-hoc visits.
-- -----------------------------------------------------------------------------
CREATE VIEW reporting.visit_outcomes WITH (security_invoker = true) AS
SELECT
  v.id AS visit_id,
  p.plan_date,
  v.mr_user_id,
  mr.full_name AS mr_name,
  mr.manager_id AS asm_user_id,
  v.target_type,
  v.doctor_id,
  d.full_name AS doctor_name,
  d.specialty AS doctor_specialty,
  v.chemist_id,
  c.name AS chemist_name,
  ma.id AS micro_area_id,
  ma.code AS micro_area_code,
  v.status,
  v.met,
  v.deviation_status,
  v.counts_toward_kpi,
  v.occurred_at,
  v.time_on_site_seconds
FROM public.visits AS v
JOIN public.route_plans AS p ON p.id = v.route_plan_id
JOIN public.users AS mr ON mr.id = v.mr_user_id
LEFT JOIN public.doctors AS d ON d.id = v.doctor_id
LEFT JOIN public.chemists AS c ON c.id = v.chemist_id
LEFT JOIN public.micro_areas AS ma ON ma.id = coalesce(d.micro_area_id, c.micro_area_id)
WHERE v.deviation_status IS DISTINCT FROM 'INVALIDATED';

CREATE VIEW reporting.mr_daily_summary WITH (security_invoker = true) AS
SELECT
  p.plan_date,
  p.mr_user_id,
  mr.full_name AS mr_name,
  mr.manager_id AS asm_user_id,
  count(*) AS planned_targets,
  count(*) FILTER (WHERE t.status IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK')) AS submitted,
  count(*) FILTER (WHERE t.status = 'DID_NOT_MEET') AS did_not_meet,
  count(*) FILTER (WHERE t.status = 'MR_DIVERTED') AS mr_diverted,
  count(*) FILTER (WHERE t.status = 'LEFT_WITHOUT_SUBMIT') AS left_without_submit,
  count(*) FILTER (WHERE t.status = 'EOD_AUTO_DIVERT') AS eod_auto_divert,
  count(*) FILTER (WHERE t.status = 'PLANNED') AS remaining
FROM public.route_plans AS p
JOIN public.users AS mr ON mr.id = p.mr_user_id
JOIN public.route_plan_stops AS s ON s.route_plan_id = p.id
JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s.id
WHERE s.deviation_status IS DISTINCT FROM 'INVALIDATED'
GROUP BY p.plan_date, p.mr_user_id, mr.full_name, mr.manager_id;

CREATE VIEW reporting.entity_directory WITH (security_invoker = true) AS
SELECT
  'DOCTOR'::public.target_type AS target_type,
  d.id AS entity_id,
  d.full_name AS name,
  d.specialty,
  d.category,
  d.facility_type,
  d.status,
  d.micro_area_id,
  d.total_visit_count,
  d.created_at
FROM public.doctors AS d
UNION ALL
SELECT
  'CHEMIST'::public.target_type,
  c.id,
  c.name,
  NULL,
  NULL,
  NULL,
  c.status,
  c.micro_area_id,
  c.total_visit_count,
  c.created_at
FROM public.chemists AS c;

CREATE VIEW reporting.territory_structure WITH (security_invoker = true) AS
SELECT
  s.id AS state_id,
  s.name AS state_name,
  s.senior_manager_user_id,
  c.id AS city_id,
  c.name AS city_name,
  c.code AS city_code,
  c.rbm_user_id,
  z.id AS zone_id,
  z.name AS zone_name,
  z.asm_user_id,
  m.id AS micro_area_id,
  m.code AS micro_area_code,
  m.name AS micro_area_name,
  a.mr_user_id AS assigned_mr_user_id
FROM public.states AS s
LEFT JOIN public.cities AS c ON c.state_id = s.id
LEFT JOIN public.zones AS z ON z.city_id = c.id
LEFT JOIN public.micro_areas AS m ON m.zone_id = z.id
LEFT JOIN public.micro_area_assignments AS a ON a.micro_area_id = m.id AND a.unassigned_at IS NULL;

CREATE VIEW reporting.approved_stockist_sales WITH (security_invoker = true) AS
SELECT
  l.id AS sales_line_id,
  u.stockist_name,
  u.period_start,
  u.period_end,
  l.raw_product_name AS product_name,
  l.quantity,
  l.amount,
  l.matched_doctor_id,
  l.matched_chemist_id,
  l.matched_mr_user_id,
  l.approved_at
FROM public.stockist_sales_lines AS l
JOIN public.stockist_uploads AS u ON u.id = l.upload_id
WHERE l.approval_status = 'APPROVED';

CREATE TABLE app.reporting_views_allowlist (
  view_name text PRIMARY KEY CHECK (view_name ~ '^reporting\.[a-z_]+$'),
  description text NOT NULL,
  max_rows integer NOT NULL DEFAULT 1000 CHECK (max_rows BETWEEN 1 AND 5000)
);

INSERT INTO app.reporting_views_allowlist (view_name, description) VALUES
  ('reporting.visit_outcomes', 'One row per closed visit target (no free text, no joint-visit data, INVALIDATED excluded).'),
  ('reporting.mr_daily_summary', 'Per-MR per-day planned vs submitted / did-not-meet / diverted / left / end-of-day counts.'),
  ('reporting.entity_directory', 'Doctors and chemists without contact details.'),
  ('reporting.territory_structure', 'State > city > zone > micro-area tree with owners and the active MR.'),
  ('reporting.approved_stockist_sales', 'Approved stockist sales lines with their matched party and MR.');
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 9. Table & column privileges (least privilege; RLS below decides which rows)
-- -----------------------------------------------------------------------------

-- app_request ---------------------------------------------------------------
GRANT SELECT (id, employee_code, full_name, email, phone, role, status, manager_id, device_platform,
              status_changed_at, created_at, updated_at)
  ON public.users TO app_request;
GRANT UPDATE (push_token, device_platform, updated_at) ON public.users TO app_request;
GRANT SELECT ON public.user_hierarchy_closure TO app_request;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_calendar_events TO app_request;

GRANT SELECT ON public.states, public.cities, public.zones, public.micro_areas, public.sub_localities
  TO app_request;
GRANT UPDATE (senior_manager_user_id, updated_at) ON public.states TO app_request;
GRANT UPDATE (rbm_user_id, updated_at) ON public.cities TO app_request;
GRANT INSERT ON public.zones TO app_request;
GRANT UPDATE (name, asm_user_id, updated_at) ON public.zones TO app_request;
GRANT INSERT ON public.micro_areas TO app_request;
GRANT UPDATE (zone_id, name, code, split_suffix, updated_at) ON public.micro_areas TO app_request;
GRANT INSERT ON public.sub_localities TO app_request;
GRANT UPDATE (micro_area_id, name, updated_at) ON public.sub_localities TO app_request;
GRANT SELECT, INSERT ON public.micro_area_assignments TO app_request;
GRANT UPDATE (unassigned_at, unassigned_by) ON public.micro_area_assignments TO app_request;
GRANT SELECT, INSERT ON public.territory_split_requests TO app_request;
GRANT UPDATE (status, reviewed_by, reviewed_at, rejection_reason, new_micro_area_id)
  ON public.territory_split_requests TO app_request;

GRANT SELECT, INSERT ON public.doctors, public.chemists TO app_request;
GRANT UPDATE (full_name, phone, specialty, category, facility_type, shared_pin_doctor_id, sub_locality_id,
              address, latitude, longitude, pin_accuracy_meters, pin_captured_at, status, approved_by,
              approved_at, rejection_reason, updated_at)
  ON public.doctors TO app_request;
GRANT UPDATE (name, owner_name, phone, linked_doctor_id, sub_locality_id, address, latitude, longitude,
              pin_accuracy_meters, pin_captured_at, status, approved_by, approved_at, rejection_reason,
              updated_at)
  ON public.chemists TO app_request;
GRANT SELECT, INSERT ON public.entity_approval_logs TO app_request;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.route_plans, public.route_plan_stops, public.route_stop_targets
  TO app_request;
GRANT SELECT, INSERT ON public.visits TO app_request;
GRANT UPDATE (deviation_status, counts_toward_kpi, approved_by, approved_at) ON public.visits TO app_request;

GRANT SELECT ON public.question_bank TO app_request;
GRANT SELECT, INSERT ON public.ai_pitches TO app_request;
GRANT UPDATE (unlocked_at) ON public.ai_pitches TO app_request;
GRANT SELECT, INSERT ON public.questionnaire_instances TO app_request;
GRANT UPDATE (visit_id, general_note, status, submitted_at) ON public.questionnaire_instances TO app_request;
GRANT SELECT, INSERT ON public.questionnaire_response_items TO app_request;

GRANT SELECT, INSERT ON public.location_pings TO app_request;
GRANT UPDATE (is_latest) ON public.location_pings TO app_request;
GRANT SELECT, INSERT ON public.field_alerts TO app_request;
GRANT SELECT, INSERT ON public.joint_visit_cards TO app_request;
GRANT UPDATE (status, answer_client_uuid, asm_latitude, asm_longitude, asm_accuracy_meters,
              asm_distance_meters, asm_captured_at, coaching_note, answered_at, updated_at)
  ON public.joint_visit_cards TO app_request;
GRANT SELECT ON public.system_settings TO app_request;

GRANT SELECT, INSERT ON public.pii_access_audit, public.exec_query_log, public.notification_log,
  public.consent_records TO app_request;
GRANT SELECT (id, uploaded_by, storage_object_path, original_filename, file_size_bytes, stockist_name,
              period_start, period_end, status, extraction_error, extracted_row_count, created_at,
              extracted_at, purged_at, updated_at)
  ON public.stockist_uploads TO app_request;
GRANT INSERT ON public.stockist_uploads TO app_request;
GRANT SELECT ON public.stockist_sales_lines TO app_request;
GRANT UPDATE (approval_status, approved_by, approved_at, updated_at) ON public.stockist_sales_lines
  TO app_request;
GRANT SELECT ON app.reporting_views_allowlist TO app_request;

-- app_import_matcher (company-wide read of matching tables; writes only unapproved sales columns)
GRANT SELECT (id, full_name, role, status, manager_id) ON public.users TO app_import_matcher;
GRANT SELECT ON public.user_hierarchy_closure, public.micro_area_assignments TO app_import_matcher;
GRANT SELECT (id, code, name, zone_id) ON public.micro_areas TO app_import_matcher;
GRANT SELECT (id, full_name, specialty, facility_type, micro_area_id, status) ON public.doctors
  TO app_import_matcher;
GRANT SELECT (id, name, linked_doctor_id, micro_area_id, status) ON public.chemists TO app_import_matcher;
GRANT SELECT (id, uploaded_by, storage_object_path, stockist_name, period_start, period_end, status,
              created_at)
  ON public.stockist_uploads TO app_import_matcher;
GRANT UPDATE (status, extraction_error, extracted_row_count, extracted_at, updated_at)
  ON public.stockist_uploads TO app_import_matcher;
GRANT SELECT, INSERT ON public.stockist_sales_lines TO app_import_matcher;
GRANT UPDATE (matched_doctor_id, matched_chemist_id, matched_mr_user_id, match_status, match_confidence,
              escalated_at, updated_at)
  ON public.stockist_sales_lines TO app_import_matcher;

-- app_reporting (read-only; column grants mirror exactly what the reporting views project)
GRANT SELECT (id, full_name, role, status, manager_id) ON public.users TO app_reporting;
GRANT SELECT (id, route_plan_id, mr_user_id, target_type, doctor_id, chemist_id, status, met,
              deviation_status, counts_toward_kpi, occurred_at, time_on_site_seconds)
  ON public.visits TO app_reporting;
GRANT SELECT (id, plan_date, mr_user_id) ON public.route_plans TO app_reporting;
GRANT SELECT (id, route_plan_id, deviation_status) ON public.route_plan_stops TO app_reporting;
GRANT SELECT (route_plan_stop_id, status) ON public.route_stop_targets TO app_reporting;
GRANT SELECT (id, full_name, specialty, category, facility_type, status, micro_area_id, total_visit_count,
              created_at)
  ON public.doctors TO app_reporting;
GRANT SELECT (id, name, status, micro_area_id, total_visit_count, created_at) ON public.chemists
  TO app_reporting;
GRANT SELECT (id, name, senior_manager_user_id) ON public.states TO app_reporting;
GRANT SELECT (id, state_id, name, code, rbm_user_id) ON public.cities TO app_reporting;
GRANT SELECT (id, city_id, name, asm_user_id) ON public.zones TO app_reporting;
GRANT SELECT (id, zone_id, code, name) ON public.micro_areas TO app_reporting;
GRANT SELECT (micro_area_id, mr_user_id, unassigned_at) ON public.micro_area_assignments TO app_reporting;
GRANT SELECT (id, stockist_name, period_start, period_end) ON public.stockist_uploads TO app_reporting;
GRANT SELECT (id, upload_id, raw_product_name, quantity, amount, matched_doctor_id, matched_chemist_id,
              matched_mr_user_id, approval_status, approved_at)
  ON public.stockist_sales_lines TO app_reporting;
GRANT SELECT ON ALL TABLES IN SCHEMA reporting TO app_reporting;
GRANT SELECT ON app.reporting_views_allowlist TO app_reporting;

-- app_admin (user lifecycle, master data, push dispatch, PDF purge, DPDP erasure roots)
GRANT SELECT, INSERT, UPDATE, DELETE ON public.users TO app_admin;
GRANT SELECT ON public.user_hierarchy_closure TO app_admin;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.states, public.cities, public.zones, public.micro_areas,
  public.sub_localities, public.micro_area_assignments TO app_admin;
GRANT SELECT, DELETE ON public.doctors, public.chemists TO app_admin;
GRANT SELECT, INSERT, UPDATE ON public.question_bank, public.system_settings TO app_admin;
GRANT SELECT, UPDATE ON public.notification_log TO app_admin;
GRANT SELECT (id, uploaded_by, storage_object_path, status, created_at, purged_at) ON public.stockist_uploads
  TO app_admin;
GRANT UPDATE (status, purged_at, updated_at) ON public.stockist_uploads TO app_admin;
GRANT INSERT ON public.pii_access_audit TO app_admin;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 10. Row-level security policies
--
-- Conventions: uid = (SELECT app.current_user_id()), role = (SELECT app.current_app_role()).
-- Both are NULL without a valid signed session, which makes every app_request policy deny.
-- -----------------------------------------------------------------------------

-- Owner maintenance: SECURITY DEFINER functions, triggers, and pg_cron run as postgres. These keep
-- them working whether or not the platform grants postgres BYPASSRLS. No app role is affected.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'users', 'user_hierarchy_closure', 'states', 'cities', 'zones', 'micro_areas',
    'micro_area_assignments', 'doctors', 'chemists', 'route_plans', 'route_plan_stops',
    'visits', 'questionnaire_instances'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY owner_maintenance ON public.%I TO postgres USING (true) WITH CHECK (true)', t
    );
  END LOOP;
END
$$;
CREATE POLICY owner_maintenance ON app_private.session_secret FOR SELECT TO postgres USING (true);

-- 10.1 Users & hierarchy -----------------------------------------------------
CREATE POLICY users_request_select ON public.users FOR SELECT TO app_request
  USING (id IN (SELECT app.my_related_user_ids()));
CREATE POLICY users_request_update_self ON public.users FOR UPDATE TO app_request
  USING (id = (SELECT app.current_user_id()))
  WITH CHECK (id = (SELECT app.current_user_id()));
CREATE POLICY users_admin_all ON public.users TO app_admin USING (true) WITH CHECK (true);
CREATE POLICY users_matcher_select ON public.users FOR SELECT TO app_import_matcher USING (true);
CREATE POLICY users_reporting_select ON public.users FOR SELECT TO app_reporting
  USING ((SELECT app.current_app_role()) = 'CEO');

CREATE POLICY closure_request_select ON public.user_hierarchy_closure FOR SELECT TO app_request
  USING (
    ancestor_id = (SELECT app.current_user_id())
    OR descendant_id = (SELECT app.current_user_id())
  );
CREATE POLICY closure_matcher_select ON public.user_hierarchy_closure FOR SELECT TO app_import_matcher
  USING (true);
CREATE POLICY closure_admin_select ON public.user_hierarchy_closure FOR SELECT TO app_admin USING (true);

-- Personal diary: self only. No manager, CEO, reporting, admin, or AI access.
CREATE POLICY calendar_self_only ON public.user_calendar_events TO app_request
  USING (user_id = (SELECT app.current_user_id()))
  WITH CHECK (user_id = (SELECT app.current_user_id()));

-- 10.2 Territory & geography ------------------------------------------------
CREATE POLICY states_request_select ON public.states FOR SELECT TO app_request
  USING (id IN (SELECT t.state_id FROM app.my_territory() AS t));
CREATE POLICY states_ceo_update ON public.states FOR UPDATE TO app_request
  USING ((SELECT app.current_app_role()) = 'CEO')
  WITH CHECK ((SELECT app.current_app_role()) = 'CEO');

CREATE POLICY cities_request_select ON public.cities FOR SELECT TO app_request
  USING (id IN (SELECT t.city_id FROM app.my_territory() AS t));
CREATE POLICY cities_senior_manager_update ON public.cities FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'SENIOR_MANAGER'
    AND state_id IN (SELECT t.state_id FROM app.my_territory() AS t)
  )
  WITH CHECK (
    (SELECT app.current_app_role()) = 'SENIOR_MANAGER'
    AND state_id IN (SELECT t.state_id FROM app.my_territory() AS t)
    AND (rbm_user_id IS NULL OR rbm_user_id IN (SELECT app.my_subtree_user_ids()))
  );

CREATE POLICY zones_request_select ON public.zones FOR SELECT TO app_request
  USING (id IN (SELECT t.zone_id FROM app.my_territory() AS t));
CREATE POLICY zones_rbm_insert ON public.zones FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'RBM'
    AND city_id IN (SELECT t.city_id FROM app.my_territory() AS t)
    AND (asm_user_id IS NULL OR asm_user_id IN (SELECT app.my_subtree_user_ids()))
  );
CREATE POLICY zones_rbm_update ON public.zones FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'RBM'
    AND city_id IN (SELECT t.city_id FROM app.my_territory() AS t)
  )
  WITH CHECK (
    (SELECT app.current_app_role()) = 'RBM'
    AND city_id IN (SELECT t.city_id FROM app.my_territory() AS t)
    AND (asm_user_id IS NULL OR asm_user_id IN (SELECT app.my_subtree_user_ids()))
  );

-- Only an RBM adds Micro-Areas / Sub-Localities inside their own region.
CREATE POLICY micro_areas_request_select ON public.micro_areas FOR SELECT TO app_request
  USING (id IN (SELECT app.my_micro_area_ids()));
CREATE POLICY micro_areas_rbm_insert ON public.micro_areas FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'RBM'
    AND created_by = (SELECT app.current_user_id())
    AND zone_id IN (SELECT t.zone_id FROM app.my_territory() AS t)
  );
CREATE POLICY micro_areas_rbm_update ON public.micro_areas FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'RBM'
    AND zone_id IN (SELECT t.zone_id FROM app.my_territory() AS t)
  )
  WITH CHECK (
    (SELECT app.current_app_role()) = 'RBM'
    AND zone_id IN (SELECT t.zone_id FROM app.my_territory() AS t)
  );

CREATE POLICY sub_localities_request_select ON public.sub_localities FOR SELECT TO app_request
  USING (micro_area_id IN (SELECT app.my_micro_area_ids()));
CREATE POLICY sub_localities_rbm_insert ON public.sub_localities FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'RBM'
    AND created_by = (SELECT app.current_user_id())
    AND micro_area_id IN (SELECT app.my_micro_area_ids())
  );
CREATE POLICY sub_localities_rbm_update ON public.sub_localities FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'RBM'
    AND micro_area_id IN (SELECT app.my_micro_area_ids())
  )
  WITH CHECK (
    (SELECT app.current_app_role()) = 'RBM'
    AND micro_area_id IN (SELECT app.my_micro_area_ids())
  );

-- The ASM allocates their zone's Micro-Areas to their own MRs.
CREATE POLICY assignments_request_select ON public.micro_area_assignments FOR SELECT TO app_request
  USING (
    micro_area_id IN (SELECT app.my_micro_area_ids())
    OR mr_user_id IN (SELECT app.my_subtree_user_ids())
  );
CREATE POLICY assignments_asm_insert ON public.micro_area_assignments FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'ASM'
    AND assigned_by = (SELECT app.current_user_id())
    AND unassigned_at IS NULL
    AND micro_area_id IN (SELECT app.my_micro_area_ids())
    AND mr_user_id IN (SELECT app.my_subtree_user_ids())
    AND mr_user_id <> (SELECT app.current_user_id())
  );
CREATE POLICY assignments_asm_unassign ON public.micro_area_assignments FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'ASM'
    AND unassigned_at IS NULL
    AND micro_area_id IN (SELECT app.my_micro_area_ids())
  )
  WITH CHECK (unassigned_by = (SELECT app.current_user_id()));

CREATE POLICY split_requests_request_select ON public.territory_split_requests FOR SELECT TO app_request
  USING (
    requested_by = (SELECT app.current_user_id())
    OR source_micro_area_id IN (SELECT app.my_micro_area_ids())
  );
CREATE POLICY split_requests_insert ON public.territory_split_requests FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) IN ('ASM', 'RBM')
    AND requested_by = (SELECT app.current_user_id())
    AND status = 'PENDING'
    AND source_micro_area_id IN (SELECT app.my_micro_area_ids())
  );
CREATE POLICY split_requests_rbm_review ON public.territory_split_requests FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'RBM'
    AND status = 'PENDING'
    AND source_micro_area_id IN (SELECT app.my_micro_area_ids())
  )
  WITH CHECK (
    status IN ('APPROVED', 'REJECTED')
    AND reviewed_by = (SELECT app.current_user_id())
  );

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['states', 'cities', 'zones', 'micro_areas', 'sub_localities', 'micro_area_assignments'] LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I TO app_admin USING (true) WITH CHECK (true)', t || '_admin_all', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['micro_areas', 'micro_area_assignments'] LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO app_import_matcher USING (true)', t || '_matcher_select', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['states', 'cities', 'zones', 'micro_areas', 'micro_area_assignments'] LOOP
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO app_reporting USING ((SELECT app.current_app_role()) = ''CEO'')',
      t || '_reporting_select', t
    );
  END LOOP;
END
$$;

-- 10.3 Doctors & chemists ---------------------------------------------------
-- Visible: ACTIVE entities in the caller's territory, plus anything created by the caller or their
-- subtree (MR-created PENDING_APPROVAL entities stay invisible to other MRs).
-- MR creates PENDING_APPROVAL; ASM creates ACTIVE (self-approved). Edits & approvals: direct ASM only.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['doctors', 'chemists'] LOOP
    EXECUTE format($p$
      CREATE POLICY %1$I ON public.%2$I FOR SELECT TO app_request
      USING (
        (status = 'ACTIVE' AND micro_area_id IN (SELECT app.my_micro_area_ids()))
        OR created_by IN (SELECT app.my_subtree_user_ids())
      )$p$, t || '_request_select', t);

    EXECUTE format($p$
      CREATE POLICY %1$I ON public.%2$I FOR INSERT TO app_request
      WITH CHECK (
        created_by = (SELECT app.current_user_id())
        AND total_visit_count = 0
        AND micro_area_id IN (SELECT app.my_micro_area_ids())
        AND (
          (
            (SELECT app.current_app_role()) = 'MR'
            AND status = 'PENDING_APPROVAL'
            AND approved_by IS NULL
            AND approved_at IS NULL
          )
          OR (
            (SELECT app.current_app_role()) = 'ASM'
            AND status = 'ACTIVE'
            AND approved_by = (SELECT app.current_user_id())
          )
        )
      )$p$, t || '_request_insert', t);

    EXECUTE format($p$
      CREATE POLICY %1$I ON public.%2$I FOR UPDATE TO app_request
      USING (
        (SELECT app.current_app_role()) = 'ASM'
        AND micro_area_id IN (SELECT app.my_micro_area_ids())
      )
      WITH CHECK (
        (SELECT app.current_app_role()) = 'ASM'
        AND micro_area_id IN (SELECT app.my_micro_area_ids())
      )$p$, t || '_asm_update', t);

    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO app_import_matcher USING (true)', t || '_matcher_select', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO app_reporting USING ((SELECT app.current_app_role()) = ''CEO'')',
      t || '_reporting_select', t
    );
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO app_admin USING (true)', t || '_admin_select', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO app_admin USING (true)', t || '_admin_erasure', t);
  END LOOP;
END
$$;

CREATE POLICY approval_logs_request_select ON public.entity_approval_logs FOR SELECT TO app_request
  USING (
    EXISTS (SELECT 1 FROM public.doctors AS d WHERE d.id = entity_approval_logs.doctor_id)
    OR EXISTS (SELECT 1 FROM public.chemists AS c WHERE c.id = entity_approval_logs.chemist_id)
  );
CREATE POLICY approval_logs_request_insert ON public.entity_approval_logs FOR INSERT TO app_request
  WITH CHECK (
    actor_user_id = (SELECT app.current_user_id())
    AND (
      EXISTS (SELECT 1 FROM public.doctors AS d WHERE d.id = entity_approval_logs.doctor_id)
      OR EXISTS (SELECT 1 FROM public.chemists AS c WHERE c.id = entity_approval_logs.chemist_id)
    )
  );

-- 10.4 Routes & visits ------------------------------------------------------
CREATE POLICY route_plans_request_select ON public.route_plans FOR SELECT TO app_request
  USING (mr_user_id IN (SELECT app.my_subtree_user_ids()));
CREATE POLICY route_plans_asm_insert ON public.route_plans FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'ASM'
    AND planned_by = (SELECT app.current_user_id())
    AND mr_user_id IN (SELECT app.my_subtree_user_ids())
    AND mr_user_id <> (SELECT app.current_user_id())
    AND (joint_visit_asm_user_id IS NULL OR joint_visit_asm_user_id = (SELECT app.current_user_id()))
    AND route_started_at IS NULL
    AND navigation_started_at IS NULL
    AND route_ended_at IS NULL
  );
CREATE POLICY route_plans_asm_update ON public.route_plans FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'ASM'
    AND mr_user_id IN (SELECT app.my_subtree_user_ids())
    AND mr_user_id <> (SELECT app.current_user_id())
  )
  WITH CHECK (
    (SELECT app.current_app_role()) = 'ASM'
    AND mr_user_id IN (SELECT app.my_subtree_user_ids())
    AND mr_user_id <> (SELECT app.current_user_id())
    AND (joint_visit_asm_user_id IS NULL OR joint_visit_asm_user_id = (SELECT app.current_user_id()))
  );
-- MR lifecycle (Start Route / Start Navigation / End Route); columns limited by route_plans_mr_columns.
CREATE POLICY route_plans_mr_lifecycle ON public.route_plans FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'MR'
    AND mr_user_id = (SELECT app.current_user_id())
    AND status = 'PUBLISHED'
    AND day_type = 'WORKDAY'
  )
  WITH CHECK (mr_user_id = (SELECT app.current_user_id()));
CREATE POLICY route_plans_asm_delete ON public.route_plans FOR DELETE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'ASM'
    AND mr_user_id IN (SELECT app.my_subtree_user_ids())
    AND route_started_at IS NULL
  );

CREATE POLICY stops_request_select ON public.route_plan_stops FOR SELECT TO app_request
  USING (EXISTS (SELECT 1 FROM public.route_plans AS p WHERE p.id = route_plan_stops.route_plan_id));
-- ASM: pre-planned stops before the route starts, ASM_MID_DAY additions only while it is live.
CREATE POLICY stops_asm_insert ON public.route_plan_stops FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'ASM'
    AND added_by = (SELECT app.current_user_id())
    AND origin IN ('ASM_PLANNED', 'ASM_MID_DAY')
    AND status = 'PLANNED'
    AND EXISTS (
      SELECT 1 FROM public.route_plans AS p
      WHERE p.id = route_plan_stops.route_plan_id
        AND p.mr_user_id IN (SELECT app.my_subtree_user_ids())
        AND p.mr_user_id <> (SELECT app.current_user_id())
        AND p.route_ended_at IS NULL
        AND (route_plan_stops.origin = 'ASM_MID_DAY') = (p.route_started_at IS NOT NULL)
    )
  );
-- MR: add-only ad-hoc stops on today's started route, always as unapproved deviations.
CREATE POLICY stops_mr_ad_hoc_insert ON public.route_plan_stops FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND added_by = (SELECT app.current_user_id())
    AND origin = 'MR_AD_HOC'
    AND deviation_status = 'UNAPPROVED_DEVIATION'
    AND status = 'PLANNED'
    AND EXISTS (
      SELECT 1 FROM public.route_plans AS p
      WHERE p.id = route_plan_stops.route_plan_id
        AND p.mr_user_id = (SELECT app.current_user_id())
        AND p.route_started_at IS NOT NULL
        AND p.route_ended_at IS NULL
    )
  );
CREATE POLICY stops_mr_execution_update ON public.route_plan_stops FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'MR'
    AND EXISTS (
      SELECT 1 FROM public.route_plans AS p
      WHERE p.id = route_plan_stops.route_plan_id AND p.mr_user_id = (SELECT app.current_user_id())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.route_plans AS p
      WHERE p.id = route_plan_stops.route_plan_id AND p.mr_user_id = (SELECT app.current_user_id())
    )
  );
CREATE POLICY stops_asm_update ON public.route_plan_stops FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'ASM'
    AND EXISTS (
      SELECT 1 FROM public.route_plans AS p
      WHERE p.id = route_plan_stops.route_plan_id
        AND p.mr_user_id IN (SELECT app.my_subtree_user_ids())
        AND p.mr_user_id <> (SELECT app.current_user_id())
    )
  )
  WITH CHECK (
    (SELECT app.current_app_role()) = 'ASM'
    AND (deviation_status IS NULL OR deviation_status <> 'INVALIDATED')
    AND EXISTS (
      SELECT 1 FROM public.route_plans AS p
      WHERE p.id = route_plan_stops.route_plan_id
        AND p.mr_user_id IN (SELECT app.my_subtree_user_ids())
        AND p.mr_user_id <> (SELECT app.current_user_id())
    )
  );
-- After Start Route the ASM can no longer remove anything; MR ad-hoc stops are never ASM-deletable.
CREATE POLICY stops_asm_delete ON public.route_plan_stops FOR DELETE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'ASM'
    AND status = 'PLANNED'
    AND origin <> 'MR_AD_HOC'
    AND EXISTS (
      SELECT 1 FROM public.route_plans AS p
      WHERE p.id = route_plan_stops.route_plan_id
        AND p.mr_user_id IN (SELECT app.my_subtree_user_ids())
        AND p.route_started_at IS NULL
    )
  );

CREATE POLICY targets_request_select ON public.route_stop_targets FOR SELECT TO app_request
  USING (EXISTS (SELECT 1 FROM public.route_plan_stops AS s WHERE s.id = route_stop_targets.route_plan_stop_id));
CREATE POLICY targets_insert ON public.route_stop_targets FOR INSERT TO app_request
  WITH CHECK (
    status = 'PLANNED'
    AND EXISTS (
      SELECT 1
      FROM public.route_plan_stops AS s
      JOIN public.route_plans AS p ON p.id = s.route_plan_id
      WHERE s.id = route_stop_targets.route_plan_stop_id
        AND s.status = 'PLANNED'
        AND (
          (
            (SELECT app.current_app_role()) = 'ASM'
            AND s.origin <> 'MR_AD_HOC'
            AND p.mr_user_id IN (SELECT app.my_subtree_user_ids())
            AND p.mr_user_id <> (SELECT app.current_user_id())
          )
          OR (
            (SELECT app.current_app_role()) = 'MR'
            AND s.origin = 'MR_AD_HOC'
            AND s.added_by = (SELECT app.current_user_id())
          )
        )
    )
    AND (
      (SELECT app.current_app_role()) = 'MR'
      OR EXISTS (SELECT 1 FROM public.doctors AS d WHERE d.id = route_stop_targets.doctor_id AND d.status = 'ACTIVE')
      OR EXISTS (SELECT 1 FROM public.chemists AS c WHERE c.id = route_stop_targets.chemist_id AND c.status = 'ACTIVE')
    )
    AND (
      EXISTS (SELECT 1 FROM public.doctors AS d WHERE d.id = route_stop_targets.doctor_id AND d.status <> 'REJECTED')
      OR EXISTS (SELECT 1 FROM public.chemists AS c WHERE c.id = route_stop_targets.chemist_id AND c.status <> 'REJECTED')
    )
  );
CREATE POLICY targets_mr_execution_update ON public.route_stop_targets FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'MR'
    AND EXISTS (
      SELECT 1
      FROM public.route_plan_stops AS s
      JOIN public.route_plans AS p ON p.id = s.route_plan_id
      WHERE s.id = route_stop_targets.route_plan_stop_id AND p.mr_user_id = (SELECT app.current_user_id())
    )
  )
  WITH CHECK (true);
CREATE POLICY targets_asm_delete ON public.route_stop_targets FOR DELETE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'ASM'
    AND status = 'PLANNED'
    AND EXISTS (
      SELECT 1
      FROM public.route_plan_stops AS s
      JOIN public.route_plans AS p ON p.id = s.route_plan_id
      WHERE s.id = route_stop_targets.route_plan_stop_id
        AND s.origin <> 'MR_AD_HOC'
        AND p.mr_user_id IN (SELECT app.my_subtree_user_ids())
        AND p.route_started_at IS NULL
    )
  );

-- Visits: MR inserts its own closing record; every denormalised id must match the target chain.
CREATE POLICY visits_request_select ON public.visits FOR SELECT TO app_request
  USING (mr_user_id IN (SELECT app.my_subtree_user_ids()));
CREATE POLICY visits_mr_insert ON public.visits FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND mr_user_id = (SELECT app.current_user_id())
    AND EXISTS (
      SELECT 1
      FROM public.route_stop_targets AS t
      JOIN public.route_plan_stops AS s ON s.id = t.route_plan_stop_id
      JOIN public.route_plans AS p ON p.id = s.route_plan_id
      WHERE t.id = visits.route_stop_target_id
        AND s.id = visits.route_plan_stop_id
        AND p.id = visits.route_plan_id
        AND p.mr_user_id = (SELECT app.current_user_id())
        AND t.target_type = visits.target_type
        AND t.doctor_id IS NOT DISTINCT FROM visits.doctor_id
        AND t.chemist_id IS NOT DISTINCT FROM visits.chemist_id
    )
  );
-- Ad-hoc approval by the ASM before 10:00 PM IST on the route date; afterwards pg_cron invalidates.
CREATE POLICY visits_asm_deviation_review ON public.visits FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'ASM'
    AND deviation_status = 'UNAPPROVED_DEVIATION'
    AND mr_user_id IN (SELECT app.my_subtree_user_ids())
    AND EXISTS (
      SELECT 1 FROM public.route_plans AS p
      WHERE p.id = visits.route_plan_id
        AND now() < ((p.plan_date + time '22:00') AT TIME ZONE 'Asia/Kolkata')
    )
  )
  WITH CHECK (
    deviation_status IN ('APPROVED', 'REJECTED')
    AND approved_by = (SELECT app.current_user_id())
    AND counts_toward_kpi = (deviation_status = 'APPROVED')
  );

-- 10.5 Questionnaires & AI --------------------------------------------------
CREATE POLICY question_bank_request_select ON public.question_bank FOR SELECT TO app_request
  USING ((SELECT app.current_user_id()) IS NOT NULL);
CREATE POLICY question_bank_admin_all ON public.question_bank TO app_admin USING (true) WITH CHECK (true);

CREATE POLICY ai_pitches_request_select ON public.ai_pitches FOR SELECT TO app_request
  USING (mr_user_id IN (SELECT app.my_subtree_user_ids()));
CREATE POLICY ai_pitches_mr_insert ON public.ai_pitches FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND mr_user_id = (SELECT app.current_user_id())
    AND EXISTS (
      SELECT 1
      FROM public.route_plan_stops AS s
      JOIN public.route_plans AS p ON p.id = s.route_plan_id
      WHERE s.id = ai_pitches.route_plan_stop_id AND p.mr_user_id = (SELECT app.current_user_id())
    )
  );
CREATE POLICY ai_pitches_mr_unlock ON public.ai_pitches FOR UPDATE TO app_request
  USING (mr_user_id = (SELECT app.current_user_id()))
  WITH CHECK (mr_user_id = (SELECT app.current_user_id()));

CREATE POLICY questionnaires_request_select ON public.questionnaire_instances FOR SELECT TO app_request
  USING (mr_user_id IN (SELECT app.my_subtree_user_ids()));
CREATE POLICY questionnaires_mr_insert ON public.questionnaire_instances FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND mr_user_id = (SELECT app.current_user_id())
    AND status = 'PENDING'
    AND visit_id IS NULL
    AND EXISTS (
      SELECT 1
      FROM public.route_plan_stops AS s
      JOIN public.route_plans AS p ON p.id = s.route_plan_id
      WHERE s.id = questionnaire_instances.route_plan_stop_id
        AND p.mr_user_id = (SELECT app.current_user_id())
    )
  );
CREATE POLICY questionnaires_mr_submit ON public.questionnaire_instances FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'MR'
    AND mr_user_id = (SELECT app.current_user_id())
    AND status = 'PENDING'
  )
  WITH CHECK (
    mr_user_id = (SELECT app.current_user_id())
    AND status IN ('PENDING', 'SUBMITTED')
    AND (
      visit_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.visits AS v
        WHERE v.id = questionnaire_instances.visit_id AND v.mr_user_id = (SELECT app.current_user_id())
      )
    )
  );

CREATE POLICY responses_request_select ON public.questionnaire_response_items FOR SELECT TO app_request
  USING (
    EXISTS (
      SELECT 1 FROM public.questionnaire_instances AS i
      WHERE i.id = questionnaire_response_items.instance_id
    )
  );
CREATE POLICY responses_mr_insert ON public.questionnaire_response_items FOR INSERT TO app_request
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.questionnaire_instances AS i
      WHERE i.id = questionnaire_response_items.instance_id
        AND i.mr_user_id = (SELECT app.current_user_id())
        AND i.status = 'PENDING'
    )
  );

-- 10.6 Telemetry, alerts & joint visits -------------------------------------
CREATE POLICY pings_request_select ON public.location_pings FOR SELECT TO app_request
  USING (mr_user_id IN (SELECT app.my_subtree_user_ids()));
CREATE POLICY pings_mr_insert ON public.location_pings FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND mr_user_id = (SELECT app.current_user_id())
    AND (
      route_plan_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.route_plans AS p
        WHERE p.id = location_pings.route_plan_id AND p.mr_user_id = (SELECT app.current_user_id())
      )
    )
  );
CREATE POLICY pings_mr_latest_flip ON public.location_pings FOR UPDATE TO app_request
  USING (mr_user_id = (SELECT app.current_user_id()))
  WITH CHECK (mr_user_id = (SELECT app.current_user_id()));

-- Red / Yellow roll up the subtree (the MR sees their own). DLP incidents: Senior Manager & CEO only.
CREATE POLICY alerts_request_select ON public.field_alerts FOR SELECT TO app_request
  USING (
    subject_user_id IN (SELECT app.my_subtree_user_ids())
    AND (
      alert_type <> 'DLP_INCIDENT'
      OR (SELECT app.current_app_role()) IN ('SENIOR_MANAGER', 'CEO')
    )
  );
CREATE POLICY alerts_device_insert ON public.field_alerts FOR INSERT TO app_request
  WITH CHECK (
    subject_user_id = (SELECT app.current_user_id())
    AND (alert_type = 'DLP_INCIDENT' OR (SELECT app.current_app_role()) = 'MR')
  );

-- Joint visits: owning ASM + subtree RBM / Senior Manager. Never CEO, never MR, never AI.
CREATE POLICY joint_cards_request_select ON public.joint_visit_cards FOR SELECT TO app_request
  USING (
    ((SELECT app.current_app_role()) = 'ASM' AND asm_user_id = (SELECT app.current_user_id()))
    OR (
      (SELECT app.current_app_role()) IN ('RBM', 'SENIOR_MANAGER')
      AND mr_user_id IN (SELECT app.my_subtree_user_ids())
    )
  );
-- Created during the MR's sync (write-only for the MR: no SELECT, so never use RETURNING here).
CREATE POLICY joint_cards_mr_create ON public.joint_visit_cards FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND mr_user_id = (SELECT app.current_user_id())
    AND status IN ('PENDING', 'EXPIRED')
    AND EXISTS (
      SELECT 1
      FROM public.route_plan_stops AS s
      JOIN public.route_plans AS p ON p.id = s.route_plan_id
      WHERE s.id = joint_visit_cards.route_plan_stop_id
        AND p.id = joint_visit_cards.route_plan_id
        AND p.mr_user_id = (SELECT app.current_user_id())
        AND p.is_joint_visit_day
        AND p.joint_visit_asm_user_id = joint_visit_cards.asm_user_id
    )
  );
-- One answer per card; a stamped card (and its coaching note) can never be edited again.
CREATE POLICY joint_cards_asm_answer ON public.joint_visit_cards FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'ASM'
    AND asm_user_id = (SELECT app.current_user_id())
    AND status = 'PENDING'
  )
  WITH CHECK (
    asm_user_id = (SELECT app.current_user_id())
    AND status IN ('NO', 'EXPIRED', 'JOINT_VISIT')
  );

CREATE POLICY settings_request_select ON public.system_settings FOR SELECT TO app_request
  USING ((SELECT app.current_user_id()) IS NOT NULL);
CREATE POLICY settings_admin_all ON public.system_settings TO app_admin USING (true) WITH CHECK (true);

-- 10.7 Audit, push & Phase 2 ------------------------------------------------
CREATE POLICY pii_audit_request_insert ON public.pii_access_audit FOR INSERT TO app_request
  WITH CHECK (
    actor_user_id = (SELECT app.current_user_id())
    AND actor_role::text = (SELECT app.current_app_role())
  );
CREATE POLICY pii_audit_ceo_select ON public.pii_access_audit FOR SELECT TO app_request
  USING ((SELECT app.current_app_role()) = 'CEO');
CREATE POLICY pii_audit_admin_insert ON public.pii_access_audit FOR INSERT TO app_admin WITH CHECK (true);

CREATE POLICY exec_query_ceo_insert ON public.exec_query_log FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'CEO'
    AND user_id = (SELECT app.current_user_id())
  );
CREATE POLICY exec_query_ceo_select ON public.exec_query_log FOR SELECT TO app_request
  USING (
    (SELECT app.current_app_role()) = 'CEO'
    AND user_id = (SELECT app.current_user_id())
  );

CREATE POLICY notifications_recipient_select ON public.notification_log FOR SELECT TO app_request
  USING (recipient_user_id = (SELECT app.current_user_id()));
CREATE POLICY notifications_related_insert ON public.notification_log FOR INSERT TO app_request
  WITH CHECK (recipient_user_id IN (SELECT app.my_related_user_ids()));
CREATE POLICY notifications_admin_dispatch ON public.notification_log TO app_admin USING (true) WITH CHECK (true);

CREATE POLICY consent_request_select ON public.consent_records FOR SELECT TO app_request
  USING (captured_by IN (SELECT app.my_subtree_user_ids()));
CREATE POLICY consent_field_insert ON public.consent_records FOR INSERT TO app_request
  WITH CHECK (
    captured_by = (SELECT app.current_user_id())
    AND (SELECT app.current_app_role()) IN ('MR', 'ASM')
    AND (
      EXISTS (SELECT 1 FROM public.doctors AS d WHERE d.id = consent_records.doctor_id)
      OR EXISTS (SELECT 1 FROM public.chemists AS c WHERE c.id = consent_records.chemist_id)
    )
  );

CREATE POLICY uploads_request_select ON public.stockist_uploads FOR SELECT TO app_request
  USING (
    uploaded_by = (SELECT app.current_user_id())
    OR (
      (SELECT app.current_app_role()) IN ('SENIOR_MANAGER', 'CEO')
      AND uploaded_by IN (SELECT app.my_subtree_user_ids())
    )
  );
CREATE POLICY uploads_request_insert ON public.stockist_uploads FOR INSERT TO app_request
  WITH CHECK (
    uploaded_by = (SELECT app.current_user_id())
    AND status = 'UPLOADED'
    AND (SELECT app.current_app_role()) IN ('ASM', 'RBM', 'SENIOR_MANAGER', 'CEO')
  );
CREATE POLICY uploads_matcher_select ON public.stockist_uploads FOR SELECT TO app_import_matcher USING (true);
CREATE POLICY uploads_matcher_update ON public.stockist_uploads FOR UPDATE TO app_import_matcher
  USING (status <> 'PURGED')
  WITH CHECK (status IN ('EXTRACTING', 'EXTRACTED', 'MATCHED', 'FAILED'));
CREATE POLICY uploads_admin_select ON public.stockist_uploads FOR SELECT TO app_admin USING (true);
CREATE POLICY uploads_admin_purge ON public.stockist_uploads FOR UPDATE TO app_admin
  USING (status <> 'PURGED')
  WITH CHECK (status = 'PURGED');
CREATE POLICY uploads_reporting_select ON public.stockist_uploads FOR SELECT TO app_reporting
  USING ((SELECT app.current_app_role()) = 'CEO');

CREATE POLICY sales_request_select ON public.stockist_sales_lines FOR SELECT TO app_request
  USING (EXISTS (SELECT 1 FROM public.stockist_uploads AS u WHERE u.id = stockist_sales_lines.upload_id));
CREATE POLICY sales_manager_approval ON public.stockist_sales_lines FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) IN ('SENIOR_MANAGER', 'CEO')
    AND approval_status = 'PENDING'
    AND EXISTS (SELECT 1 FROM public.stockist_uploads AS u WHERE u.id = stockist_sales_lines.upload_id)
  )
  WITH CHECK (
    approval_status IN ('APPROVED', 'REJECTED')
    AND approved_by = (SELECT app.current_user_id())
  );
CREATE POLICY sales_matcher_select ON public.stockist_sales_lines FOR SELECT TO app_import_matcher USING (true);
CREATE POLICY sales_matcher_insert ON public.stockist_sales_lines FOR INSERT TO app_import_matcher
  WITH CHECK (approval_status = 'PENDING' AND approved_by IS NULL AND approved_at IS NULL);
CREATE POLICY sales_matcher_update_unapproved ON public.stockist_sales_lines FOR UPDATE TO app_import_matcher
  USING (approval_status = 'PENDING')
  WITH CHECK (approval_status = 'PENDING');
CREATE POLICY sales_reporting_select ON public.stockist_sales_lines FOR SELECT TO app_reporting
  USING ((SELECT app.current_app_role()) = 'CEO');

-- Reporting-only reads that back the views.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['visits', 'route_plans', 'route_plan_stops', 'route_stop_targets'] LOOP
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO app_reporting USING ((SELECT app.current_app_role()) = ''CEO'')',
      t || '_reporting_select', t
    );
  END LOOP;
END
$$;

CREATE POLICY allowlist_ceo_select ON app.reporting_views_allowlist FOR SELECT TO app_request, app_reporting
  USING ((SELECT app.current_app_role()) = 'CEO');
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 11. Reference data (system_settings thresholds, states/cities, question_bank) is loaded by
--     the idempotent `pnpm --filter api db:seed` (src/db/seed.ts), not by migrations.
-- -----------------------------------------------------------------------------

-- -----------------------------------------------------------------------------
-- 12. pg_cron jobs (pg_cron schedules in UTC)
-- -----------------------------------------------------------------------------

-- 10:00 PM IST: unapproved ad-hoc visits (and their questionnaires / stops) become INVALIDATED,
-- dropping out of KPIs, total_visit_count, and Phase 2 AI history.
CREATE FUNCTION app_private.invalidate_unapproved_adhoc_visits()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_today_ist date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_invalidated integer;
BEGIN
  WITH stale_stops AS (
    SELECT s.id
    FROM public.route_plan_stops AS s
    JOIN public.route_plans AS p ON p.id = s.route_plan_id
    WHERE s.deviation_status = 'UNAPPROVED_DEVIATION'
      AND p.plan_date <= v_today_ist
  ),
  invalidated_visits AS (
    UPDATE public.visits AS v
    SET deviation_status = 'INVALIDATED',
        counts_toward_kpi = false,
        invalidated_at = now()
    FROM public.route_plans AS p
    WHERE p.id = v.route_plan_id
      AND v.deviation_status = 'UNAPPROVED_DEVIATION'
      AND p.plan_date <= v_today_ist
    RETURNING v.id
  ),
  invalidated_forms AS (
    UPDATE public.questionnaire_instances AS q
    SET status = 'INVALIDATED'
    WHERE q.status <> 'INVALIDATED'
      AND (
        q.visit_id IN (SELECT id FROM invalidated_visits)
        OR (q.visit_id IS NULL AND q.route_plan_stop_id IN (SELECT id FROM stale_stops))
      )
    RETURNING q.id
  ),
  invalidated_stops AS (
    UPDATE public.route_plan_stops AS s
    SET deviation_status = 'INVALIDATED',
        updated_at = now()
    WHERE s.id IN (SELECT id FROM stale_stops)
    RETURNING s.id
  )
  SELECT count(*) INTO v_invalidated FROM invalidated_visits;

  RETURN v_invalidated;
END
$$;

SELECT cron.schedule(
  'dravya-invalidate-unapproved-adhoc',
  '30 16 * * *',
  $cron$SELECT app_private.invalidate_unapproved_adhoc_visits()$cron$
);

-- Keep three future monthly pii_access_audit partitions pre-created (TRD §8).
SELECT cron.schedule(
  'dravya-pii-access-audit-partitions',
  '0 3 25 * *',
  $cron$SELECT app_private.ensure_pii_access_audit_partitions(3)$cron$
);
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 13. Lock down function execution & close the Supabase API surfaces
-- -----------------------------------------------------------------------------
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app, app_private FROM PUBLIC;

-- Policy helpers are evaluated as the querying role, so those roles need EXECUTE.
GRANT EXECUTE ON FUNCTION
  app.current_user_id(),
  app.current_app_role(),
  app.my_subtree_user_ids(),
  app.my_related_user_ids(),
  app.my_territory(),
  app.my_micro_area_ids()
TO app_request, app_reporting;
-- app.begin_* and app_private.* stay owner-only: once a transaction has dropped to an app role it
-- cannot re-bind itself as someone else.

-- PostgREST / Realtime roles get nothing in our schemas (no-ops outside Supabase).
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public, app, app_private, reporting FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public, app, app_private FROM %I', r);
      EXECUTE format('REVOKE ALL ON SCHEMA public, app, app_private, reporting FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
    END IF;
  END LOOP;
END
$$;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 14. Force RLS everywhere, then fail the migration if any invariant does not hold
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  rel record;
BEGIN
  FOR rel IN
    SELECT n.nspname, c.relname
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'app', 'app_private')
      AND c.relkind IN ('r', 'p')
  LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', rel.nspname, rel.relname);
    EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY', rel.nspname, rel.relname);
  END LOOP;
END
$$;

DO $$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(rolname, ', ') INTO v_bad
  FROM pg_roles
  WHERE rolname IN ('app_request', 'app_import_matcher', 'app_reporting', 'app_admin')
    AND (rolsuper OR rolbypassrls OR rolcanlogin OR rolcreaterole OR rolcreatedb);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'Role safety violated (superuser/bypassrls/login/create*): %', v_bad;
  END IF;

  SELECT string_agg(n.nspname || '.' || c.relname, ', ') INTO v_bad
  FROM pg_class AS c
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  JOIN pg_roles AS r ON r.oid = c.relowner
  WHERE r.rolname IN ('app_request', 'app_import_matcher', 'app_reporting', 'app_admin');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'App roles must own nothing: %', v_bad;
  END IF;

  SELECT string_agg(n.nspname || '.' || c.relname, ', ') INTO v_bad
  FROM pg_class AS c
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname IN ('public', 'app', 'app_private')
    AND c.relkind IN ('r', 'p')
    AND NOT (c.relrowsecurity AND c.relforcerowsecurity);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'Tables without ENABLE + FORCE ROW LEVEL SECURITY: %', v_bad;
  END IF;

  SELECT string_agg(c.relname, ', ') INTO v_bad
  FROM pg_class AS c
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'reporting'
    AND c.relkind = 'v'
    AND NOT coalesce(c.reloptions @> ARRAY['security_invoker=true'], false);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'Reporting views must be security_invoker: %', v_bad;
  END IF;

  SELECT string_agg(p.proname, ', ') INTO v_bad
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('app', 'app_private')
    AND p.prosecdef
    AND NOT EXISTS (
      SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS cfg WHERE cfg LIKE 'search_path=%'
    );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'SECURITY DEFINER functions without a pinned search_path: %', v_bad;
  END IF;
END
$$;
