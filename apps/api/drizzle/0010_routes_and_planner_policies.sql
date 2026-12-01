-- =============================================================================
-- Dravya 0010: ASM weekly route planning rules enforced in the database.
--
-- What 0001 already gave us and this migration keeps: FORCE RLS on route_plans / route_plan_stops /
-- route_stop_targets / question_bank / questionnaire_instances / user_calendar_events; direct-ASM-only
-- writes through my_subtree_user_ids(); read-only subtree visibility for RBM / SM / CEO; the MR
-- lifecycle policy (Start Route / Start Navigation / End Route); and the self-only calendar policy
-- (calendar_self_only: user_id = app.current_user_id() on SELECT / INSERT / UPDATE / DELETE).
--
-- What was missing and is added here:
--   1. Day types HOLIDAY and TRAINING next to WORKDAY / LEAVE. Sunday is off by default (no plan) but an
--      ASM may explicitly plan a Sunday WORKDAY, so there is no day-of-week check.
--   2. Midnight-IST cutoff: an ASM may create / edit / reorder / delete a route plan and its
--      ASM_PLANNED stops and targets only while current_ist_date < plan_date. At 00:00:00 IST on the
--      route date everything the ASM planned is locked (ASM_MID_DAY additions are a separate flow).
--   3. Stop targets must be ACTIVE doctors / chemists inside an Area currently assigned to the MR.
--      No coordinate uniqueness exists anywhere, so several MAIN_GATE doctors may share one pin.
--   4. Stops can only be added to WORKDAY plans.
--   5. An MR may start a route / navigation only on plan_date = current IST date.
--   6. A visit questionnaire is frozen (questionnaire_instances.questions_snapshot) only after Start
--      Navigation, and a STATIC_BANK one must be for visit LEAST(total_visit_count + 1, 9).
--   7. route_plan_stops (route_plan_id, sequence) becomes DEFERRABLE so a reorder can swap positions
--      inside one transaction (SET CONSTRAINTS route_plan_stops_plan_sequence_key DEFERRED).
--   8. doctors_request_select / chemists_request_select: an MR reads only rows inside Areas currently
--      assigned to them, even rows they submitted themselves (no more ghost routes after a swap / bench).
--
-- The guards are SECURITY INVOKER triggers that only bind the app_request role (owner, app_admin and
-- the pg_cron helpers are exempt, as are foreign-key cascades, which run as the table owner).
-- Rejections raise SQLSTATE 42501 with a machine-readable message the API maps to an error code.
-- =============================================================================

ALTER TYPE "public"."route_day_type" ADD VALUE 'HOLIDAY';--> statement-breakpoint
ALTER TYPE "public"."route_day_type" ADD VALUE 'TRAINING';--> statement-breakpoint
ALTER TABLE public.route_plan_stops DROP CONSTRAINT route_plan_stops_plan_sequence_key;--> statement-breakpoint
ALTER TABLE public.route_plan_stops
  ADD CONSTRAINT route_plan_stops_plan_sequence_key UNIQUE (route_plan_id, sequence) DEFERRABLE INITIALLY IMMEDIATE;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- route_plans: ASM midnight-IST cutoff; MR navigation only on the route date.
-- -----------------------------------------------------------------------------
CREATE FUNCTION app_private.route_plans_guard()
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
    END IF;
  ELSIF v_role = 'MR' AND TG_OP = 'UPDATE' THEN
    IF (NEW.route_started_at IS DISTINCT FROM OLD.route_started_at
        OR NEW.navigation_started_at IS DISTINCT FROM OLD.navigation_started_at)
       AND NEW.plan_date <> v_today THEN
      RAISE EXCEPTION 'NAVIGATION_NOT_TODAY' USING ERRCODE = '42501',
        HINT = 'A route can be started only on its route date (IST).';
    END IF;
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;--> statement-breakpoint

CREATE TRIGGER route_plans_guard
BEFORE INSERT OR UPDATE OR DELETE ON public.route_plans
FOR EACH ROW EXECUTE FUNCTION app_private.route_plans_guard();--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- route_plan_stops: ASM_PLANNED stops lock at midnight IST; stops only on WORKDAY plans.
-- -----------------------------------------------------------------------------
CREATE FUNCTION app_private.route_plan_stops_guard()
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

  -- OLD exists for UPDATE / DELETE, NEW for INSERT / UPDATE; never touch the one that does not.
  IF v_role = 'ASM' THEN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
      IF OLD.origin = 'ASM_PLANNED' AND EXISTS (
        SELECT 1 FROM public.route_plans AS p WHERE p.id = OLD.route_plan_id AND p.plan_date <= v_today
      ) THEN
        RAISE EXCEPTION 'ROUTE_LOCKED' USING ERRCODE = '42501',
          HINT = 'Planned stops are locked from 00:00 IST on the route date.';
      END IF;
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      IF NEW.origin = 'ASM_PLANNED' AND EXISTS (
        SELECT 1 FROM public.route_plans AS p WHERE p.id = NEW.route_plan_id AND p.plan_date <= v_today
      ) THEN
        RAISE EXCEPTION 'ROUTE_LOCKED' USING ERRCODE = '42501',
          HINT = 'Planned stops are locked from 00:00 IST on the route date.';
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF EXISTS (SELECT 1 FROM public.route_plans AS p WHERE p.id = NEW.route_plan_id AND p.day_type <> 'WORKDAY') THEN
      RAISE EXCEPTION 'ROUTE_NOT_WORKDAY' USING ERRCODE = '42501',
        HINT = 'Stops can only be added to a WORKDAY plan.';
    END IF;
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;--> statement-breakpoint

CREATE TRIGGER route_plan_stops_guard
BEFORE INSERT OR UPDATE OR DELETE ON public.route_plan_stops
FOR EACH ROW EXECUTE FUNCTION app_private.route_plan_stops_guard();--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- route_stop_targets (ASM only): same cutoff, and ACTIVE entity inside an Area assigned to the MR.
-- -----------------------------------------------------------------------------
CREATE FUNCTION app_private.route_stop_targets_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_origin text;
  v_plan_date date;
  v_mr uuid;
  v_in_area boolean;
BEGIN
  IF current_user <> 'app_request' OR app.current_app_role() IS DISTINCT FROM 'ASM' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  SELECT s.origin::text, p.plan_date, p.mr_user_id INTO v_origin, v_plan_date, v_mr
  FROM public.route_plan_stops AS s
  JOIN public.route_plans AS p ON p.id = s.route_plan_id
  WHERE s.id = CASE WHEN TG_OP = 'DELETE' THEN OLD.route_plan_stop_id ELSE NEW.route_plan_stop_id END;

  -- Not visible to this session: the RLS policies decide (and reject).
  IF NOT FOUND THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF v_origin = 'ASM_PLANNED' AND v_plan_date <= v_today THEN
    RAISE EXCEPTION 'ROUTE_LOCKED' USING ERRCODE = '42501',
      HINT = 'Planned stops are locked from 00:00 IST on the route date.';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.doctor_id IS NOT NULL THEN
      SELECT EXISTS (
        SELECT 1
        FROM public.doctors AS d
        JOIN public.micro_areas AS m ON m.id = d.micro_area_id
        JOIN public.area_assignments AS aa
          ON aa.area_id = m.area_id AND aa.unassigned_at IS NULL AND aa.mr_user_id = v_mr
        WHERE d.id = NEW.doctor_id AND d.status = 'ACTIVE'
      ) INTO v_in_area;
    ELSE
      SELECT EXISTS (
        SELECT 1
        FROM public.chemists AS c
        JOIN public.micro_areas AS m ON m.id = c.micro_area_id
        JOIN public.area_assignments AS aa
          ON aa.area_id = m.area_id AND aa.unassigned_at IS NULL AND aa.mr_user_id = v_mr
        WHERE c.id = NEW.chemist_id AND c.status = 'ACTIVE'
      ) INTO v_in_area;
    END IF;
    IF NOT v_in_area THEN
      RAISE EXCEPTION 'TARGET_NOT_IN_MR_AREA' USING ERRCODE = '42501',
        HINT = 'Stops must be ACTIVE doctors or chemists inside an Area currently assigned to the MR.';
    END IF;
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;--> statement-breakpoint

CREATE TRIGGER route_stop_targets_guard
BEFORE INSERT OR DELETE ON public.route_stop_targets
FOR EACH ROW EXECUTE FUNCTION app_private.route_stop_targets_guard();--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- questionnaire_instances (MR insert): frozen only after Start Navigation, for the right visit number.
-- questions_snapshot is already immutable (the MR's UPDATE grant excludes it).
-- -----------------------------------------------------------------------------
CREATE FUNCTION app_private.questionnaire_instances_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_nav timestamptz;
  v_expected integer;
BEGIN
  IF current_user <> 'app_request' OR app.current_app_role() IS DISTINCT FROM 'MR' THEN
    RETURN NEW;
  END IF;

  SELECT p.navigation_started_at INTO v_nav
  FROM public.route_plan_stops AS s
  JOIN public.route_plans AS p ON p.id = s.route_plan_id
  WHERE s.id = NEW.route_plan_stop_id;
  IF NOT FOUND OR v_nav IS NULL THEN
    RAISE EXCEPTION 'NAVIGATION_NOT_STARTED' USING ERRCODE = '42501',
      HINT = 'Visit questions are frozen when the MR starts navigation.';
  END IF;

  IF NEW.source_type = 'STATIC_BANK' THEN
    IF NEW.doctor_id IS NOT NULL THEN
      SELECT LEAST(d.total_visit_count + 1, 9) INTO v_expected FROM public.doctors AS d WHERE d.id = NEW.doctor_id;
    ELSE
      SELECT LEAST(c.total_visit_count + 1, 9) INTO v_expected FROM public.chemists AS c WHERE c.id = NEW.chemist_id;
    END IF;
    IF v_expected IS NULL OR NEW.visit_number <> v_expected THEN
      RAISE EXCEPTION 'QUESTIONNAIRE_VISIT_MISMATCH' USING ERRCODE = '42501',
        HINT = 'visit_number must be LEAST(total_visit_count + 1, 9).';
    END IF;
  END IF;

  RETURN NEW;
END
$$;--> statement-breakpoint

CREATE TRIGGER questionnaire_instances_guard
BEFORE INSERT ON public.questionnaire_instances
FOR EACH ROW EXECUTE FUNCTION app_private.questionnaire_instances_guard();--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.route_plans_guard(), app_private.route_plan_stops_guard(),
  app_private.route_stop_targets_guard(), app_private.questionnaire_instances_guard()
FROM PUBLIC;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- doctors / chemists SELECT: a benched or swapped-out MR loses their old Area completely.
-- -----------------------------------------------------------------------------
-- 0009 let anyone read every row they created (created_by in my_subtree_user_ids(), which includes the
-- caller) in ANY Area, so an MR unassigned from an Area still saw the doctors / chemists they had
-- submitted there and could still Start a route that contained them. An MR's own PENDING_APPROVAL /
-- PIN_REDROP_REQUIRED / REJECTED submissions are now visible only while the Micro-Area sits inside an Area
-- currently assigned to them (my_micro_area_ids(): active area_assignments only). ACTIVE / INACTIVE rows were
-- already territory-gated. Every other role keeps the 0009 rule unchanged (ASM / RBM / Senior Manager / CEO
-- read their subtree's submissions, which stay visible after an MR is moved away).
DROP POLICY doctors_request_select ON public.doctors;
DROP POLICY chemists_request_select ON public.chemists;
--> statement-breakpoint

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['doctors', 'chemists'] LOOP
    EXECUTE format($p$
      CREATE POLICY %1$I ON public.%2$I FOR SELECT TO app_request
      USING (
        (status::text IN ('ACTIVE', 'INACTIVE') AND micro_area_id IN (SELECT app.my_micro_area_ids()))
        OR (
          created_by IN (SELECT app.my_subtree_user_ids())
          AND (
            (SELECT app.current_app_role()) IS DISTINCT FROM 'MR'
            OR micro_area_id IN (SELECT app.my_micro_area_ids())
          )
        )
      )$p$, t || '_request_select', t);
  END LOOP;
END
$$;
