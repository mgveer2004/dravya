-- =============================================================================
-- Dravya 0022: move the route auto-close from 10:00 PM IST to 11:30 PM IST.
--
-- 0004 scheduled dravya-eod-auto-close-routes at 16:30 UTC and defined
-- app_private.auto_close_eod_routes() with no clock argument. Databases that
-- already applied 0004 never re-run it, so this migration replaces that helper
-- and reschedules the job.
--
--   11:30 PM IST (18:00 UTC)  dravya-eod-auto-close-routes
--       Closes a started route whose plan_date is before today in Asia/Kolkata,
--       and today's route only when now is at or after 23:30 IST. The argument
--       defaults to now(), so the cron command stays a zero-arg call and the API
--       startup sweep can pass an explicit timestamp.
--
-- The 9:30 PM IST ad-hoc invalidation (0001, moved by 0004 to 0 16 * * *) is a
-- different job and is not changed here.
-- =============================================================================

-- 0004's function has no arguments. CREATE OR REPLACE cannot add a parameter,
-- so the old overload is dropped first. Re-running this file finds no zero-arg
-- function and replaces the timestamptz one in place.
DROP FUNCTION IF EXISTS app_private.auto_close_eod_routes();
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_private.auto_close_eod_routes(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_now timestamptz := coalesce(p_now, now());
  v_today_ist date := (v_now AT TIME ZONE 'Asia/Kolkata')::date;
  v_cutoff timestamptz := (v_today_ist + time '23:30') AT TIME ZONE 'Asia/Kolkata';
  v_closed integer;
BEGIN
  -- Only plans the MR actually started and never ended. Plans that were never started
  -- and plans the MR already ended stay as they are. route_ended_at IS NULL makes a
  -- second call a no-op. p_now lets the API startup sweep choose the cutoff; the cron
  -- calls the function with no argument, so p_now is the database clock.
  WITH closed_plans AS (
    UPDATE public.route_plans AS p
    SET route_ended_at = coalesce(p.route_ended_at, now()),
        updated_at = now()
    WHERE p.status = 'PUBLISHED'
      AND p.day_type = 'WORKDAY'
      AND p.route_started_at IS NOT NULL
      AND p.route_ended_at IS NULL
      AND (
        p.plan_date < v_today_ist
        OR (p.plan_date = v_today_ist AND v_now >= v_cutoff)
      )
    RETURNING p.id
  ),
  diverted_stops AS (
    UPDATE public.route_plan_stops AS s
    SET status = 'EOD_AUTO_DIVERT',
        updated_at = now()
    FROM closed_plans AS c
    WHERE s.route_plan_id = c.id
      AND s.status IN ('PLANNED', 'ARRIVED')
    RETURNING s.id
  ),
  diverted_targets AS (
    UPDATE public.route_stop_targets AS t
    SET status = 'EOD_AUTO_DIVERT',
        finished_at = coalesce(t.finished_at, now()),
        updated_at = now()
    FROM diverted_stops AS d
    WHERE t.route_plan_stop_id = d.id
      AND t.status IN ('PLANNED', 'ON_SITE')
    RETURNING t.id
  )
  SELECT count(*) INTO v_closed FROM closed_plans;

  RETURN v_closed;
END
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_private.auto_close_eod_routes(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.auto_close_eod_routes(timestamptz)
  FROM app_request, app_reporting, app_import_matcher, app_admin;
-- The API startup sweep runs as app_admin after SET ROLE. USAGE on the schema is
-- required to name the helper; EXECUTE stays limited to this one function.
GRANT USAGE ON SCHEMA app_private TO app_admin;
GRANT EXECUTE ON FUNCTION app_private.auto_close_eod_routes(timestamptz) TO app_admin;
--> statement-breakpoint

-- Reschedule only when pg_cron (or the test stub) is installed. cron.schedule
-- upserts by jobname, so a database already on 30 16 * * * moves to 0 18 * * *.
DO $$
BEGIN
  IF to_regnamespace('cron') IS NULL
     OR to_regprocedure('cron.schedule(text, text, text)') IS NULL THEN
    RETURN;
  END IF;

  PERFORM cron.schedule(
    'dravya-eod-auto-close-routes',
    '0 18 * * *',
    $cron$SELECT app_private.auto_close_eod_routes()$cron$
  );

  IF NOT EXISTS (
    SELECT 1
    FROM cron.job AS j
    WHERE j.jobname = 'dravya-eod-auto-close-routes'
      AND j.schedule = '0 18 * * *'
      AND j.active
      AND j.command LIKE '%auto_close_eod_routes%'
  ) THEN
    RAISE EXCEPTION '0022: dravya-eod-auto-close-routes is not scheduled at 18:00 UTC';
  END IF;
END
$$;
--> statement-breakpoint

DO $$
DECLARE
  v_count integer;
  v_args text;
BEGIN
  SELECT count(*) INTO v_count
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'app_private'
    AND p.proname = 'auto_close_eod_routes';
  IF v_count <> 1 THEN
    RAISE EXCEPTION '0022: expected exactly one auto_close_eod_routes, found %', v_count;
  END IF;

  SELECT pg_get_function_identity_arguments(p.oid) INTO v_args
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'app_private'
    AND p.proname = 'auto_close_eod_routes';
  IF v_args IS DISTINCT FROM 'p_now timestamp with time zone' THEN
    RAISE EXCEPTION '0022: auto_close_eod_routes signature is "%"', v_args;
  END IF;

  IF NOT has_function_privilege('app_admin', 'app_private.auto_close_eod_routes(timestamptz)', 'EXECUTE')
     OR has_function_privilege('public', 'app_private.auto_close_eod_routes(timestamptz)', 'EXECUTE')
     OR NOT has_schema_privilege('app_admin', 'app_private', 'USAGE') THEN
    RAISE EXCEPTION '0022: auto_close_eod_routes privileges are wrong';
  END IF;
END
$$;
