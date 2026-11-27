-- =============================================================================
-- Dravya 0004: nightly India Standard Time (IST = UTC+05:30) pg_cron schedule.
--
--   09:30 PM IST (16:00 UTC)  dravya-invalidate-unapproved-adhoc
--       Ad-hoc approval cutoff. Any visit still UNAPPROVED_DEVIATION becomes INVALIDATED
--       (counts_toward_kpi = false), together with its questionnaire_instances row.
--       Moved from 10:00 PM IST (30 16 * * *); the ASM review policy moves with it.
--
--   10:00 PM IST (16:30 UTC)  dravya-eod-auto-close-routes
--       Automatic End Route for MRs who forgot to tap it. Open route_plans for the current IST
--       date are closed and every untouched PLANNED / ARRIVED stop becomes EOD_AUTO_DIVERT
--       (no Red Alert, per the master guide). Runs after the 9:30 PM cutoff on purpose.
--
-- pg_cron evaluates schedules in UTC, so the cron expressions below are the UTC equivalents.
-- Both helpers are SECURITY DEFINER in app_private with a pinned search_path and are executable
-- only by their owner (pg_cron runs as postgres); no app_* role can call them.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Job 1 helper: 9:30 PM IST ad-hoc invalidation (body unchanged; search_path hardened).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.invalidate_unapproved_adhoc_visits()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_today_ist date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_invalidated integer;
BEGIN
  -- "<=" (not "=") so a missed run can never leave an old ad-hoc visit approvable or counted.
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
--> statement-breakpoint

-- The ASM review window now closes at 9:30 PM IST, the same instant the cron job fires.
ALTER POLICY visits_asm_deviation_review ON public.visits
  USING (
    (SELECT app.current_app_role()) = 'ASM'
    AND deviation_status = 'UNAPPROVED_DEVIATION'
    AND mr_user_id IN (SELECT app.my_subtree_user_ids())
    AND EXISTS (
      SELECT 1 FROM public.route_plans AS p
      WHERE p.id = visits.route_plan_id
        AND now() < ((p.plan_date + time '21:30') AT TIME ZONE 'Asia/Kolkata')
    )
  );
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Job 2 helper: 10:00 PM IST automatic End Route.
-- ---------------------------------------------------------------------------
-- 0001 gave postgres (table owner, FORCE RLS) a maintenance policy on every table the definer
-- helpers touch except route_stop_targets, which this helper updates.
DROP POLICY IF EXISTS owner_maintenance ON public.route_stop_targets;
CREATE POLICY owner_maintenance ON public.route_stop_targets TO postgres USING (true) WITH CHECK (true);
--> statement-breakpoint

CREATE FUNCTION app_private.auto_close_eod_routes()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_today_ist date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_closed integer;
BEGIN
  -- Only plans the MR actually started and never ended. Plans that were never started (leave days,
  -- no-shows) and plans the MR already ended (stops may still be flushing from the offline outbox)
  -- are deliberately left alone.
  WITH closed_plans AS (
    UPDATE public.route_plans AS p
    SET route_ended_at = coalesce(p.route_ended_at, now()),
        updated_at = now()
    WHERE p.plan_date = v_today_ist
      AND p.status = 'PUBLISHED'
      AND p.day_type = 'WORKDAY'
      AND p.route_started_at IS NOT NULL
      AND p.route_ended_at IS NULL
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

REVOKE ALL ON FUNCTION app_private.auto_close_eod_routes() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.auto_close_eod_routes()
  FROM app_request, app_reporting, app_import_matcher, app_admin;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. Schedules (UTC). cron.schedule() upserts by jobname, so re-running is safe.
-- ---------------------------------------------------------------------------
SELECT cron.schedule(
  'dravya-invalidate-unapproved-adhoc',
  '0 16 * * *',
  $cron$SELECT app_private.invalidate_unapproved_adhoc_visits()$cron$
);

SELECT cron.schedule(
  'dravya-eod-auto-close-routes',
  '30 16 * * *',
  $cron$SELECT app_private.auto_close_eod_routes()$cron$
);
--> statement-breakpoint

DO $$
DECLARE
  v_bad integer;
BEGIN
  SELECT count(*) INTO v_bad
  FROM (VALUES
    ('dravya-invalidate-unapproved-adhoc', '0 16 * * *'),
    ('dravya-eod-auto-close-routes', '30 16 * * *')
  ) AS expected(jobname, schedule)
  WHERE NOT EXISTS (
    SELECT 1 FROM cron.job AS j
    WHERE j.jobname = expected.jobname AND j.schedule = expected.schedule AND j.active
  );
  IF v_bad > 0 THEN
    RAISE EXCEPTION '0004: % pg_cron job(s) are missing, inactive, or on the wrong schedule', v_bad;
  END IF;
END
$$;
