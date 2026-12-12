-- =============================================================================
-- Dravya 0016: keep every Doctor <-> Chemist link within 200 m when a pin moves, and let an ACTIVE
-- dispensing doctor receive a future `+ Link`.
--
--   1. Pin moves. doctor_chemist_links.distance_meters was measured only when a link row was inserted or its
--      status changed. A pending chemist whose pin was re-dropped (ASM "request pin re-drop" -> MR
--      resubmit-pin) or an ACTIVE entity relocated by the developer CLI kept its old links with a stale
--      <= 200 m distance. AFTER UPDATE OF latitude / longitude now re-measures every open link of the moved
--      entity: > 200 m becomes REJECTED immediately, the rest get the fresh distance.
--   2. Dispensing doctors. entity_link_requests no longer refuses an ACTIVE dispensing doctor (still <= 200 m,
--      one PRIMARY, same Area). When the ASM approves such a request the doctor becomes non-dispensing in the
--      same transaction, so the doctor_chemist_links guards (which still refuse a dispensing doctor) pass and
--      the doctor cleanly turns into a Linked Pair.
--
-- Idempotent: every statement tolerates a re-run.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Re-measure links when a pin moves
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.remeasure_links_on_pin_move()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- A rejected row keeps its last in-range distance (the 200 m CHECK applies to every row).
  IF TG_TABLE_NAME = 'doctors' THEN
    UPDATE public.doctor_chemist_links AS l
    SET status = CASE WHEN m.distance > 200 THEN 'REJECTED' ELSE l.status END,
        distance_meters = CASE WHEN m.distance > 200 THEN l.distance_meters ELSE m.distance END
    FROM (
      SELECT x.id, app_private.haversine_m(NEW.latitude, NEW.longitude, c.latitude, c.longitude) AS distance
      FROM public.doctor_chemist_links AS x
      JOIN public.chemists AS c ON c.id = x.chemist_id
      WHERE x.doctor_id = NEW.id AND x.status <> 'REJECTED'
    ) AS m
    WHERE l.id = m.id;
  ELSE
    UPDATE public.doctor_chemist_links AS l
    SET status = CASE WHEN m.distance > 200 THEN 'REJECTED' ELSE l.status END,
        distance_meters = CASE WHEN m.distance > 200 THEN l.distance_meters ELSE m.distance END
    FROM (
      SELECT x.id, app_private.haversine_m(d.latitude, d.longitude, NEW.latitude, NEW.longitude) AS distance
      FROM public.doctor_chemist_links AS x
      JOIN public.doctors AS d ON d.id = x.doctor_id
      WHERE x.chemist_id = NEW.id AND x.status <> 'REJECTED'
    ) AS m
    WHERE l.id = m.id;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.remeasure_links_on_pin_move() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER IF EXISTS doctors_remeasure_links ON public.doctors;--> statement-breakpoint
CREATE TRIGGER doctors_remeasure_links AFTER UPDATE OF latitude, longitude ON public.doctors
FOR EACH ROW WHEN (OLD.latitude IS DISTINCT FROM NEW.latitude OR OLD.longitude IS DISTINCT FROM NEW.longitude)
EXECUTE FUNCTION app_private.remeasure_links_on_pin_move();--> statement-breakpoint
DROP TRIGGER IF EXISTS chemists_remeasure_links ON public.chemists;--> statement-breakpoint
CREATE TRIGGER chemists_remeasure_links AFTER UPDATE OF latitude, longitude ON public.chemists
FOR EACH ROW WHEN (OLD.latitude IS DISTINCT FROM NEW.latitude OR OLD.longitude IS DISTINCT FROM NEW.longitude)
EXECUTE FUNCTION app_private.remeasure_links_on_pin_move();--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 2. Link requests on an ACTIVE dispensing doctor
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.measure_link_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  SELECT app_private.haversine_m(d.latitude, d.longitude, c.latitude, c.longitude) INTO NEW.distance_meters
  FROM public.doctors AS d, public.chemists AS c
  WHERE d.id = NEW.doctor_id AND c.id = NEW.chemist_id;
  RETURN NEW;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.measure_link_request() FROM PUBLIC;--> statement-breakpoint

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

-- The ASM's approval claims the request first and inserts the ACTIVE link second; flipping the doctor here, in the
-- claiming UPDATE, makes that insert pass the "never a dispensing doctor" guards inside the same transaction.
CREATE OR REPLACE FUNCTION app_private.link_request_approved_clears_dispensing()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE public.doctors SET is_dispensing = false, updated_at = now() WHERE id = NEW.doctor_id AND is_dispensing;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.link_request_approved_clears_dispensing() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER IF EXISTS entity_link_requests_clear_dispensing ON public.entity_link_requests;--> statement-breakpoint
CREATE TRIGGER entity_link_requests_clear_dispensing AFTER UPDATE OF status ON public.entity_link_requests
FOR EACH ROW WHEN (OLD.status = 'PENDING_APPROVAL' AND NEW.status = 'APPROVED')
EXECUTE FUNCTION app_private.link_request_approved_clears_dispensing();--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 3. Invariants
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname IN (
        'doctors_remeasure_links', 'chemists_remeasure_links', 'entity_link_requests_clear_dispensing')) <> 3 THEN
    RAISE EXCEPTION '0016 triggers missing';
  END IF;
  IF has_function_privilege('app_request', 'app_private.remeasure_links_on_pin_move()', 'EXECUTE')
     OR has_function_privilege('app_request', 'app_private.link_request_approved_clears_dispensing()', 'EXECUTE') THEN
    RAISE EXCEPTION '0016 definer functions must not be callable by app_request';
  END IF;
END
$$;
