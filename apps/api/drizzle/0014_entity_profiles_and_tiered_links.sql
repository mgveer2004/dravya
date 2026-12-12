-- =============================================================================
-- Dravya 0014: 5-section entity profiles, server-verified pin fine-tuning, offline idempotency and the
-- many-to-many tiered Doctor <-> Chemist link table.
--
--   1. doctors: gender, is_dispensing, opd_window, whatsapp_number; chemists: whatsapp_number. Both:
--      the raw live GPS anchor (gps_anchor_lat / gps_anchor_lng / gps_accuracy_meters, <= 20 m), the
--      server-computed nearest_duplicate_distance_m (<= 100 m, same Micro-Area) and client_uuid
--      (partial UNIQUE) so an offline retry can never create a second row.
--   2. app_private.stamp_entity_geo (BEFORE INSERT): the fine-tuned pin must sit <= 100 m (Haversine) from
--      the anchor; a MAIN_GATE joiner copies its ACTIVE gate's pin; the nearest duplicate is measured;
--      a chemist created as EXISTING is stamped converted_to_existing_at.
--   3. doctor_chemist_links: PRIMARY / SECONDARY / TERRITORY, <= 200 m for every tier (distance is always
--      recomputed from the two pins by the database), at most one ACTIVE PRIMARY per doctor, at most one
--      non-rejected link per pair, never for a dispensing doctor. Backfilled from chemists.linked_doctor_id,
--      which becomes a read-only mirror (best non-rejected link) maintained by trigger.
--   4. Pending initial links activate (re-verifying 200 m and max-1-PRIMARY) when both parties are ACTIVE,
--      and are REJECTED with a rejected entity.
--   5. entity_link_requests gains link_tier + server-computed distance_meters; one open request per pair.
--
-- Idempotent: every statement tolerates a re-run.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Profile + pin-integrity columns
-- -----------------------------------------------------------------------------
ALTER TABLE public.doctors ADD COLUMN IF NOT EXISTS gender text;--> statement-breakpoint
ALTER TABLE public.doctors ADD COLUMN IF NOT EXISTS is_dispensing boolean NOT NULL DEFAULT false;--> statement-breakpoint
ALTER TABLE public.doctors ADD COLUMN IF NOT EXISTS opd_window text;--> statement-breakpoint
ALTER TABLE public.doctors ADD COLUMN IF NOT EXISTS whatsapp_number text;--> statement-breakpoint
ALTER TABLE public.doctors ADD COLUMN IF NOT EXISTS gps_anchor_lat double precision;--> statement-breakpoint
ALTER TABLE public.doctors ADD COLUMN IF NOT EXISTS gps_anchor_lng double precision;--> statement-breakpoint
ALTER TABLE public.doctors ADD COLUMN IF NOT EXISTS gps_accuracy_meters double precision;--> statement-breakpoint
ALTER TABLE public.doctors ADD COLUMN IF NOT EXISTS nearest_duplicate_distance_m double precision;--> statement-breakpoint
ALTER TABLE public.doctors ADD COLUMN IF NOT EXISTS client_uuid uuid;--> statement-breakpoint

ALTER TABLE public.chemists ADD COLUMN IF NOT EXISTS whatsapp_number text;--> statement-breakpoint
ALTER TABLE public.chemists ADD COLUMN IF NOT EXISTS gps_anchor_lat double precision;--> statement-breakpoint
ALTER TABLE public.chemists ADD COLUMN IF NOT EXISTS gps_anchor_lng double precision;--> statement-breakpoint
ALTER TABLE public.chemists ADD COLUMN IF NOT EXISTS gps_accuracy_meters double precision;--> statement-breakpoint
ALTER TABLE public.chemists ADD COLUMN IF NOT EXISTS nearest_duplicate_distance_m double precision;--> statement-breakpoint
ALTER TABLE public.chemists ADD COLUMN IF NOT EXISTS client_uuid uuid;--> statement-breakpoint

DO $$
DECLARE
  t text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.doctors'::regclass AND conname = 'doctors_gender_domain') THEN
    ALTER TABLE public.doctors ADD CONSTRAINT doctors_gender_domain
      CHECK (gender IS NULL OR gender IN ('MALE', 'FEMALE', 'OTHER', 'PREFER_NOT_TO_SAY'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.doctors'::regclass AND conname = 'doctors_opd_window_domain') THEN
    ALTER TABLE public.doctors ADD CONSTRAINT doctors_opd_window_domain
      CHECK (opd_window IS NULL OR opd_window IN ('MORNING', 'EVENING', 'BOTH'));
  END IF;

  FOREACH t IN ARRAY ARRAY['doctors', 'chemists'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = format('public.%I', t)::regclass AND conname = t || '_gps_anchor_complete') THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I CHECK ((gps_anchor_lat IS NULL) = (gps_anchor_lng IS NULL) AND (gps_anchor_lat IS NULL) = (gps_accuracy_meters IS NULL))',
        t, t || '_gps_anchor_complete');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = format('public.%I', t)::regclass AND conname = t || '_gps_anchor_range') THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (gps_anchor_lat IS NULL OR (gps_anchor_lat BETWEEN -90 AND 90 AND gps_anchor_lng BETWEEN -180 AND 180))',
        t, t || '_gps_anchor_range');
    END IF;
    -- Master Guide: a pin is only ever saved from a live fix of <= 20 m.
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = format('public.%I', t)::regclass AND conname = t || '_gps_accuracy_gate') THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (gps_accuracy_meters IS NULL OR gps_accuracy_meters BETWEEN 0 AND 20)',
        t, t || '_gps_accuracy_gate');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = format('public.%I', t)::regclass AND conname = t || '_nearest_duplicate_non_negative') THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (nearest_duplicate_distance_m IS NULL OR nearest_duplicate_distance_m >= 0)',
        t, t || '_nearest_duplicate_non_negative');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = format('public.%I', t)::regclass AND conname = t || '_whatsapp_format') THEN
      EXECUTE format(
        $c$ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (whatsapp_number IS NULL OR whatsapp_number ~ '^\+?[0-9][0-9 -]{5,17}[0-9]$')$c$,
        t, t || '_whatsapp_format');
    END IF;
  END LOOP;
END
$$;--> statement-breakpoint

-- Offline retries carry the same client_uuid; REJECTED rows keep theirs so a replay never resurrects one.
CREATE UNIQUE INDEX IF NOT EXISTS doctors_client_uuid_key ON public.doctors (client_uuid) WHERE client_uuid IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS chemists_client_uuid_key ON public.chemists (client_uuid) WHERE client_uuid IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS doctors_main_gate_idx ON public.doctors (micro_area_id)
  WHERE facility_type = 'MAIN_GATE' AND shared_pin_doctor_id IS NULL AND status = 'ACTIVE';--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 2. Shared Haversine (mean Earth radius 6371008.8 m, same as the 0011 joint-visit trigger and the API)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.haversine_m(lat1 double precision, lon1 double precision, lat2 double precision, lon2 double precision)
RETURNS double precision
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT 2 * 6371008.8 * asin(least(1.0, sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2)
    + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lon2 - lon1) / 2), 2)
  )))
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.haversine_m(double precision, double precision, double precision, double precision) FROM PUBLIC;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 3. BEFORE INSERT: pin fine-tune clamp, MAIN_GATE join, nearby duplicate, customer-status stamp.
--    SECURITY DEFINER so the duplicate scan sees rows the submitter's RLS hides (another MR's pending
--    clinic); it only ever writes NEW.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.stamp_entity_geo()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_gate record;
  v_gap double precision;
  v_joined boolean := false;
BEGIN
  -- NEW.shared_pin_doctor_id exists only on doctors, so it is read only inside this branch.
  IF TG_TABLE_NAME = 'doctors' THEN
    IF NEW.shared_pin_doctor_id IS NOT NULL THEN
      SELECT d.status::text AS status, d.facility_type::text AS facility_type, d.shared_pin_doctor_id,
             d.micro_area_id, d.latitude, d.longitude, d.pin_accuracy_meters, d.pin_captured_at
      INTO v_gate
      FROM public.doctors AS d WHERE d.id = NEW.shared_pin_doctor_id;
      IF NOT FOUND OR v_gate.status <> 'ACTIVE' OR v_gate.facility_type <> 'MAIN_GATE'
         OR v_gate.shared_pin_doctor_id IS NOT NULL OR v_gate.micro_area_id <> NEW.micro_area_id
         OR NEW.facility_type::text <> 'MAIN_GATE' THEN
        RAISE EXCEPTION 'MAIN_GATE_FACILITY_INVALID' USING ERRCODE = '23514';
      END IF;
      IF NEW.gps_anchor_lat IS NOT NULL THEN
        RAISE EXCEPTION 'MAIN_GATE_JOIN_HAS_NO_PIN' USING ERRCODE = '23514';
      END IF;
      -- The gate's pin, dwell timer and 250 m watermark are shared: never a second pin for one campus.
      NEW.latitude := v_gate.latitude;
      NEW.longitude := v_gate.longitude;
      NEW.pin_accuracy_meters := v_gate.pin_accuracy_meters;
      NEW.pin_captured_at := v_gate.pin_captured_at;
      v_joined := true;
    END IF;
  END IF;

  IF NOT v_joined AND NEW.gps_anchor_lat IS NOT NULL THEN
    v_gap := app_private.haversine_m(NEW.gps_anchor_lat, NEW.gps_anchor_lng, NEW.latitude, NEW.longitude);
    IF v_gap > 100 THEN
      RAISE EXCEPTION 'PIN_OUTSIDE_FINETUNE_RADIUS' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_TABLE_NAME = 'doctors' THEN
    SELECT min(app_private.haversine_m(NEW.latitude, NEW.longitude, d.latitude, d.longitude)) INTO NEW.nearest_duplicate_distance_m
    FROM public.doctors AS d
    WHERE d.micro_area_id = NEW.micro_area_id
      AND d.status::text <> 'REJECTED'
      AND d.id <> NEW.id
      AND (NEW.shared_pin_doctor_id IS NULL
           OR (d.id <> NEW.shared_pin_doctor_id AND d.shared_pin_doctor_id IS DISTINCT FROM NEW.shared_pin_doctor_id))
      AND app_private.haversine_m(NEW.latitude, NEW.longitude, d.latitude, d.longitude) <= 100;
  ELSE
    SELECT min(app_private.haversine_m(NEW.latitude, NEW.longitude, c.latitude, c.longitude)) INTO NEW.nearest_duplicate_distance_m
    FROM public.chemists AS c
    WHERE c.micro_area_id = NEW.micro_area_id
      AND c.status::text <> 'REJECTED'
      AND c.id <> NEW.id
      AND app_private.haversine_m(NEW.latitude, NEW.longitude, c.latitude, c.longitude) <= 100;
    NEW.converted_to_existing_at := CASE WHEN NEW.customer_status = 'EXISTING' THEN now() END;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.stamp_entity_geo() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER IF EXISTS doctors_stamp_geo ON public.doctors;--> statement-breakpoint
CREATE TRIGGER doctors_stamp_geo BEFORE INSERT ON public.doctors
FOR EACH ROW EXECUTE FUNCTION app_private.stamp_entity_geo();--> statement-breakpoint
DROP TRIGGER IF EXISTS chemists_stamp_geo ON public.chemists;--> statement-breakpoint
CREATE TRIGGER chemists_stamp_geo BEFORE INSERT ON public.chemists
FOR EACH ROW EXECUTE FUNCTION app_private.stamp_entity_geo();--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 4. doctor_chemist_links
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.doctor_chemist_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doctor_id uuid NOT NULL REFERENCES public.doctors (id) ON DELETE CASCADE,
  chemist_id uuid NOT NULL REFERENCES public.chemists (id) ON DELETE CASCADE,
  link_tier text NOT NULL,
  distance_meters double precision NOT NULL,
  status text NOT NULL DEFAULT 'PENDING_APPROVAL',
  requested_by uuid REFERENCES public.users (id),
  approved_by uuid REFERENCES public.users (id),
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT doctor_chemist_links_tier_domain CHECK (link_tier IN ('PRIMARY', 'SECONDARY', 'TERRITORY')),
  CONSTRAINT doctor_chemist_links_status_domain CHECK (status IN ('PENDING_APPROVAL', 'ACTIVE', 'REJECTED')),
  CONSTRAINT doctor_chemist_links_distance_range CHECK (distance_meters >= 0 AND distance_meters <= 200),
  CONSTRAINT doctor_chemist_links_active_is_approved CHECK (status <> 'ACTIVE' OR approved_at IS NOT NULL)
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS doctor_chemist_links_one_open_per_pair
  ON public.doctor_chemist_links (doctor_id, chemist_id) WHERE status IN ('ACTIVE', 'PENDING_APPROVAL');--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS doctor_chemist_links_one_active_primary
  ON public.doctor_chemist_links (doctor_id) WHERE link_tier = 'PRIMARY' AND status = 'ACTIVE';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS doctor_chemist_links_doctor_idx ON public.doctor_chemist_links (doctor_id, status, link_tier);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS doctor_chemist_links_chemist_idx ON public.doctor_chemist_links (chemist_id, status, link_tier);--> statement-breakpoint

ALTER TABLE public.doctor_chemist_links ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.doctor_chemist_links FORCE ROW LEVEL SECURITY;--> statement-breakpoint

DROP POLICY IF EXISTS owner_maintenance ON public.doctor_chemist_links;--> statement-breakpoint
CREATE POLICY owner_maintenance ON public.doctor_chemist_links TO postgres USING (true) WITH CHECK (true);--> statement-breakpoint

-- Triggers are (re)created after the backfill so legacy pairs land as recorded (distance capped at 200 m).
DROP TRIGGER IF EXISTS doctor_chemist_links_prepare ON public.doctor_chemist_links;--> statement-breakpoint
DROP TRIGGER IF EXISTS doctor_chemist_links_mirror ON public.doctor_chemist_links;--> statement-breakpoint

-- Legacy chemists.linked_doctor_id pairs: the earliest chemist per doctor becomes PRIMARY when both rows are
-- approved; pending pairs stay pending and activate on approval; pairs with a rejected party are REJECTED.
INSERT INTO public.doctor_chemist_links
  (doctor_id, chemist_id, link_tier, distance_meters, status, requested_by, approved_by, approved_at, created_at)
SELECT x.doctor_id, x.chemist_id,
       CASE WHEN x.link_status = 'ACTIVE'
                 AND row_number() OVER (PARTITION BY x.doctor_id, x.link_status ORDER BY x.created_at, x.chemist_id) = 1
                 AND NOT EXISTS (SELECT 1 FROM public.doctor_chemist_links AS p
                                 WHERE p.doctor_id = x.doctor_id AND p.link_tier = 'PRIMARY' AND p.status = 'ACTIVE')
            THEN 'PRIMARY' ELSE 'SECONDARY' END,
       x.distance, x.link_status, x.created_by,
       CASE WHEN x.link_status = 'ACTIVE' THEN x.approved_by END,
       CASE WHEN x.link_status = 'ACTIVE' THEN x.approved_at END,
       x.created_at
FROM (
  SELECT c.linked_doctor_id AS doctor_id, c.id AS chemist_id, c.created_by, c.created_at,
         least(200, app_private.haversine_m(d.latitude, d.longitude, c.latitude, c.longitude)) AS distance,
         CASE
           WHEN c.status::text = 'REJECTED' OR d.status::text = 'REJECTED' THEN 'REJECTED'
           WHEN c.status::text IN ('ACTIVE', 'INACTIVE') AND d.status::text IN ('ACTIVE', 'INACTIVE') THEN 'ACTIVE'
           ELSE 'PENDING_APPROVAL'
         END AS link_status,
         coalesce(c.approved_by, d.approved_by) AS approved_by,
         coalesce(greatest(c.approved_at, d.approved_at), c.approved_at, d.approved_at, c.created_at) AS approved_at
  FROM public.chemists AS c
  JOIN public.doctors AS d ON d.id = c.linked_doctor_id
  WHERE NOT EXISTS (SELECT 1 FROM public.doctor_chemist_links AS l WHERE l.doctor_id = c.linked_doctor_id AND l.chemist_id = c.id)
) AS x;--> statement-breakpoint

-- BEFORE INSERT / UPDATE: the database, not the client, measures every link. A dispensing doctor has none;
-- both parties must share an Area; distance > 200 m fails doctor_chemist_links_distance_range.
CREATE OR REPLACE FUNCTION app_private.doctor_chemist_links_prepare()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_doctor record;
  v_chemist record;
BEGIN
  SELECT d.latitude, d.longitude, d.is_dispensing, m.area_id INTO v_doctor
  FROM public.doctors AS d JOIN public.micro_areas AS m ON m.id = d.micro_area_id WHERE d.id = NEW.doctor_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'LINK_PARTY_NOT_FOUND' USING ERRCODE = '23503';
  END IF;
  SELECT c.latitude, c.longitude, m.area_id INTO v_chemist
  FROM public.chemists AS c JOIN public.micro_areas AS m ON m.id = c.micro_area_id WHERE c.id = NEW.chemist_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'LINK_PARTY_NOT_FOUND' USING ERRCODE = '23503';
  END IF;

  IF TG_OP = 'INSERT' OR NEW.doctor_id <> OLD.doctor_id OR NEW.chemist_id <> OLD.chemist_id OR NEW.status <> OLD.status THEN
    IF v_doctor.is_dispensing AND NEW.status <> 'REJECTED' THEN
      RAISE EXCEPTION 'DISPENSING_DOCTOR_HAS_NO_CHEMISTS' USING ERRCODE = '23514';
    END IF;
    IF v_doctor.area_id <> v_chemist.area_id AND NEW.status <> 'REJECTED' THEN
      RAISE EXCEPTION 'LINK_AREA_MISMATCH' USING ERRCODE = '23514';
    END IF;
    IF NEW.status <> 'REJECTED' THEN
      NEW.distance_meters := app_private.haversine_m(v_doctor.latitude, v_doctor.longitude, v_chemist.latitude, v_chemist.longitude);
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.doctor_chemist_links_prepare() FROM PUBLIC;--> statement-breakpoint

-- AFTER: chemists.linked_doctor_id mirrors the chemist's best non-rejected link (ACTIVE first, then
-- PRIMARY > SECONDARY > TERRITORY, oldest first) for legacy readers (import matcher, older clients).
CREATE OR REPLACE FUNCTION app_private.sync_chemist_linked_doctor()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE public.chemists AS c
  SET linked_doctor_id = best.doctor_id
  FROM (
    SELECT ids.chemist_id,
           (SELECT l.doctor_id FROM public.doctor_chemist_links AS l
            WHERE l.chemist_id = ids.chemist_id AND l.status <> 'REJECTED'
            ORDER BY (l.status = 'ACTIVE') DESC,
                     CASE l.link_tier WHEN 'PRIMARY' THEN 1 WHEN 'SECONDARY' THEN 2 ELSE 3 END,
                     l.created_at, l.id
            LIMIT 1) AS doctor_id
    FROM (SELECT DISTINCT unnest(ARRAY[
            CASE WHEN TG_OP <> 'DELETE' THEN NEW.chemist_id END,
            CASE WHEN TG_OP <> 'INSERT' THEN OLD.chemist_id END]) AS chemist_id) AS ids
    WHERE ids.chemist_id IS NOT NULL
  ) AS best
  WHERE c.id = best.chemist_id AND c.linked_doctor_id IS DISTINCT FROM best.doctor_id;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.sync_chemist_linked_doctor() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER doctor_chemist_links_prepare
BEFORE INSERT OR UPDATE ON public.doctor_chemist_links
FOR EACH ROW EXECUTE FUNCTION app_private.doctor_chemist_links_prepare();--> statement-breakpoint
CREATE TRIGGER doctor_chemist_links_mirror
AFTER INSERT OR UPDATE OR DELETE ON public.doctor_chemist_links
FOR EACH ROW EXECUTE FUNCTION app_private.sync_chemist_linked_doctor();--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 5. Entity decisions drive their initial links. A link activates only once BOTH parties are ACTIVE,
--    re-measured (a re-dropped pin may have moved it out of range -> REJECTED) and demoted to SECONDARY
--    when the doctor already holds an ACTIVE PRIMARY.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.resolve_entity_links()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_col text := CASE WHEN TG_TABLE_NAME = 'doctors' THEN 'doctor_id' ELSE 'chemist_id' END;
  v_link record;
  v_distance double precision;
  v_tier text;
BEGIN
  IF OLD.status::text <> 'PENDING_APPROVAL' THEN
    RETURN NULL;
  END IF;

  IF NEW.status::text = 'REJECTED' THEN
    UPDATE public.doctor_chemist_links AS l SET status = 'REJECTED'
    WHERE l.status = 'PENDING_APPROVAL'
      AND (CASE WHEN v_col = 'doctor_id' THEN l.doctor_id ELSE l.chemist_id END) = NEW.id;
  ELSIF NEW.status::text = 'ACTIVE' THEN
    FOR v_link IN
      SELECT l.id, l.doctor_id, l.link_tier, d.latitude AS d_lat, d.longitude AS d_lng, c.latitude AS c_lat, c.longitude AS c_lng
      FROM public.doctor_chemist_links AS l
      JOIN public.doctors AS d ON d.id = l.doctor_id
      JOIN public.chemists AS c ON c.id = l.chemist_id
      WHERE l.status = 'PENDING_APPROVAL'
        AND (CASE WHEN v_col = 'doctor_id' THEN l.doctor_id ELSE l.chemist_id END) = NEW.id
        AND d.status::text = 'ACTIVE' AND c.status::text = 'ACTIVE'
      ORDER BY CASE l.link_tier WHEN 'PRIMARY' THEN 1 WHEN 'SECONDARY' THEN 2 ELSE 3 END, l.created_at, l.id
      FOR UPDATE OF l
    LOOP
      v_distance := app_private.haversine_m(v_link.d_lat, v_link.d_lng, v_link.c_lat, v_link.c_lng);
      IF v_distance > 200 THEN
        UPDATE public.doctor_chemist_links SET status = 'REJECTED' WHERE id = v_link.id;
        CONTINUE;
      END IF;
      v_tier := v_link.link_tier;
      IF v_tier = 'PRIMARY' AND EXISTS (
        SELECT 1 FROM public.doctor_chemist_links AS p
        WHERE p.doctor_id = v_link.doctor_id AND p.link_tier = 'PRIMARY' AND p.status = 'ACTIVE'
      ) THEN
        v_tier := 'SECONDARY';
      END IF;
      UPDATE public.doctor_chemist_links
      SET status = 'ACTIVE', link_tier = v_tier, approved_by = NEW.approved_by, approved_at = now()
      WHERE id = v_link.id;
    END LOOP;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.resolve_entity_links() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER IF EXISTS doctors_resolve_links ON public.doctors;--> statement-breakpoint
CREATE TRIGGER doctors_resolve_links AFTER UPDATE OF status ON public.doctors
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION app_private.resolve_entity_links();--> statement-breakpoint
DROP TRIGGER IF EXISTS chemists_resolve_links ON public.chemists;--> statement-breakpoint
CREATE TRIGGER chemists_resolve_links AFTER UPDATE OF status ON public.chemists
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION app_private.resolve_entity_links();--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 6. doctor_chemist_links row-level security
-- -----------------------------------------------------------------------------
-- Visible exactly when the caller can see BOTH parties (their own RLS applies inside EXISTS); a link that is
-- not ACTIVE is visible only to the requester and the chain above them.
DROP POLICY IF EXISTS doctor_chemist_links_request_select ON public.doctor_chemist_links;--> statement-breakpoint
CREATE POLICY doctor_chemist_links_request_select ON public.doctor_chemist_links FOR SELECT TO app_request
  USING (
    EXISTS (SELECT 1 FROM public.doctors AS d WHERE d.id = doctor_chemist_links.doctor_id)
    AND EXISTS (SELECT 1 FROM public.chemists AS c WHERE c.id = doctor_chemist_links.chemist_id)
    AND (status = 'ACTIVE' OR requested_by IN (SELECT app.my_subtree_user_ids()))
  );--> statement-breakpoint

-- MR / ASM file links inside their own Micro-Areas. An MR's link is always PENDING_APPROVAL (it activates with
-- the ASM's approval of the entity); only an ASM may write an ACTIVE link, stamped by themselves, and only
-- between two ACTIVE parties.
DROP POLICY IF EXISTS doctor_chemist_links_request_insert ON public.doctor_chemist_links;--> statement-breakpoint
CREATE POLICY doctor_chemist_links_request_insert ON public.doctor_chemist_links FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) IN ('MR', 'ASM')
    AND (
      (
        (SELECT app.current_app_role()) = 'MR'
        AND requested_by = (SELECT app.current_user_id())
        AND status = 'PENDING_APPROVAL' AND approved_by IS NULL AND approved_at IS NULL
      )
      OR (
        (SELECT app.current_app_role()) = 'ASM'
        AND requested_by IN (SELECT app.my_subtree_user_ids())
        AND (
          (status = 'PENDING_APPROVAL' AND approved_by IS NULL AND approved_at IS NULL)
          OR (
            status = 'ACTIVE' AND approved_by = (SELECT app.current_user_id()) AND approved_at IS NOT NULL
            AND EXISTS (SELECT 1 FROM public.doctors AS d WHERE d.id = doctor_chemist_links.doctor_id AND d.status::text = 'ACTIVE')
            AND EXISTS (SELECT 1 FROM public.chemists AS c WHERE c.id = doctor_chemist_links.chemist_id AND c.status::text = 'ACTIVE')
          )
        )
      )
    )
    AND EXISTS (
      SELECT 1 FROM public.doctors AS d
      WHERE d.id = doctor_chemist_links.doctor_id
        AND d.status::text IN ('ACTIVE', 'PENDING_APPROVAL', 'PIN_REDROP_REQUIRED')
        AND NOT d.is_dispensing
        AND d.micro_area_id IN (SELECT app.my_micro_area_ids())
    )
    AND EXISTS (
      SELECT 1 FROM public.chemists AS c
      WHERE c.id = doctor_chemist_links.chemist_id
        AND c.status::text IN ('ACTIVE', 'PENDING_APPROVAL', 'PIN_REDROP_REQUIRED')
        AND c.micro_area_id IN (SELECT app.my_micro_area_ids())
    )
  );--> statement-breakpoint

-- The ASM re-tiers or unlinks inside their own Micro-Areas; an ACTIVE row is always stamped by them.
DROP POLICY IF EXISTS doctor_chemist_links_asm_update ON public.doctor_chemist_links;--> statement-breakpoint
CREATE POLICY doctor_chemist_links_asm_update ON public.doctor_chemist_links FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'ASM'
    AND EXISTS (SELECT 1 FROM public.doctors AS d WHERE d.id = doctor_chemist_links.doctor_id AND d.micro_area_id IN (SELECT app.my_micro_area_ids()))
    AND EXISTS (SELECT 1 FROM public.chemists AS c WHERE c.id = doctor_chemist_links.chemist_id AND c.micro_area_id IN (SELECT app.my_micro_area_ids()))
  )
  WITH CHECK (
    (SELECT app.current_app_role()) = 'ASM'
    AND (status <> 'ACTIVE' OR (approved_by = (SELECT app.current_user_id()) AND approved_at IS NOT NULL))
  );--> statement-breakpoint

DROP POLICY IF EXISTS doctor_chemist_links_asm_delete ON public.doctor_chemist_links;--> statement-breakpoint
CREATE POLICY doctor_chemist_links_asm_delete ON public.doctor_chemist_links FOR DELETE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'ASM'
    AND EXISTS (SELECT 1 FROM public.doctors AS d WHERE d.id = doctor_chemist_links.doctor_id AND d.micro_area_id IN (SELECT app.my_micro_area_ids()))
    AND EXISTS (SELECT 1 FROM public.chemists AS c WHERE c.id = doctor_chemist_links.chemist_id AND c.micro_area_id IN (SELECT app.my_micro_area_ids()))
  );--> statement-breakpoint

DROP POLICY IF EXISTS doctor_chemist_links_admin_select ON public.doctor_chemist_links;--> statement-breakpoint
CREATE POLICY doctor_chemist_links_admin_select ON public.doctor_chemist_links FOR SELECT TO app_admin USING (true);--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 7. entity_link_requests: tier + server-measured distance; one open request per pair
-- -----------------------------------------------------------------------------
ALTER TABLE public.entity_link_requests ADD COLUMN IF NOT EXISTS link_tier text NOT NULL DEFAULT 'SECONDARY';--> statement-breakpoint
ALTER TABLE public.entity_link_requests ADD COLUMN IF NOT EXISTS distance_meters double precision;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.entity_link_requests'::regclass AND conname = 'entity_link_requests_tier_domain') THEN
    ALTER TABLE public.entity_link_requests ADD CONSTRAINT entity_link_requests_tier_domain
      CHECK (link_tier IN ('PRIMARY', 'SECONDARY', 'TERRITORY'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.entity_link_requests'::regclass AND conname = 'entity_link_requests_distance_range') THEN
    ALTER TABLE public.entity_link_requests ADD CONSTRAINT entity_link_requests_distance_range
      CHECK (distance_meters IS NULL OR (distance_meters >= 0 AND distance_meters <= 200));
  END IF;
END
$$;--> statement-breakpoint

DROP INDEX IF EXISTS public.entity_link_requests_one_pending_per_chemist;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS entity_link_requests_one_pending_per_pair
  ON public.entity_link_requests (doctor_id, chemist_id) WHERE status = 'PENDING_APPROVAL';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS entity_link_requests_chemist_idx
  ON public.entity_link_requests (chemist_id) WHERE status = 'PENDING_APPROVAL';--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_private.measure_link_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_dispensing boolean;
BEGIN
  SELECT d.is_dispensing INTO v_dispensing FROM public.doctors AS d WHERE d.id = NEW.doctor_id;
  IF v_dispensing THEN
    RAISE EXCEPTION 'DISPENSING_DOCTOR_HAS_NO_CHEMISTS' USING ERRCODE = '23514';
  END IF;
  SELECT app_private.haversine_m(d.latitude, d.longitude, c.latitude, c.longitude) INTO NEW.distance_meters
  FROM public.doctors AS d, public.chemists AS c
  WHERE d.id = NEW.doctor_id AND c.id = NEW.chemist_id;
  RETURN NEW;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.measure_link_request() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER IF EXISTS entity_link_requests_measure ON public.entity_link_requests;--> statement-breakpoint
CREATE TRIGGER entity_link_requests_measure BEFORE INSERT ON public.entity_link_requests
FOR EACH ROW EXECUTE FUNCTION app_private.measure_link_request();--> statement-breakpoint

-- A chemist may now serve several doctors: the request needs no free chemist, only no open link for the pair
-- and a non-dispensing doctor.
DROP POLICY IF EXISTS entity_link_requests_request_insert ON public.entity_link_requests;--> statement-breakpoint
CREATE POLICY entity_link_requests_request_insert ON public.entity_link_requests FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND requested_by = (SELECT app.current_user_id())
    AND status = 'PENDING_APPROVAL'
    AND decided_by IS NULL
    AND decided_at IS NULL
    AND rejection_reason IS NULL
    AND EXISTS (
      SELECT 1
      FROM public.doctors AS d
      JOIN public.chemists AS c ON c.id = entity_link_requests.chemist_id
      JOIN public.micro_areas AS dm ON dm.id = d.micro_area_id
      JOIN public.micro_areas AS cm ON cm.id = c.micro_area_id
      WHERE d.id = entity_link_requests.doctor_id
        AND d.status::text = 'ACTIVE'
        AND c.status::text = 'ACTIVE'
        AND NOT d.is_dispensing
        AND dm.area_id = cm.area_id
        AND d.micro_area_id IN (SELECT app.my_micro_area_ids())
        AND c.micro_area_id IN (SELECT app.my_micro_area_ids())
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.doctor_chemist_links AS l
      WHERE l.doctor_id = entity_link_requests.doctor_id AND l.chemist_id = entity_link_requests.chemist_id
        AND l.status IN ('ACTIVE', 'PENDING_APPROVAL')
    )
  );--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 8. Grants
-- -----------------------------------------------------------------------------
REVOKE ALL ON public.doctor_chemist_links FROM PUBLIC;--> statement-breakpoint
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_reporting', 'app_import_matcher'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON public.doctor_chemist_links FROM %I', r);
    END IF;
  END LOOP;
END
$$;--> statement-breakpoint
GRANT SELECT ON public.doctor_chemist_links TO app_request, app_admin;--> statement-breakpoint
GRANT INSERT (doctor_id, chemist_id, link_tier, status, requested_by, approved_by, approved_at)
  ON public.doctor_chemist_links TO app_request;--> statement-breakpoint
GRANT UPDATE (link_tier, status, approved_by, approved_at) ON public.doctor_chemist_links TO app_request;--> statement-breakpoint
GRANT DELETE ON public.doctor_chemist_links TO app_request;--> statement-breakpoint

GRANT INSERT (link_tier) ON public.entity_link_requests TO app_request;--> statement-breakpoint

-- New profile columns: readable, insertable once; nearest_duplicate_distance_m and the stamps are server-owned.
GRANT SELECT (gender, is_dispensing, opd_window, whatsapp_number, gps_anchor_lat, gps_anchor_lng,
              gps_accuracy_meters, nearest_duplicate_distance_m, client_uuid)
  ON public.doctors TO app_request;--> statement-breakpoint
GRANT INSERT (gender, is_dispensing, opd_window, whatsapp_number, gps_anchor_lat, gps_anchor_lng,
              gps_accuracy_meters, client_uuid, shared_pin_doctor_id)
  ON public.doctors TO app_request;--> statement-breakpoint
GRANT SELECT (whatsapp_number, gps_anchor_lat, gps_anchor_lng, gps_accuracy_meters, nearest_duplicate_distance_m, client_uuid)
  ON public.chemists TO app_request;--> statement-breakpoint
GRANT INSERT (whatsapp_number, gps_anchor_lat, gps_anchor_lng, gps_accuracy_meters, client_uuid, customer_status)
  ON public.chemists TO app_request;--> statement-breakpoint

-- linked_doctor_id is now a trigger-maintained mirror of doctor_chemist_links: no request-path writer.
REVOKE INSERT (linked_doctor_id), UPDATE (linked_doctor_id) ON public.chemists FROM app_request;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 9. Invariants: fail the migration if the privilege or integrity model does not hold
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class AS c WHERE c.oid = 'public.doctor_chemist_links'::regclass
                 AND c.relrowsecurity AND c.relforcerowsecurity) THEN
    RAISE EXCEPTION 'doctor_chemist_links lacks ENABLE + FORCE RLS';
  END IF;
  IF has_column_privilege('app_request', 'public.doctor_chemist_links', 'distance_meters', 'INSERT')
     OR has_column_privilege('app_request', 'public.doctor_chemist_links', 'distance_meters', 'UPDATE')
     OR has_column_privilege('app_request', 'public.doctor_chemist_links', 'doctor_id', 'UPDATE')
     OR has_column_privilege('app_request', 'public.doctor_chemist_links', 'chemist_id', 'UPDATE')
     OR has_column_privilege('app_request', 'public.entity_link_requests', 'distance_meters', 'INSERT')
     OR has_column_privilege('app_request', 'public.doctors', 'nearest_duplicate_distance_m', 'INSERT')
     OR has_column_privilege('app_request', 'public.chemists', 'nearest_duplicate_distance_m', 'INSERT')
     OR has_column_privilege('app_request', 'public.chemists', 'converted_to_existing_at', 'INSERT')
     OR has_column_privilege('app_request', 'public.chemists', 'linked_doctor_id', 'INSERT')
     OR has_column_privilege('app_request', 'public.chemists', 'linked_doctor_id', 'UPDATE')
     OR has_table_privilege('app_reporting', 'public.doctor_chemist_links', 'SELECT')
     OR has_table_privilege('app_import_matcher', 'public.doctor_chemist_links', 'SELECT')
     OR has_table_privilege('app_admin', 'public.doctor_chemist_links', 'INSERT') THEN
    RAISE EXCEPTION 'doctor_chemist_links / entity profile privilege model violated';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname IN (
        'doctors_stamp_geo', 'chemists_stamp_geo', 'doctor_chemist_links_prepare', 'doctor_chemist_links_mirror',
        'doctors_resolve_links', 'chemists_resolve_links', 'entity_link_requests_measure')) <> 7 THEN
    RAISE EXCEPTION 'entity profile / link triggers missing';
  END IF;
END
$$;
