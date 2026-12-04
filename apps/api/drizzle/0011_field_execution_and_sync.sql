-- =============================================================================
-- Dravya 0011: field execution + unified offline sync (Step 3D) enforced in the database.
--
-- What 0001 / 0004 / 0010 already gave us and this migration keeps (verified, not re-created):
--   * visits / questionnaire_response_items / location_pings / field_alerts / joint_visit_cards /
--     consent_records: FORCE RLS, UNIQUE(client_uuid) idempotency, append-only triggers, the unique
--     (route_stop_target_id) closing record, GPS-proof CHECKs and DID_NOT_MEET reason CHECKs.
--   * total_visit_count: visits_increment_visit_count (SECURITY DEFINER, pinned search_path) increments +1
--     only for met ON_SITE / SUBMITTED_VIA_WATERMARK visits (planned / ASM_MID_DAY at INSERT; MR_AD_HOC only
--     when the ASM flips UNAPPROVED_DEVIATION -> APPROVED before the 9:30 PM IST cutoff of 0004). app_request
--     holds no UPDATE privilege on the column, and guard_entity_update exempts the definer (postgres).
--   * Red / Yellow alert roll-up to ASM / RBM / Senior Manager / CEO; DLP incidents Senior Manager + CEO only;
--     joint_visit_cards readable by the owning ASM and subtree RBM / Senior Manager only (never CEO / MR).
--
-- What was missing or misaligned and is added here:
--   1. MR ad-hoc stops: route_stop_targets_guard bound only the ASM, so an MR could add a PENDING_APPROVAL or
--      INACTIVE doctor / chemist. It now binds the MR too (ACTIVE + inside an Area currently assigned to the
--      MR) and rejects a target already on the route (ASM_MID_DAY and MR_AD_HOC), which would double-count.
--   2. Route lifecycle timestamps are one-way for the MR (an ended route can never be re-opened).
--   3. visits / location_pings / field_alerts / consent_records: recorded_at and sync_lag_seconds are
--      server-stamped, a device occurred_at more than 5 minutes in the future is rejected, and a visit needs a
--      started route.
--   4. location_pings.is_latest is maintained by an AFTER INSERT trigger (newest occurred_at wins, so an
--      out-of-order offline batch can never leave a stale position as the latest); the MR can no longer flip it.
--   5. joint_visit_cards: the card pin, the 30-minute window (from the latest finish timestamp) and the
--      PENDING / EXPIRED status are derived from the stop's finished visits instead of trusted from the MR;
--      the ASM answer is verified (window, accuracy <= gps_accuracy_max_m, server-computed Haversine
--      distance <= joint_visit_radius_m, non-blank coaching note). A failed check rolls back and leaves the
--      card PENDING so the ASM can retry until the window closes.
--   6. Keyset indexes for the cursor-paginated visits / alerts / joint-card listings.
--   7. products (CEO-managed Shelf Stock catalog, question_bank pattern) and visit_stock_checks (append-only
--      Section B rows, visible exactly like the visit they belong to; MR inserts for its own visit only).
--   8. chemists.customer_status (NEW / EXISTING) + converted_to_existing_at: the ASM may set it while the
--      chemist is pending / on approval and flip NEW -> EXISTING later (one-way); the stamp is server-owned.
--
--   9. visits_reject_invalidates_form: an ASM REJECTED ad-hoc decision voids the stop's frozen form (the ASM
--      has no UPDATE on questionnaire_instances).
--
-- Guards are SECURITY INVOKER (only location_pings_maintain_latest and visits_reject_invalidates_form are
-- SECURITY DEFINER, pinned search_path), bind only the app_request role, and raise SQLSTATE 42501 with a
-- machine-readable message.
-- =============================================================================

CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"packaging" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "products_name_packaging_key" UNIQUE("name","packaging")
);
--> statement-breakpoint
ALTER TABLE "products" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "visit_stock_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"visit_id" uuid NOT NULL,
	"doctor_id" uuid,
	"chemist_id" uuid,
	"product_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "visit_stock_checks_visit_product_key" UNIQUE("visit_id","product_id"),
	CONSTRAINT "visit_stock_checks_quantity_positive" CHECK (quantity > 0),
	CONSTRAINT "visit_stock_checks_exactly_one_party" CHECK ((doctor_id IS NOT NULL AND chemist_id IS NULL) OR (chemist_id IS NOT NULL AND doctor_id IS NULL))
);
--> statement-breakpoint
ALTER TABLE "visit_stock_checks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chemists" ADD COLUMN "customer_status" text DEFAULT 'NEW' NOT NULL;--> statement-breakpoint
ALTER TABLE "chemists" ADD COLUMN "converted_to_existing_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "visit_stock_checks" ADD CONSTRAINT "visit_stock_checks_visit_id_visits_id_fk" FOREIGN KEY ("visit_id") REFERENCES "public"."visits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visit_stock_checks" ADD CONSTRAINT "visit_stock_checks_doctor_id_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."doctors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visit_stock_checks" ADD CONSTRAINT "visit_stock_checks_chemist_id_chemists_id_fk" FOREIGN KEY ("chemist_id") REFERENCES "public"."chemists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visit_stock_checks" ADD CONSTRAINT "visit_stock_checks_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "visit_stock_checks_chemist_idx" ON "visit_stock_checks" USING btree ("chemist_id","product_id","occurred_at");--> statement-breakpoint
CREATE INDEX "visit_stock_checks_doctor_idx" ON "visit_stock_checks" USING btree ("doctor_id","product_id","occurred_at");--> statement-breakpoint
CREATE INDEX "field_alerts_occurred_id_idx" ON "field_alerts" USING btree ("occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "joint_visit_cards_asm_created_idx" ON "joint_visit_cards" USING btree ("asm_user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "visits_occurred_id_idx" ON "visits" USING btree ("occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "chemists" ADD CONSTRAINT "chemists_customer_status_domain" CHECK (customer_status IN ('NEW', 'EXISTING'));--> statement-breakpoint
ALTER TABLE "chemists" ADD CONSTRAINT "chemists_converted_matches_status" CHECK ((customer_status = 'EXISTING') = (converted_to_existing_at IS NOT NULL));--> statement-breakpoint
ALTER TABLE "joint_visit_cards" ADD CONSTRAINT "joint_visit_cards_expired_is_unanswered" CHECK (status <> 'EXPIRED' OR (answered_at IS NULL AND coaching_note IS NULL AND asm_captured_at IS NULL AND answer_client_uuid IS NULL));--> statement-breakpoint
ALTER TABLE "joint_visit_cards" ADD CONSTRAINT "joint_visit_cards_stamp_note_not_blank" CHECK (status <> 'JOINT_VISIT' OR length(btrim(coaching_note)) > 0);
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 1. route_plans: MR lifecycle timestamps are one-way (Start Route / Start Navigation / End Route).
--    Body is the 0010 function plus the ROUTE_LIFECYCLE_LOCKED rule.
-- -----------------------------------------------------------------------------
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
    END IF;
  ELSIF v_role = 'MR' AND TG_OP = 'UPDATE' THEN
    IF (NEW.route_started_at IS DISTINCT FROM OLD.route_started_at
        OR NEW.navigation_started_at IS DISTINCT FROM OLD.navigation_started_at)
       AND NEW.plan_date <> v_today THEN
      RAISE EXCEPTION 'NAVIGATION_NOT_TODAY' USING ERRCODE = '42501',
        HINT = 'A route can be started only on its route date (IST).';
    END IF;
    -- Once stamped, a lifecycle timestamp can never be changed or cleared (an ended route stays ended).
    IF (OLD.route_started_at IS NOT NULL AND NEW.route_started_at IS DISTINCT FROM OLD.route_started_at)
       OR (OLD.navigation_started_at IS NOT NULL AND NEW.navigation_started_at IS DISTINCT FROM OLD.navigation_started_at)
       OR (OLD.route_ended_at IS NOT NULL AND NEW.route_ended_at IS DISTINCT FROM OLD.route_ended_at) THEN
      RAISE EXCEPTION 'ROUTE_LIFECYCLE_LOCKED' USING ERRCODE = '42501',
        HINT = 'Start Route, Start Navigation and End Route are one-way.';
    END IF;
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 2. route_stop_targets: ACTIVE-in-MR-Area now also binds the MR's ad-hoc targets; MID_DAY / AD_HOC targets
--    must not already be on the route. Body is the 0010 function with the role gate widened.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.route_stop_targets_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_role text := app.current_app_role();
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_origin text;
  v_plan_id uuid;
  v_plan_date date;
  v_mr uuid;
  v_in_area boolean;
BEGIN
  IF current_user <> 'app_request' OR v_role IS NULL OR v_role NOT IN ('ASM', 'MR') THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  SELECT s.origin::text, p.id, p.plan_date, p.mr_user_id INTO v_origin, v_plan_id, v_plan_date, v_mr
  FROM public.route_plan_stops AS s
  JOIN public.route_plans AS p ON p.id = s.route_plan_id
  WHERE s.id = CASE WHEN TG_OP = 'DELETE' THEN OLD.route_plan_stop_id ELSE NEW.route_plan_stop_id END;

  -- Not visible to this session: the RLS policies decide (and reject).
  IF NOT FOUND THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF v_role = 'ASM' AND v_origin = 'ASM_PLANNED' AND v_plan_date <= v_today THEN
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

    -- A mid-day / ad-hoc addition must be new to the route, or one visit could count twice.
    IF v_origin <> 'ASM_PLANNED' AND EXISTS (
      SELECT 1
      FROM public.route_stop_targets AS t2
      JOIN public.route_plan_stops AS s2 ON s2.id = t2.route_plan_stop_id
      WHERE s2.route_plan_id = v_plan_id
        AND ((NEW.doctor_id IS NOT NULL AND t2.doctor_id = NEW.doctor_id)
          OR (NEW.chemist_id IS NOT NULL AND t2.chemist_id = NEW.chemist_id))
    ) THEN
      RAISE EXCEPTION 'TARGET_ALREADY_ON_ROUTE' USING ERRCODE = '42501',
        HINT = 'This doctor or chemist is already a stop on today''s route.';
    END IF;
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 3. visits: a closing record needs a started route; recorded_at / sync_lag_seconds are server-stamped.
--    (Deviation state + total_visit_count stay with visits_derive_deviation / visits_increment_visit_count.)
-- -----------------------------------------------------------------------------
CREATE FUNCTION app_private.visits_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_started timestamptz;
BEGIN
  IF current_user <> 'app_request' THEN
    RETURN NEW;
  END IF;

  SELECT p.route_started_at INTO v_started FROM public.route_plans AS p WHERE p.id = NEW.route_plan_id;
  -- Plan not visible to this session: visits_mr_insert decides (and rejects).
  IF FOUND AND v_started IS NULL THEN
    RAISE EXCEPTION 'ROUTE_NOT_STARTED' USING ERRCODE = '42501',
      HINT = 'A visit can be recorded only on a route the MR has started.';
  END IF;

  IF NEW.occurred_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'OCCURRED_AT_IN_FUTURE' USING ERRCODE = '42501',
      HINT = 'The device timestamp is more than 5 minutes ahead of the server clock.';
  END IF;

  NEW.recorded_at := now();
  NEW.sync_lag_seconds := greatest(0, floor(extract(epoch FROM (now() - NEW.occurred_at))))::integer;
  RETURN NEW;
END
$$;--> statement-breakpoint

CREATE TRIGGER visits_guard
BEFORE INSERT ON public.visits
FOR EACH ROW EXECUTE FUNCTION app_private.visits_guard();--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 4. location_pings: server stamps + trigger-maintained is_latest (newest occurred_at wins).
-- -----------------------------------------------------------------------------
CREATE FUNCTION app_private.location_pings_stamp()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF current_user <> 'app_request' THEN
    RETURN NEW;
  END IF;

  IF NEW.occurred_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'OCCURRED_AT_IN_FUTURE' USING ERRCODE = '42501',
      HINT = 'The device timestamp is more than 5 minutes ahead of the server clock.';
  END IF;

  NEW.recorded_at := now();
  NEW.sync_lag_seconds := greatest(0, floor(extract(epoch FROM (now() - NEW.occurred_at))))::integer;
  -- is_latest is never client-supplied; location_pings_maintain_latest decides.
  NEW.is_latest := false;
  RETURN NEW;
END
$$;--> statement-breakpoint

CREATE TRIGGER location_pings_stamp
BEFORE INSERT ON public.location_pings
FOR EACH ROW EXECUTE FUNCTION app_private.location_pings_stamp();--> statement-breakpoint

-- Runs as the owner (postgres): the MR no longer needs, and loses, any UPDATE on location_pings. A duplicate
-- replay (ON CONFLICT DO NOTHING) never fires an AFTER INSERT trigger, so replays cannot move the latest pin.
CREATE POLICY owner_maintenance ON public.location_pings TO postgres USING (true) WITH CHECK (true);--> statement-breakpoint

CREATE FUNCTION app_private.location_pings_maintain_latest()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Serialize per MR so two concurrent batches cannot trip the partial unique index.
  PERFORM pg_advisory_xact_lock(hashtextextended('dravya:latest_ping:' || NEW.mr_user_id::text, 0));

  -- An out-of-order (older) ping never displaces a newer latest one.
  IF EXISTS (
    SELECT 1 FROM public.location_pings AS p
    WHERE p.mr_user_id = NEW.mr_user_id AND p.is_latest AND p.id <> NEW.id
      AND (p.occurred_at, p.id) > (NEW.occurred_at, NEW.id)
  ) THEN
    RETURN NULL;
  END IF;

  UPDATE public.location_pings SET is_latest = false
  WHERE mr_user_id = NEW.mr_user_id AND is_latest AND id <> NEW.id;
  UPDATE public.location_pings SET is_latest = true WHERE id = NEW.id;
  RETURN NULL;
END
$$;--> statement-breakpoint

CREATE TRIGGER location_pings_maintain_latest
AFTER INSERT ON public.location_pings
FOR EACH ROW EXECUTE FUNCTION app_private.location_pings_maintain_latest();--> statement-breakpoint

DROP POLICY pings_mr_latest_flip ON public.location_pings;--> statement-breakpoint
REVOKE UPDATE (is_latest) ON public.location_pings FROM app_request;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 5. field_alerts / consent_records: server-stamped recorded_at, bounded device clock.
-- -----------------------------------------------------------------------------
CREATE FUNCTION app_private.stamp_device_event()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF current_user <> 'app_request' THEN
    RETURN NEW;
  END IF;

  IF NEW.occurred_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'OCCURRED_AT_IN_FUTURE' USING ERRCODE = '42501',
      HINT = 'The device timestamp is more than 5 minutes ahead of the server clock.';
  END IF;

  NEW.recorded_at := now();
  RETURN NEW;
END
$$;--> statement-breakpoint

CREATE TRIGGER field_alerts_stamp
BEFORE INSERT ON public.field_alerts
FOR EACH ROW EXECUTE FUNCTION app_private.stamp_device_event();--> statement-breakpoint
CREATE TRIGGER consent_records_stamp
BEFORE INSERT ON public.consent_records
FOR EACH ROW EXECUTE FUNCTION app_private.stamp_device_event();--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 6. joint_visit_cards: derived card + verified ASM answer.
--
--  INSERT (MR sync): the card target must belong to the stop; every doctor on the pin (the card doctor and the
--  stop's doctors whose shared_pin_doctor_id points at it) or the chemist must have a closing visit, at least one
--  of them ON_SITE / SUBMITTED_VIA_WATERMARK / DID_NOT_MEET. pin = that target's pin; window starts at the LATEST
--  device finish timestamp (visits.occurred_at, never the upload time) and lasts joint_visit_window_min (default
--  30); a card already older than the window on arrival is stored EXPIRED. Answer columns start empty.
--
--  UPDATE (owning ASM, PENDING card only):
--    EXPIRED      only once the window has passed.
--    NO           answered inside the window; locks the card, carries no GPS proof or note.
--    JOINT_VISIT  answered inside the window, snapshot inside the window, accuracy <= gps_accuracy_max_m (20),
--                 server-computed Haversine distance to the card pin <= joint_visit_radius_m (250), and a
--                 non-blank coaching note. The client distance is overwritten, never trusted.
-- -----------------------------------------------------------------------------
CREATE FUNCTION app_private.joint_visit_cards_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_role text;
  v_minutes double precision;
  v_max_accuracy double precision;
  v_radius double precision;
  v_total integer;
  v_finished integer;
  v_qualifying integer;
  v_latest timestamptz;
  v_lat double precision;
  v_lon double precision;
  v_dlat double precision;
  v_dlon double precision;
  v_a double precision;
  v_distance double precision;
BEGIN
  IF current_user <> 'app_request' THEN
    RETURN NEW;
  END IF;
  v_role := app.current_app_role();

  IF TG_OP = 'INSERT' THEN
    IF v_role IS DISTINCT FROM 'MR' THEN
      RETURN NEW;
    END IF;

    IF NEW.doctor_id IS NOT NULL THEN
      -- One card per shared pin: it must sit on the pin-owning (anchor) doctor, never on a pin sharer.
      IF EXISTS (SELECT 1 FROM public.doctors AS d WHERE d.id = NEW.doctor_id AND d.shared_pin_doctor_id IS NOT NULL) THEN
        RAISE EXCEPTION 'JOINT_CARD_NOT_PIN_ANCHOR' USING ERRCODE = '42501',
          HINT = 'A shared-pin card belongs to the doctor who owns the pin.';
      END IF;

      SELECT count(*),
             count(v.id),
             count(v.id) FILTER (WHERE v.status IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK', 'DID_NOT_MEET')),
             max(v.occurred_at)
      INTO v_total, v_finished, v_qualifying, v_latest
      FROM public.route_stop_targets AS t
      JOIN public.doctors AS d ON d.id = t.doctor_id
      LEFT JOIN public.visits AS v ON v.route_stop_target_id = t.id
      WHERE t.route_plan_stop_id = NEW.route_plan_stop_id
        AND (d.id = NEW.doctor_id OR d.shared_pin_doctor_id = NEW.doctor_id);

      SELECT d.latitude, d.longitude INTO v_lat, v_lon
      FROM public.route_stop_targets AS t
      JOIN public.doctors AS d ON d.id = t.doctor_id
      WHERE t.route_plan_stop_id = NEW.route_plan_stop_id
        AND (d.id = NEW.doctor_id OR d.shared_pin_doctor_id = NEW.doctor_id)
      ORDER BY (d.id = NEW.doctor_id) DESC, d.id
      LIMIT 1;
    ELSIF NEW.chemist_id IS NOT NULL THEN
      SELECT count(*),
             count(v.id),
             count(v.id) FILTER (WHERE v.status IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK', 'DID_NOT_MEET')),
             max(v.occurred_at)
      INTO v_total, v_finished, v_qualifying, v_latest
      FROM public.route_stop_targets AS t
      LEFT JOIN public.visits AS v ON v.route_stop_target_id = t.id
      WHERE t.route_plan_stop_id = NEW.route_plan_stop_id AND t.chemist_id = NEW.chemist_id;

      SELECT c.latitude, c.longitude INTO v_lat, v_lon
      FROM public.chemists AS c
      WHERE c.id = NEW.chemist_id;
    ELSE
      -- Neither target set: the exactly-one-target CHECK rejects it.
      RETURN NEW;
    END IF;

    IF v_total = 0 OR v_lat IS NULL THEN
      RAISE EXCEPTION 'JOINT_CARD_TARGET_NOT_IN_STOP' USING ERRCODE = '42501',
        HINT = 'The card doctor / chemist is not a visible target of this stop.';
    END IF;
    IF v_finished < v_total THEN
      RAISE EXCEPTION 'JOINT_CARD_STOP_NOT_FINISHED' USING ERRCODE = '42501',
        HINT = 'Every doctor on the shared pin (or the chemist) must be finished first.';
    END IF;
    IF v_qualifying = 0 THEN
      RAISE EXCEPTION 'JOINT_CARD_NO_QUALIFYING_VISIT' USING ERRCODE = '42501',
        HINT = 'A card needs at least one submitted or DID_NOT_MEET visit.';
    END IF;

    v_minutes := coalesce(
      (SELECT (s.value #>> '{}')::double precision FROM public.system_settings AS s WHERE s.key = 'joint_visit_window_min'),
      30
    );
    NEW.pin_latitude := v_lat;
    NEW.pin_longitude := v_lon;
    NEW.window_started_at := v_latest;
    NEW.window_expires_at := v_latest + v_minutes * interval '1 minute';
    NEW.status := CASE
      WHEN now() > NEW.window_expires_at THEN 'EXPIRED'::public.joint_visit_status
      ELSE 'PENDING'::public.joint_visit_status
    END;
    NEW.answer_client_uuid := NULL;
    NEW.asm_latitude := NULL;
    NEW.asm_longitude := NULL;
    NEW.asm_accuracy_meters := NULL;
    NEW.asm_distance_meters := NULL;
    NEW.asm_captured_at := NULL;
    NEW.coaching_note := NULL;
    NEW.answered_at := NULL;
    RETURN NEW;
  END IF;

  -- UPDATE: only the owning ASM answering a PENDING card is held to the rules below; the policies and the
  -- column grants reject everyone else.
  IF v_role IS DISTINCT FROM 'ASM' OR OLD.status <> 'PENDING' OR NEW.status = 'PENDING' THEN
    RETURN NEW;
  END IF;

  IF NEW.status = 'EXPIRED' THEN
    IF now() <= OLD.window_expires_at THEN
      RAISE EXCEPTION 'JOINT_WINDOW_STILL_OPEN' USING ERRCODE = '42501',
        HINT = 'The card can be marked EXPIRED only after its 30-minute window.';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.answered_at IS NULL THEN
    RAISE EXCEPTION 'JOINT_ANSWER_TIME_REQUIRED' USING ERRCODE = '42501',
      HINT = 'An answer needs its device timestamp.';
  END IF;
  IF NEW.answered_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'OCCURRED_AT_IN_FUTURE' USING ERRCODE = '42501',
      HINT = 'The device timestamp is more than 5 minutes ahead of the server clock.';
  END IF;
  IF NEW.answered_at > OLD.window_expires_at THEN
    RAISE EXCEPTION 'JOINT_WINDOW_CLOSED' USING ERRCODE = '42501',
      HINT = 'The 30-minute window had already closed when this answer was given.';
  END IF;

  IF NEW.status = 'NO' THEN
    NEW.asm_latitude := NULL;
    NEW.asm_longitude := NULL;
    NEW.asm_accuracy_meters := NULL;
    NEW.asm_distance_meters := NULL;
    NEW.asm_captured_at := NULL;
    NEW.coaching_note := NULL;
    RETURN NEW;
  END IF;

  -- JOINT_VISIT (YES)
  IF coalesce(btrim(NEW.coaching_note), '') = '' THEN
    RAISE EXCEPTION 'JOINT_NOTE_REQUIRED' USING ERRCODE = '42501',
      HINT = 'A joint visit needs a coaching note.';
  END IF;
  IF NEW.asm_latitude IS NULL OR NEW.asm_longitude IS NULL
     OR NEW.asm_accuracy_meters IS NULL OR NEW.asm_captured_at IS NULL THEN
    RAISE EXCEPTION 'JOINT_STAMP_INCOMPLETE' USING ERRCODE = '42501',
      HINT = 'A joint visit needs the ASM GPS snapshot.';
  END IF;
  IF NEW.asm_captured_at < OLD.window_started_at OR NEW.asm_captured_at > OLD.window_expires_at THEN
    RAISE EXCEPTION 'JOINT_CAPTURE_OUT_OF_WINDOW' USING ERRCODE = '42501',
      HINT = 'The GPS snapshot must be taken inside the 30-minute window.';
  END IF;

  v_max_accuracy := coalesce(
    (SELECT (s.value #>> '{}')::double precision FROM public.system_settings AS s WHERE s.key = 'gps_accuracy_max_m'),
    20
  );
  v_radius := coalesce(
    (SELECT (s.value #>> '{}')::double precision FROM public.system_settings AS s WHERE s.key = 'joint_visit_radius_m'),
    250
  );
  IF NEW.asm_accuracy_meters > v_max_accuracy THEN
    RAISE EXCEPTION 'JOINT_ACCURACY_TOO_LOW' USING ERRCODE = '42501',
      HINT = 'The GPS snapshot is not accurate enough; the card stays open for a retry.';
  END IF;

  v_dlat := radians(NEW.asm_latitude - OLD.pin_latitude);
  v_dlon := radians(NEW.asm_longitude - OLD.pin_longitude);
  v_a := power(sin(v_dlat / 2), 2)
       + cos(radians(OLD.pin_latitude)) * cos(radians(NEW.asm_latitude)) * power(sin(v_dlon / 2), 2);
  v_distance := 2 * 6371008.8 * asin(least(1.0, sqrt(v_a)));
  NEW.asm_distance_meters := v_distance;
  IF v_distance > v_radius THEN
    RAISE EXCEPTION 'JOINT_TOO_FAR' USING ERRCODE = '42501',
      HINT = 'The ASM is too far from the card pin; the card stays open for a retry.';
  END IF;

  NEW.coaching_note := btrim(NEW.coaching_note);
  RETURN NEW;
END
$$;--> statement-breakpoint

CREATE TRIGGER joint_visit_cards_guard
BEFORE INSERT OR UPDATE ON public.joint_visit_cards
FOR EACH ROW EXECUTE FUNCTION app_private.joint_visit_cards_guard();--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.visits_guard(), app_private.location_pings_stamp(), app_private.location_pings_maintain_latest(),
  app_private.stamp_device_event(), app_private.joint_visit_cards_guard()
FROM PUBLIC;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 7. products + visit_stock_checks: FORCE RLS, policies, grants.
--    products follows question_bank / system_settings: every signed-in app_request session reads it, only the
--    CEO-operated admin path (app_admin) writes it. visit_stock_checks is append-only and visible exactly like
--    its visit (the sub-select is itself filtered by visits RLS); the MR inserts rows for its own visit only.
-- -----------------------------------------------------------------------------
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.visit_stock_checks FORCE ROW LEVEL SECURITY;--> statement-breakpoint

CREATE POLICY products_request_select ON public.products FOR SELECT TO app_request
  USING ((SELECT app.current_user_id()) IS NOT NULL);--> statement-breakpoint
CREATE POLICY products_admin_all ON public.products TO app_admin USING (true) WITH CHECK (true);--> statement-breakpoint

CREATE POLICY visit_stock_checks_request_select ON public.visit_stock_checks FOR SELECT TO app_request
  USING (EXISTS (SELECT 1 FROM public.visits AS v WHERE v.id = visit_stock_checks.visit_id));--> statement-breakpoint
CREATE POLICY visit_stock_checks_mr_insert ON public.visit_stock_checks FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND occurred_at <= now() + interval '5 minutes'
    AND EXISTS (
      SELECT 1 FROM public.visits AS v
      WHERE v.id = visit_stock_checks.visit_id
        AND v.mr_user_id = (SELECT app.current_user_id())
        AND v.doctor_id IS NOT DISTINCT FROM visit_stock_checks.doctor_id
        AND v.chemist_id IS NOT DISTINCT FROM visit_stock_checks.chemist_id
    )
  );--> statement-breakpoint

GRANT SELECT ON public.products TO app_request;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON public.products TO app_admin;--> statement-breakpoint
GRANT SELECT, INSERT ON public.visit_stock_checks TO app_request;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 8. chemists customer lifecycle. app_request reads both columns and may write customer_status only;
--    converted_to_existing_at is stamped by guard_entity_update (never client-supplied). The body is the 0009
--    function plus: (a) only the ASM may change customer_status, and only NEW -> EXISTING (one-way);
--    (b) that change is allowed on a pending / active / inactive chemist and on the ASM's own approval
--    (PENDING_APPROVAL -> ACTIVE) but not on any other transition; (c) the stamp = now() when it flips.
-- -----------------------------------------------------------------------------
GRANT SELECT (customer_status, converted_to_existing_at) ON public.chemists TO app_request;--> statement-breakpoint
GRANT UPDATE (customer_status) ON public.chemists TO app_request;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_private.guard_entity_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_old text := OLD.status::text;
  v_new text := NEW.status::text;
  v_uid uuid;
  v_role text;
  v_manager uuid;
  v_changed text[];
  v_cs_changed boolean := false;
  v_editable text[] := ARRAY[
    'phone', 'email', 'specialty', 'qualification', 'clinic_name', 'timings', 'date_of_birth',
    'medical_reg_number', 'linked_doctor_id', 'drug_license_number', 'owner_name', 'address'
  ];
BEGIN
  IF current_user IN ('postgres', 'app_admin') THEN
    RETURN NEW;
  END IF;

  v_uid := app.current_user_id();
  v_role := app.current_app_role();
  IF v_uid IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'No signed session' USING ERRCODE = '42501';
  END IF;

  -- Customer lifecycle (chemists only): ASM, NEW -> EXISTING, server-stamped.
  IF TG_TABLE_NAME = 'chemists' THEN
    IF NEW.customer_status IS DISTINCT FROM OLD.customer_status THEN
      IF v_role <> 'ASM' OR OLD.customer_status <> 'NEW' OR NEW.customer_status <> 'EXISTING' THEN
        RAISE EXCEPTION 'CUSTOMER_STATUS_ASM_ONE_WAY' USING ERRCODE = '42501',
          HINT = 'Only the ASM may mark a NEW chemist as EXISTING; it cannot be reversed.';
      END IF;
      v_cs_changed := true;
      NEW.converted_to_existing_at := now();
    ELSE
      NEW.converted_to_existing_at := OLD.converted_to_existing_at;
    END IF;
  END IF;

  -- Generated columns are not recomputed yet in a BEFORE trigger; code is guarded by its own trigger.
  SELECT coalesce(array_agg(n.key), ARRAY[]::text[]) INTO v_changed
  FROM jsonb_each(to_jsonb(NEW)) AS n
  JOIN jsonb_each(to_jsonb(OLD)) AS o ON o.key = n.key
  WHERE n.value IS DISTINCT FROM o.value
    AND n.key NOT IN ('updated_at', 'location', 'code', 'customer_status', 'converted_to_existing_at')
    AND n.key NOT LIKE 'normalized\_%';

  SELECT u.manager_id INTO v_manager FROM public.users AS u WHERE u.id = OLD.created_by;

  IF v_old = v_new THEN
    -- Plain edits.
    IF v_role <> 'ASM' THEN
      RAISE EXCEPTION 'Only the ASM may edit a % row', TG_TABLE_NAME USING ERRCODE = '42501';
    END IF;
    IF v_old IN ('ACTIVE', 'INACTIVE') THEN
      -- Name, pin, code, visit count, territory, creator and approval stamps are locked for good.
      IF NOT v_changed <@ v_editable THEN
        RAISE EXCEPTION 'Locked column(s) on an approved % row: %', TG_TABLE_NAME, array_to_string(ARRAY(SELECT unnest(v_changed) EXCEPT SELECT unnest(v_editable)), ', ')
          USING ERRCODE = '42501';
      END IF;
    ELSIF v_old = 'PENDING_APPROVAL' THEN
      IF OLD.submitted_by_role::text <> 'MR' THEN
        RAISE EXCEPTION 'Only a Medical Representative submission may be edited by the ASM' USING ERRCODE = '42501';
      END IF;
      IF NOT v_changed <@ (v_editable || TG_ARGV[0]) THEN
        RAISE EXCEPTION 'Locked column(s) on a pending % row: %', TG_TABLE_NAME, array_to_string(ARRAY(SELECT unnest(v_changed) EXCEPT SELECT unnest(v_editable || TG_ARGV[0])), ', ')
          USING ERRCODE = '42501';
      END IF;
    ELSE
      RAISE EXCEPTION 'A % row in % cannot be edited', TG_TABLE_NAME, v_old USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- Status transitions.
  IF v_cs_changed AND NOT (v_old = 'PENDING_APPROVAL' AND v_new = 'ACTIVE') THEN
    RAISE EXCEPTION 'CUSTOMER_STATUS_ONLY_ON_EDIT_OR_APPROVAL' USING ERRCODE = '42501',
      HINT = 'customer_status may change on a plain edit or on the ASM approval, not on other transitions.';
  END IF;
  IF v_old = 'PENDING_APPROVAL' AND v_new IN ('ACTIVE', 'REJECTED') THEN
    IF v_uid IS DISTINCT FROM v_manager
       OR NOT ((v_role = 'ASM' AND OLD.submitted_by_role::text = 'MR') OR (v_role = 'RBM' AND OLD.submitted_by_role::text = 'ASM')) THEN
      RAISE EXCEPTION 'Only the submitter''s manager may decide this submission' USING ERRCODE = '42501';
    END IF;
    IF v_new = 'ACTIVE' THEN
      IF NEW.approved_by IS DISTINCT FROM v_uid OR NEW.approved_at IS NULL THEN
        RAISE EXCEPTION 'Approval must be stamped with the approver' USING ERRCODE = '42501';
      END IF;
      IF NOT v_changed <@ ARRAY['status', 'approved_by', 'approved_at', 'rejection_reason'] THEN
        RAISE EXCEPTION 'Approval may only change status and approval stamps' USING ERRCODE = '42501';
      END IF;
    ELSE
      IF NEW.rejection_reason IS NULL OR NOT v_changed <@ ARRAY['status', 'rejection_reason'] THEN
        RAISE EXCEPTION 'Rejection needs a reason and may only change status and reason' USING ERRCODE = '42501';
      END IF;
    END IF;
  ELSIF v_old = 'PENDING_APPROVAL' AND v_new = 'PIN_REDROP_REQUIRED' THEN
    IF v_role <> 'ASM' OR OLD.submitted_by_role::text <> 'MR' OR v_uid IS DISTINCT FROM v_manager THEN
      RAISE EXCEPTION 'Only the submitting MR''s ASM may request a pin re-drop' USING ERRCODE = '42501';
    END IF;
    IF NEW.rejection_reason IS NULL OR NOT v_changed <@ ARRAY['status', 'rejection_reason'] THEN
      RAISE EXCEPTION 'A pin re-drop request needs a reason and may only change status and reason' USING ERRCODE = '42501';
    END IF;
  ELSIF v_old = 'PIN_REDROP_REQUIRED' AND v_new = 'PENDING_APPROVAL' THEN
    IF v_role <> 'MR' OR v_uid IS DISTINCT FROM OLD.created_by THEN
      RAISE EXCEPTION 'Only the submitting MR may resubmit the pin' USING ERRCODE = '42501';
    END IF;
    IF NOT v_changed <@ ARRAY['status', 'latitude', 'longitude', 'pin_accuracy_meters', 'pin_captured_at', 'rejection_reason'] THEN
      RAISE EXCEPTION 'A pin resubmission may only change the pin' USING ERRCODE = '42501';
    END IF;
  ELSIF v_old IN ('ACTIVE', 'INACTIVE') AND v_new IN ('ACTIVE', 'INACTIVE') THEN
    IF v_role NOT IN ('ASM', 'CEO') OR NOT v_changed <@ ARRAY['status'] THEN
      RAISE EXCEPTION 'Only the ASM or CEO may (de)activate, changing nothing else' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'Illegal status transition % -> %', v_old, v_new USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 8b. Ad-hoc rejection voids the frozen form. The ASM holds no UPDATE on questionnaire_instances (only the MR
--     does), so a REJECTED decision invalidates the stop's form here, as the owner, exactly like the 9:30 PM IST
--     job of 0004 does for visits nobody decided. Fires only on UNAPPROVED_DEVIATION -> REJECTED.
-- -----------------------------------------------------------------------------
CREATE FUNCTION app_private.visits_reject_invalidates_form()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.questionnaire_instances AS q
  SET status = 'INVALIDATED'
  WHERE q.status <> 'INVALIDATED'
    AND (
      q.visit_id = NEW.id
      OR (
        q.visit_id IS NULL
        AND q.route_plan_stop_id = NEW.route_plan_stop_id
        AND q.doctor_id IS NOT DISTINCT FROM NEW.doctor_id
        AND q.chemist_id IS NOT DISTINCT FROM NEW.chemist_id
      )
    );
  RETURN NULL;
END
$$;--> statement-breakpoint

CREATE TRIGGER visits_reject_invalidates_form
AFTER UPDATE OF deviation_status ON public.visits
FOR EACH ROW
WHEN (OLD.deviation_status = 'UNAPPROVED_DEVIATION' AND NEW.deviation_status = 'REJECTED')
EXECUTE FUNCTION app_private.visits_reject_invalidates_form();--> statement-breakpoint

REVOKE ALL ON FUNCTION app_private.visits_reject_invalidates_form() FROM PUBLIC;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 9. Fail the migration if any invariant above does not hold.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_missing text;
  v_bad text;
BEGIN
  SELECT string_agg(n, ', ') INTO v_missing
  FROM unnest(ARRAY[
    'visits_derive_deviation', 'visits_increment_visit_count', 'visits_guard',
    'location_pings_append_only', 'location_pings_stamp', 'location_pings_maintain_latest',
    'field_alerts_stamp', 'consent_records_stamp', 'joint_visit_cards_guard',
    'visits_reject_invalidates_form', 'route_plans_guard', 'route_stop_targets_guard'
  ]) AS n
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger AS t WHERE t.tgname = n AND NOT t.tgisinternal AND t.tgenabled = 'O'
  );
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION '0011: triggers missing or disabled: %', v_missing;
  END IF;

  IF has_column_privilege('app_request', 'public.location_pings', 'is_latest', 'UPDATE')
     OR has_table_privilege('app_request', 'public.location_pings', 'UPDATE') THEN
    RAISE EXCEPTION '0011: app_request must not hold UPDATE on location_pings';
  END IF;

  IF has_column_privilege('app_request', 'public.doctors', 'total_visit_count', 'UPDATE')
     OR has_column_privilege('app_request', 'public.chemists', 'total_visit_count', 'UPDATE') THEN
    RAISE EXCEPTION '0011: app_request must not hold UPDATE on total_visit_count';
  END IF;

  SELECT string_agg(p.proname, ', ') INTO v_bad
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'app_private'
    AND p.proname IN ('visits_guard', 'location_pings_stamp', 'location_pings_maintain_latest',
                      'stamp_device_event', 'joint_visit_cards_guard', 'visits_reject_invalidates_form')
    AND (
      NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS cfg WHERE cfg LIKE 'search_path=%')
      OR has_function_privilege('public', p.oid, 'EXECUTE')
      OR p.prosecdef <> (p.proname IN ('location_pings_maintain_latest', 'visits_reject_invalidates_form'))
    );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '0011: function hardening violated: %', v_bad;
  END IF;

  SELECT string_agg(c.relname, ', ') INTO v_bad
  FROM pg_class AS c
  WHERE c.oid IN ('public.products'::regclass, 'public.visit_stock_checks'::regclass)
    AND NOT (c.relrowsecurity AND c.relforcerowsecurity);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '0011: RLS not enabled + forced on: %', v_bad;
  END IF;

  IF has_table_privilege('app_request', 'public.products', 'INSERT')
     OR has_table_privilege('app_request', 'public.products', 'UPDATE')
     OR has_table_privilege('app_request', 'public.products', 'DELETE')
     OR has_table_privilege('app_request', 'public.visit_stock_checks', 'UPDATE')
     OR has_table_privilege('app_request', 'public.visit_stock_checks', 'DELETE')
     OR has_column_privilege('app_request', 'public.chemists', 'converted_to_existing_at', 'UPDATE')
     OR NOT has_column_privilege('app_request', 'public.chemists', 'customer_status', 'UPDATE') THEN
    RAISE EXCEPTION '0011: products / visit_stock_checks / chemists lifecycle privileges are wrong';
  END IF;
END
$$;
