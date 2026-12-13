-- =============================================================================
-- Dravya 0017: mandatory End Route note + revisitable MR diverts (Step 4.4, Pass 3.5A).
--
--   1. route_plans.eod_note: the MR's end-of-day note for the ASM. NULLABLE on purpose: the 10:00 PM IST
--      auto_close_eod_routes job (0004) keeps ending forgotten routes with eod_note = NULL. A stored note is
--      trimmed 5..2000 characters and only exists on an ended route. The MR may write it once (one-way, like
--      route_ended_at); the ASM never writes it.
--   2. Revisitable diverts. visits was INSERT-only for the MR: an MR_DIVERTED closing record could never become
--      the real visit when the MR went back later the same day. The MR may now UPDATE exactly one kind of row
--      - their own MR_DIVERTED visit - into ON_SITE / SUBMITTED_VIA_WATERMARK / DID_NOT_MEET /
--      LEFT_WITHOUT_SUBMIT. Every other visit stays immutable for the MR, and the identity / chain / approval
--      columns of a revisited row never move. recorded_at / sync_lag_seconds are re-stamped by the server.
--      A met revisit adds +1 to total_visit_count exactly like a met INSERT (planned, or an ad-hoc stop the
--      ASM has already approved); otherwise the 0001 approval trigger counts it later.
--
-- Ad-hoc stops need no schema change: route_plan_stops.origin = 'MR_AD_HOC' already flags them, and
-- route_plan_stops.client_uuid (UNIQUE) already makes their creation idempotent.
--
-- Guards are SECURITY INVOKER (visits_count_revisit alone is SECURITY DEFINER, pinned search_path), bind only the
-- app_request role, and raise SQLSTATE 42501 with a machine-readable message.
-- =============================================================================

ALTER TABLE "route_plans" ADD COLUMN IF NOT EXISTS "eod_note" text;--> statement-breakpoint
ALTER TABLE "route_plans" ADD CONSTRAINT "route_plans_eod_note_length" CHECK (eod_note IS NULL OR length(btrim(eod_note)) BETWEEN 5 AND 2000);--> statement-breakpoint
ALTER TABLE "route_plans" ADD CONSTRAINT "route_plans_eod_note_needs_end" CHECK (eod_note IS NULL OR route_ended_at IS NOT NULL);--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 1. route_plans: eod_note joins the MR column allowlist and the one-way lifecycle rule.
--    Body is the 0011 function plus the two eod_note rules.
-- -----------------------------------------------------------------------------
DROP TRIGGER route_plans_mr_columns ON public.route_plans;--> statement-breakpoint
CREATE TRIGGER route_plans_mr_columns
BEFORE UPDATE ON public.route_plans
FOR EACH ROW EXECUTE FUNCTION app_private.enforce_mr_column_allowlist(
  'route_started_at', 'navigation_started_at', 'route_ended_at', 'eod_note', 'updated_at'
);--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_private.route_plans_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_role text;
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF current_user <> 'app_request' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  v_role := app.current_app_role();

  IF v_role = 'ASM' THEN
    -- OLD exists for UPDATE / DELETE, NEW for INSERT / UPDATE; never touch the one that does not.
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
      IF OLD.plan_date <= v_today THEN
        RAISE EXCEPTION 'ROUTE_LOCKED' USING ERRCODE = '42501',
          HINT = 'A route can be planned or changed only before 00:00 IST on its route date.';
      END IF;
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      IF NEW.plan_date <= v_today THEN
        RAISE EXCEPTION 'ROUTE_LOCKED' USING ERRCODE = '42501',
          HINT = 'A route can be planned or changed only before 00:00 IST on its route date.';
      END IF;
      -- The day note is the MR's own words: the ASM can never write or change it.
      IF TG_OP = 'INSERT' THEN
        IF NEW.eod_note IS NOT NULL THEN
          RAISE EXCEPTION 'ROUTE_LIFECYCLE_LOCKED' USING ERRCODE = '42501',
            HINT = 'Only the MR writes the End Route note.';
        END IF;
      ELSIF NEW.eod_note IS DISTINCT FROM OLD.eod_note THEN
        RAISE EXCEPTION 'ROUTE_LIFECYCLE_LOCKED' USING ERRCODE = '42501',
          HINT = 'Only the MR writes the End Route note.';
      END IF;
    END IF;
  ELSIF v_role = 'MR' AND TG_OP = 'UPDATE' THEN
    IF (NEW.route_started_at IS DISTINCT FROM OLD.route_started_at
        OR NEW.navigation_started_at IS DISTINCT FROM OLD.navigation_started_at)
       AND NEW.plan_date <> v_today THEN
      RAISE EXCEPTION 'NAVIGATION_NOT_TODAY' USING ERRCODE = '42501',
        HINT = 'A route can be started only on its route date (IST).';
    END IF;
    -- Once stamped, a lifecycle timestamp (and the End Route note) can never be changed or cleared.
    IF (OLD.route_started_at IS NOT NULL AND NEW.route_started_at IS DISTINCT FROM OLD.route_started_at)
       OR (OLD.navigation_started_at IS NOT NULL AND NEW.navigation_started_at IS DISTINCT FROM OLD.navigation_started_at)
       OR (OLD.route_ended_at IS NOT NULL AND NEW.route_ended_at IS DISTINCT FROM OLD.route_ended_at)
       OR (OLD.eod_note IS NOT NULL AND NEW.eod_note IS DISTINCT FROM OLD.eod_note) THEN
      RAISE EXCEPTION 'ROUTE_LIFECYCLE_LOCKED' USING ERRCODE = '42501',
        HINT = 'Start Route, Start Navigation, End Route and the End Route note are one-way.';
    END IF;
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 2. visits: an MR revisits their own MR_DIVERTED closing record.
-- -----------------------------------------------------------------------------
GRANT UPDATE (
  client_uuid, status, met, did_not_meet_reason, arrived_at, dwell_completed_at, occurred_at, recorded_at,
  sync_lag_seconds, time_on_site_seconds, sniper_latitude, sniper_longitude, sniper_accuracy_meters,
  sniper_distance_meters, watermark_latitude, watermark_longitude, watermark_accuracy_meters,
  watermark_captured_at, pob_lines
) ON public.visits TO app_request;--> statement-breakpoint

CREATE POLICY visits_mr_revisit ON public.visits FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'MR'
    AND mr_user_id = (SELECT app.current_user_id())
    AND status = 'MR_DIVERTED'
  )
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND mr_user_id = (SELECT app.current_user_id())
    AND status IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK', 'DID_NOT_MEET', 'LEFT_WITHOUT_SUBMIT')
  );--> statement-breakpoint

-- app_request is shared by every role, so the column grant above is narrowed per role here: the MR may only turn
-- an MR_DIVERTED row into a real outcome (outcome columns only), everyone else keeps the 0001 deviation columns.
CREATE FUNCTION app_private.visits_revisit_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_outcome_columns text[] := ARRAY[
    'client_uuid', 'status', 'met', 'did_not_meet_reason', 'arrived_at', 'dwell_completed_at', 'occurred_at',
    'recorded_at', 'sync_lag_seconds', 'time_on_site_seconds', 'sniper_latitude', 'sniper_longitude',
    'sniper_accuracy_meters', 'sniper_distance_meters', 'watermark_latitude', 'watermark_longitude',
    'watermark_accuracy_meters', 'watermark_captured_at', 'pob_lines'
  ];
  v_deviation_columns text[] := ARRAY['deviation_status', 'counts_toward_kpi', 'approved_by', 'approved_at'];
BEGIN
  IF current_user <> 'app_request' THEN
    RETURN NEW;
  END IF;

  IF app.current_app_role() = 'MR' THEN
    IF OLD.status <> 'MR_DIVERTED'
       OR NEW.status NOT IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK', 'DID_NOT_MEET', 'LEFT_WITHOUT_SUBMIT')
       OR (to_jsonb(NEW) - v_outcome_columns) IS DISTINCT FROM (to_jsonb(OLD) - v_outcome_columns) THEN
      RAISE EXCEPTION 'VISIT_NOT_REVISITABLE' USING ERRCODE = '42501',
        HINT = 'Only an MR_DIVERTED visit can be revisited, and only its outcome columns may change.';
    END IF;
    IF NEW.occurred_at > now() + interval '5 minutes' THEN
      RAISE EXCEPTION 'OCCURRED_AT_IN_FUTURE' USING ERRCODE = '42501',
        HINT = 'The device timestamp is more than 5 minutes ahead of the server clock.';
    END IF;
    NEW.recorded_at := now();
    NEW.sync_lag_seconds := greatest(0, floor(extract(epoch FROM (now() - NEW.occurred_at))))::integer;
  ELSIF (to_jsonb(NEW) - v_deviation_columns) IS DISTINCT FROM (to_jsonb(OLD) - v_deviation_columns) THEN
    RAISE EXCEPTION 'VISIT_NOT_REVISITABLE' USING ERRCODE = '42501',
      HINT = 'Managers may only decide the deviation state of a visit.';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint

CREATE TRIGGER visits_revisit_guard
BEFORE UPDATE ON public.visits
FOR EACH ROW EXECUTE FUNCTION app_private.visits_revisit_guard();--> statement-breakpoint

REVOKE ALL ON FUNCTION app_private.visits_revisit_guard() FROM PUBLIC;--> statement-breakpoint

-- A met revisit counts like a met INSERT: planned stops at once, an ad-hoc stop only once the ASM has approved it
-- (an ad-hoc revisit still UNAPPROVED_DEVIATION is counted later by visits_increment_visit_count on approval).
CREATE FUNCTION app_private.visits_count_revisit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.status = 'MR_DIVERTED'
     AND NEW.met IS TRUE
     AND NEW.status IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK')
     AND (NEW.deviation_status IS NULL OR NEW.deviation_status = 'APPROVED') THEN
    IF NEW.target_type = 'DOCTOR' THEN
      UPDATE public.doctors SET total_visit_count = total_visit_count + 1 WHERE id = NEW.doctor_id;
    ELSE
      UPDATE public.chemists SET total_visit_count = total_visit_count + 1 WHERE id = NEW.chemist_id;
    END IF;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint

CREATE TRIGGER visits_count_revisit
AFTER UPDATE OF status ON public.visits
FOR EACH ROW EXECUTE FUNCTION app_private.visits_count_revisit();--> statement-breakpoint

REVOKE ALL ON FUNCTION app_private.visits_count_revisit() FROM PUBLIC;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 3. Fail the migration if any invariant above does not hold.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_missing text;
  v_bad text;
BEGIN
  SELECT string_agg(n, ', ') INTO v_missing
  FROM unnest(ARRAY['route_plans_mr_columns', 'route_plans_guard', 'visits_revisit_guard', 'visits_count_revisit']) AS n
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger AS t WHERE t.tgname = n AND NOT t.tgisinternal AND t.tgenabled = 'O'
  );
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION '0017: triggers missing or disabled: %', v_missing;
  END IF;

  IF has_column_privilege('app_request', 'public.visits', 'mr_user_id', 'UPDATE')
     OR has_column_privilege('app_request', 'public.visits', 'route_stop_target_id', 'UPDATE')
     OR has_column_privilege('app_request', 'public.visits', 'divert_reason', 'UPDATE')
     OR has_table_privilege('app_request', 'public.visits', 'DELETE') THEN
    RAISE EXCEPTION '0017: app_request may only update the outcome / deviation columns of visits';
  END IF;

  SELECT string_agg(p.proname, ', ') INTO v_bad
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'app_private'
    AND p.proname IN ('visits_revisit_guard', 'visits_count_revisit')
    AND (
      NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS cfg WHERE cfg LIKE 'search_path=%')
      OR has_function_privilege('public', p.oid, 'EXECUTE')
      OR p.prosecdef <> (p.proname = 'visits_count_revisit')
    );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '0017: function hardening violated: %', v_bad;
  END IF;
END
$$;
