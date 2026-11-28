-- =============================================================================
-- Dravya 0006: State -> Region (city) -> Zone -> Area -> Micro-Area -> Doctor / Chemist
--
--   micro_areas            -> areas             (BLR-JAY-01; belongs to a Region, Zone optional)
--   sub_localities         -> micro_areas       (8th Block; area_id)
--   micro_area_assignments -> area_assignments  (MR <-> Area)
--   cities.rbm_user_id     -> region_rbm_assignments (1 Region = at most 1 RBM, 1 RBM = many Regions)
--   zones.asm_user_id      -> zones.asm_id      (nullable, ON DELETE SET NULL, must be an ASM)
--
-- Doctors and chemists reference only a Micro-Area. Every territory scope is derived through
-- micro_areas.area_id -> areas.zone_id -> zones.asm_id, so moving an Area between Zones
-- (UPDATE areas SET zone_id) or moving a Micro-Area to another Area (a split) re-scopes every
-- doctor and chemist beneath it without touching a single doctor or chemist row.
--
-- areas (zone_id, city_id) -> zones (id, city_id) is a composite FK: an Area can only sit in a
-- Zone of its own Region, and deleting a Zone returns its Areas to the Region tray (zone_id NULL).
-- =============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.zones)
     OR EXISTS (SELECT 1 FROM public.micro_areas)
     OR EXISTS (SELECT 1 FROM public.sub_localities)
     OR EXISTS (SELECT 1 FROM public.micro_area_assignments)
     OR EXISTS (SELECT 1 FROM public.territory_split_requests)
     OR EXISTS (SELECT 1 FROM public.doctors)
     OR EXISTS (SELECT 1 FROM public.chemists) THEN
    RAISE EXCEPTION '0006 requires empty zones / micro_areas / sub_localities / assignments / split requests / doctors / chemists';
  END IF;
  IF EXISTS (SELECT 1 FROM public.cities WHERE rbm_user_id IS NOT NULL) THEN
    RAISE EXCEPTION '0006 would drop live cities.rbm_user_id values; move them to region_rbm_assignments first';
  END IF;
END
$$;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 1. Drop everything that depends on the old names (recreated below)
-- -----------------------------------------------------------------------------
DROP VIEW reporting.visit_outcomes;
DROP VIEW reporting.entity_directory;
DROP VIEW reporting.territory_structure;

DROP POLICY states_request_select ON public.states;
DROP POLICY cities_request_select ON public.cities;
DROP POLICY cities_senior_manager_update ON public.cities;
DROP POLICY zones_request_select ON public.zones;
DROP POLICY zones_rbm_insert ON public.zones;
DROP POLICY zones_rbm_update ON public.zones;
DROP POLICY micro_areas_request_select ON public.micro_areas;
DROP POLICY micro_areas_rbm_insert ON public.micro_areas;
DROP POLICY micro_areas_rbm_update ON public.micro_areas;
DROP POLICY sub_localities_request_select ON public.sub_localities;
DROP POLICY sub_localities_rbm_insert ON public.sub_localities;
DROP POLICY sub_localities_rbm_update ON public.sub_localities;
DROP POLICY assignments_request_select ON public.micro_area_assignments;
DROP POLICY assignments_asm_insert ON public.micro_area_assignments;
DROP POLICY assignments_asm_unassign ON public.micro_area_assignments;
DROP POLICY split_requests_request_select ON public.territory_split_requests;
DROP POLICY split_requests_insert ON public.territory_split_requests;
DROP POLICY split_requests_rbm_review ON public.territory_split_requests;
DROP POLICY doctors_request_select ON public.doctors;
DROP POLICY doctors_request_insert ON public.doctors;
DROP POLICY doctors_asm_update ON public.doctors;
DROP POLICY chemists_request_select ON public.chemists;
DROP POLICY chemists_request_insert ON public.chemists;
DROP POLICY chemists_asm_update ON public.chemists;

DROP FUNCTION app.my_sub_locality_ids();
DROP FUNCTION app.my_micro_area_ids();
DROP FUNCTION app.my_territory();
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 2. Regions: the RBM moves off cities into region_rbm_assignments
-- -----------------------------------------------------------------------------
DROP INDEX public.cities_rbm_idx;
ALTER TABLE public.cities DROP COLUMN rbm_user_id;
REVOKE UPDATE (updated_at) ON public.cities FROM app_request;

CREATE TABLE public.region_rbm_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  city_id uuid NOT NULL,
  rbm_id uuid NOT NULL,
  assigned_by uuid NOT NULL,
  assigned_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT region_rbm_assignments_city_id_unique UNIQUE (city_id),
  CONSTRAINT region_rbm_assignments_city_id_cities_id_fk FOREIGN KEY (city_id)
    REFERENCES public.cities (id) ON DELETE RESTRICT,
  CONSTRAINT region_rbm_assignments_rbm_id_users_id_fk FOREIGN KEY (rbm_id)
    REFERENCES public.users (id) ON DELETE RESTRICT,
  CONSTRAINT region_rbm_assignments_assigned_by_users_id_fk FOREIGN KEY (assigned_by)
    REFERENCES public.users (id)
);
CREATE INDEX region_rbm_assignments_rbm_idx ON public.region_rbm_assignments USING btree (rbm_id);
ALTER TABLE public.region_rbm_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.region_rbm_assignments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 3. Zones: asm_id is optional (a new Zone starts unassigned)
-- -----------------------------------------------------------------------------
ALTER TABLE public.zones RENAME COLUMN asm_user_id TO asm_id;
ALTER TABLE public.zones DROP CONSTRAINT zones_asm_user_id_users_id_fk;
ALTER TABLE public.zones ADD CONSTRAINT zones_asm_id_users_id_fk FOREIGN KEY (asm_id)
  REFERENCES public.users (id) ON DELETE SET NULL;
ALTER TABLE public.zones ADD CONSTRAINT zones_id_city_id_key UNIQUE (id, city_id);
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 4. micro_areas -> areas (renamed first so its index names are free for the new micro_areas)
-- -----------------------------------------------------------------------------
ALTER TABLE public.micro_areas RENAME TO areas;
ALTER TABLE public.areas RENAME CONSTRAINT micro_areas_pkey TO areas_pkey;
ALTER TABLE public.areas RENAME CONSTRAINT micro_areas_code_unique TO areas_code_unique;
ALTER TABLE public.areas RENAME CONSTRAINT micro_areas_code_format TO areas_code_format;
ALTER TABLE public.areas RENAME CONSTRAINT micro_areas_area_code_format TO areas_area_code_format;
ALTER TABLE public.areas RENAME CONSTRAINT micro_areas_sequence_range TO areas_sequence_range;
ALTER TABLE public.areas RENAME CONSTRAINT micro_areas_split_suffix_format TO areas_split_suffix_format;
ALTER TABLE public.areas RENAME CONSTRAINT micro_areas_created_by_users_id_fk TO areas_created_by_users_id_fk;
ALTER INDEX public.micro_areas_zone_idx RENAME TO areas_zone_idx;
ALTER POLICY micro_areas_admin_all ON public.areas RENAME TO areas_admin_all;
ALTER POLICY micro_areas_matcher_select ON public.areas RENAME TO areas_matcher_select;
ALTER POLICY micro_areas_reporting_select ON public.areas RENAME TO areas_reporting_select;

ALTER TABLE public.areas DROP CONSTRAINT micro_areas_zone_id_zones_id_fk;
ALTER TABLE public.areas ALTER COLUMN zone_id DROP NOT NULL;
ALTER TABLE public.areas ADD COLUMN city_id uuid NOT NULL;
ALTER TABLE public.areas ADD CONSTRAINT areas_city_id_cities_id_fk FOREIGN KEY (city_id)
  REFERENCES public.cities (id) ON DELETE RESTRICT;
-- MATCH SIMPLE: an ungrouped Area (zone_id NULL) is not checked; a grouped one must share its Zone's Region.
ALTER TABLE public.areas ADD CONSTRAINT areas_zone_city_fk FOREIGN KEY (zone_id, city_id)
  REFERENCES public.zones (id, city_id) ON DELETE SET NULL (zone_id);
CREATE INDEX areas_city_idx ON public.areas USING btree (city_id);
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 5. sub_localities -> micro_areas (area_id, ON DELETE RESTRICT)
-- -----------------------------------------------------------------------------
ALTER TABLE public.sub_localities RENAME TO micro_areas;
ALTER TABLE public.micro_areas RENAME COLUMN micro_area_id TO area_id;
ALTER TABLE public.micro_areas RENAME CONSTRAINT sub_localities_pkey TO micro_areas_pkey;
ALTER TABLE public.micro_areas RENAME CONSTRAINT sub_localities_micro_area_name_key TO micro_areas_area_name_key;
ALTER TABLE public.micro_areas RENAME CONSTRAINT sub_localities_created_by_users_id_fk TO micro_areas_created_by_users_id_fk;
ALTER TABLE public.micro_areas DROP CONSTRAINT sub_localities_micro_area_id_micro_areas_id_fk;
ALTER TABLE public.micro_areas ADD CONSTRAINT micro_areas_area_id_areas_id_fk FOREIGN KEY (area_id)
  REFERENCES public.areas (id) ON DELETE RESTRICT;
ALTER POLICY sub_localities_admin_all ON public.micro_areas RENAME TO micro_areas_admin_all;
ALTER POLICY sub_localities_matcher_select ON public.micro_areas RENAME TO micro_areas_matcher_select;
ALTER POLICY sub_localities_reporting_select ON public.micro_areas RENAME TO micro_areas_reporting_select;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 6. micro_area_assignments -> area_assignments
-- -----------------------------------------------------------------------------
ALTER TABLE public.micro_area_assignments RENAME TO area_assignments;
ALTER TABLE public.area_assignments RENAME COLUMN micro_area_id TO area_id;
ALTER TABLE public.area_assignments RENAME CONSTRAINT micro_area_assignments_pkey TO area_assignments_pkey;
ALTER TABLE public.area_assignments RENAME CONSTRAINT micro_area_assignments_micro_area_id_micro_areas_id_fk TO area_assignments_area_id_areas_id_fk;
ALTER TABLE public.area_assignments RENAME CONSTRAINT micro_area_assignments_mr_user_id_users_id_fk TO area_assignments_mr_user_id_users_id_fk;
ALTER TABLE public.area_assignments RENAME CONSTRAINT micro_area_assignments_assigned_by_users_id_fk TO area_assignments_assigned_by_users_id_fk;
ALTER TABLE public.area_assignments RENAME CONSTRAINT micro_area_assignments_unassigned_by_users_id_fk TO area_assignments_unassigned_by_users_id_fk;
ALTER TABLE public.area_assignments RENAME CONSTRAINT micro_area_assignments_unassign_consistency TO area_assignments_unassign_consistency;
ALTER INDEX public.micro_area_assignments_one_active_mr RENAME TO area_assignments_one_active_mr;
ALTER INDEX public.micro_area_assignments_active_mr_idx RENAME TO area_assignments_active_mr_idx;
ALTER POLICY micro_area_assignments_admin_all ON public.area_assignments RENAME TO area_assignments_admin_all;
ALTER POLICY micro_area_assignments_matcher_select ON public.area_assignments RENAME TO area_assignments_matcher_select;
ALTER POLICY micro_area_assignments_reporting_select ON public.area_assignments RENAME TO area_assignments_reporting_select;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 7. doctors / chemists: sub_locality_id -> micro_area_id; split requests follow the new names
-- -----------------------------------------------------------------------------
ALTER TABLE public.doctors RENAME COLUMN sub_locality_id TO micro_area_id;
ALTER TABLE public.doctors RENAME CONSTRAINT doctors_sub_locality_id_sub_localities_id_fk TO doctors_micro_area_id_micro_areas_id_fk;
ALTER INDEX public.doctors_sub_locality_status_idx RENAME TO doctors_micro_area_status_idx;
ALTER TABLE public.chemists RENAME COLUMN sub_locality_id TO micro_area_id;
ALTER TABLE public.chemists RENAME CONSTRAINT chemists_sub_locality_id_sub_localities_id_fk TO chemists_micro_area_id_micro_areas_id_fk;
ALTER INDEX public.chemists_sub_locality_status_idx RENAME TO chemists_micro_area_status_idx;

ALTER TABLE public.territory_split_requests RENAME COLUMN source_micro_area_id TO source_area_id;
ALTER TABLE public.territory_split_requests RENAME COLUMN sub_locality_ids TO micro_area_ids;
ALTER TABLE public.territory_split_requests RENAME COLUMN new_micro_area_name TO new_area_name;
ALTER TABLE public.territory_split_requests RENAME COLUMN new_micro_area_id TO new_area_id;
ALTER TABLE public.territory_split_requests RENAME CONSTRAINT territory_split_requests_source_micro_area_id_micro_areas_id_fk TO territory_split_requests_source_area_id_areas_id_fk;
ALTER TABLE public.territory_split_requests RENAME CONSTRAINT territory_split_requests_new_micro_area_id_micro_areas_id_fk TO territory_split_requests_new_area_id_areas_id_fk;
ALTER TABLE public.territory_split_requests RENAME CONSTRAINT territory_split_requests_has_sub_localities TO territory_split_requests_has_micro_areas;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 8. Role guards: Region owners are RBMs, Zone owners are ASMs, and holders keep their role
-- -----------------------------------------------------------------------------
-- TG_ARGV: (column, required role). NULL passes (an unassigned Zone).
CREATE FUNCTION app_private.require_user_role()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_user_id uuid := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
  v_role public.user_role;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT u.role INTO v_role FROM public.users AS u WHERE u.id = v_user_id;
  IF v_role IS DISTINCT FROM TG_ARGV[1]::public.user_role THEN
    RAISE EXCEPTION '%.% must reference a %, not %', TG_TABLE_NAME, TG_ARGV[0], TG_ARGV[1], coalesce(v_role::text, 'no user')
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER region_rbm_assignments_require_rbm
BEFORE INSERT OR UPDATE OF rbm_id ON public.region_rbm_assignments
FOR EACH ROW EXECUTE FUNCTION app_private.require_user_role('rbm_id', 'RBM');

CREATE TRIGGER zones_require_asm
BEFORE INSERT OR UPDATE OF asm_id ON public.zones
FOR EACH ROW EXECUTE FUNCTION app_private.require_user_role('asm_id', 'ASM');

CREATE FUNCTION app_private.users_guard_territory_role()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role AND (
    EXISTS (SELECT 1 FROM public.region_rbm_assignments AS r WHERE r.rbm_id = NEW.id)
    OR EXISTS (SELECT 1 FROM public.zones AS z WHERE z.asm_id = NEW.id)
  ) THEN
    RAISE EXCEPTION 'Reassign the Regions / Zones held by % before changing their role', NEW.id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER users_guard_territory_role
BEFORE UPDATE OF role ON public.users
FOR EACH ROW EXECUTE FUNCTION app_private.users_guard_territory_role();

REVOKE ALL ON FUNCTION app_private.require_user_role(), app_private.users_guard_territory_role() FROM PUBLIC;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 9. Territory scope helpers
-- -----------------------------------------------------------------------------
-- One row per state, Region, Zone, and Area the caller may see (parent ids filled for labels):
-- CEO everything; Senior Manager their states; RBM their Regions (incl. ungrouped Areas);
-- ASM their Zones; MR their actively assigned Areas.
CREATE FUNCTION app.my_territory()
RETURNS TABLE (state_id uuid, city_id uuid, zone_id uuid, area_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH me AS (
    SELECT app.current_user_id() AS uid, app.current_app_role() AS role
  ),
  units AS (
    SELECT s.id AS state_id, NULL::uuid AS city_id, NULL::uuid AS zone_id, NULL::uuid AS area_id
    FROM public.states AS s
    UNION ALL
    SELECT c.state_id, c.id, NULL, NULL
    FROM public.cities AS c
    UNION ALL
    SELECT c.state_id, c.id, z.id, NULL
    FROM public.zones AS z JOIN public.cities AS c ON c.id = z.city_id
    UNION ALL
    SELECT c.state_id, c.id, a.zone_id, a.id
    FROM public.areas AS a JOIN public.cities AS c ON c.id = a.city_id
  )
  SELECT u.state_id, u.city_id, u.zone_id, u.area_id
  FROM me
  CROSS JOIN units AS u
  JOIN public.states AS s ON s.id = u.state_id
  LEFT JOIN public.region_rbm_assignments AS r ON r.city_id = u.city_id
  LEFT JOIN public.zones AS z ON z.id = u.zone_id
  WHERE me.uid IS NOT NULL
    AND (
      me.role = 'CEO'
      OR s.senior_manager_user_id = me.uid
      OR r.rbm_id = me.uid
      OR z.asm_id = me.uid
      OR EXISTS (
        SELECT 1
        FROM public.area_assignments AS aa
        WHERE aa.area_id = u.area_id
          AND aa.mr_user_id = me.uid
          AND aa.unassigned_at IS NULL
      )
    )
$$;

-- Regions the caller manages (CEO all, Senior Manager their states', RBM their own): only those
-- callers get the Region-level row from my_territory. Zone / Area policies scope by city_id through
-- this, so a row the RBM just inserted is visible to its own RETURNING (an id-based check is not).
CREATE FUNCTION app.my_region_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.city_id FROM app.my_territory() AS t
  WHERE t.city_id IS NOT NULL AND t.zone_id IS NULL AND t.area_id IS NULL
$$;

CREATE FUNCTION app.my_area_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.area_id FROM app.my_territory() AS t WHERE t.area_id IS NOT NULL
$$;

-- Micro-Areas inside the caller's Areas: the scope doctors and chemists are filtered by.
CREATE FUNCTION app.my_micro_area_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.id FROM public.micro_areas AS m WHERE m.area_id IN (SELECT app.my_area_ids())
$$;

REVOKE ALL ON FUNCTION app.my_territory(), app.my_region_ids(), app.my_area_ids(), app.my_micro_area_ids()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_territory(), app.my_region_ids(), app.my_area_ids(), app.my_micro_area_ids()
  TO app_request, app_reporting;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 10. Policies (uid / role helpers wrapped in SELECT so they run once per query)
-- -----------------------------------------------------------------------------
CREATE POLICY states_request_select ON public.states FOR SELECT TO app_request
  USING (id IN (SELECT t.state_id FROM app.my_territory() AS t));

CREATE POLICY cities_request_select ON public.cities FOR SELECT TO app_request
  USING (id IN (SELECT t.city_id FROM app.my_territory() AS t));

-- Region <-> RBM: a Senior Manager assigns, reassigns, or releases Regions in their states,
-- only to RBMs in their own subtree.
CREATE POLICY owner_maintenance ON public.region_rbm_assignments TO postgres USING (true) WITH CHECK (true);
CREATE POLICY region_rbm_assignments_admin_all ON public.region_rbm_assignments TO app_admin
  USING (true) WITH CHECK (true);
CREATE POLICY region_rbm_assignments_reporting_select ON public.region_rbm_assignments FOR SELECT TO app_reporting
  USING ((SELECT app.current_app_role()) = 'CEO');
CREATE POLICY region_rbm_assignments_request_select ON public.region_rbm_assignments FOR SELECT TO app_request
  USING (city_id IN (SELECT t.city_id FROM app.my_territory() AS t));
CREATE POLICY region_rbm_assignments_sm_insert ON public.region_rbm_assignments FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'SENIOR_MANAGER'
    AND assigned_by = (SELECT app.current_user_id())
    AND city_id IN (SELECT t.city_id FROM app.my_territory() AS t)
    AND rbm_id IN (SELECT app.my_subtree_user_ids())
  );
CREATE POLICY region_rbm_assignments_sm_update ON public.region_rbm_assignments FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'SENIOR_MANAGER'
    AND city_id IN (SELECT t.city_id FROM app.my_territory() AS t)
  )
  WITH CHECK (
    (SELECT app.current_app_role()) = 'SENIOR_MANAGER'
    AND assigned_by = (SELECT app.current_user_id())
    AND city_id IN (SELECT t.city_id FROM app.my_territory() AS t)
    AND rbm_id IN (SELECT app.my_subtree_user_ids())
  );
CREATE POLICY region_rbm_assignments_sm_delete ON public.region_rbm_assignments FOR DELETE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'SENIOR_MANAGER'
    AND city_id IN (SELECT t.city_id FROM app.my_territory() AS t)
  );

-- Zones: the Region's RBM creates them and assigns (or clears) an ASM from their own subtree.
CREATE POLICY zones_request_select ON public.zones FOR SELECT TO app_request
  USING (
    city_id IN (SELECT app.my_region_ids())
    OR id IN (SELECT t.zone_id FROM app.my_territory() AS t)
  );
CREATE POLICY zones_rbm_insert ON public.zones FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'RBM'
    AND city_id IN (SELECT app.my_region_ids())
    AND (asm_id IS NULL OR asm_id IN (SELECT app.my_subtree_user_ids()))
  );
CREATE POLICY zones_rbm_update ON public.zones FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'RBM'
    AND city_id IN (SELECT app.my_region_ids())
  )
  WITH CHECK (
    (SELECT app.current_app_role()) = 'RBM'
    AND city_id IN (SELECT app.my_region_ids())
    AND (asm_id IS NULL OR asm_id IN (SELECT app.my_subtree_user_ids()))
  );

-- Areas: the Region's RBM creates them (in the tray or a Zone), moves them between Zones, or ungroups
-- them. The composite FK already pins zone_id to a Zone of the same Region.
CREATE POLICY areas_request_select ON public.areas FOR SELECT TO app_request
  USING (
    city_id IN (SELECT app.my_region_ids())
    OR id IN (SELECT app.my_area_ids())
  );
CREATE POLICY areas_rbm_insert ON public.areas FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'RBM'
    AND created_by = (SELECT app.current_user_id())
    AND city_id IN (SELECT app.my_region_ids())
  );
CREATE POLICY areas_rbm_update ON public.areas FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'RBM'
    AND city_id IN (SELECT app.my_region_ids())
  )
  WITH CHECK (
    (SELECT app.current_app_role()) = 'RBM'
    AND city_id IN (SELECT app.my_region_ids())
  );

-- Micro-Areas: the RBM adds blocks and re-points them to another of their Areas (an approved split).
CREATE POLICY micro_areas_request_select ON public.micro_areas FOR SELECT TO app_request
  USING (area_id IN (SELECT app.my_area_ids()));
CREATE POLICY micro_areas_rbm_insert ON public.micro_areas FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'RBM'
    AND created_by = (SELECT app.current_user_id())
    AND area_id IN (SELECT app.my_area_ids())
  );
CREATE POLICY micro_areas_rbm_update ON public.micro_areas FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'RBM'
    AND area_id IN (SELECT app.my_area_ids())
  )
  WITH CHECK (
    (SELECT app.current_app_role()) = 'RBM'
    AND area_id IN (SELECT app.my_area_ids())
  );

-- MR <-> Area allocation by the ASM who holds the Area's Zone.
CREATE POLICY assignments_request_select ON public.area_assignments FOR SELECT TO app_request
  USING (
    area_id IN (SELECT app.my_area_ids())
    OR mr_user_id IN (SELECT app.my_subtree_user_ids())
  );
CREATE POLICY assignments_asm_insert ON public.area_assignments FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'ASM'
    AND assigned_by = (SELECT app.current_user_id())
    AND unassigned_at IS NULL
    AND area_id IN (SELECT app.my_area_ids())
    AND mr_user_id IN (SELECT app.my_subtree_user_ids())
    AND mr_user_id <> (SELECT app.current_user_id())
  );
CREATE POLICY assignments_asm_unassign ON public.area_assignments FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'ASM'
    AND unassigned_at IS NULL
    AND area_id IN (SELECT app.my_area_ids())
  )
  WITH CHECK (unassigned_by = (SELECT app.current_user_id()));

CREATE POLICY split_requests_request_select ON public.territory_split_requests FOR SELECT TO app_request
  USING (
    requested_by = (SELECT app.current_user_id())
    OR source_area_id IN (SELECT app.my_area_ids())
  );
CREATE POLICY split_requests_insert ON public.territory_split_requests FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) IN ('ASM', 'RBM')
    AND requested_by = (SELECT app.current_user_id())
    AND status = 'PENDING'
    AND source_area_id IN (SELECT app.my_area_ids())
  );
CREATE POLICY split_requests_rbm_review ON public.territory_split_requests FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'RBM'
    AND status = 'PENDING'
    AND source_area_id IN (SELECT app.my_area_ids())
  )
  WITH CHECK (
    status IN ('APPROVED', 'REJECTED')
    AND reviewed_by = (SELECT app.current_user_id())
  );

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
  END LOOP;
END
$$;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 11. Grants (renamed tables and columns keep theirs; only new surface is granted here)
-- -----------------------------------------------------------------------------
GRANT SELECT, INSERT, DELETE ON public.region_rbm_assignments TO app_request;
GRANT UPDATE (rbm_id, assigned_by, assigned_at) ON public.region_rbm_assignments TO app_request;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.region_rbm_assignments TO app_admin;
GRANT SELECT (id, city_id, rbm_id, assigned_at) ON public.region_rbm_assignments TO app_reporting;

GRANT SELECT (city_id) ON public.areas TO app_import_matcher, app_reporting;
GRANT SELECT (name) ON public.micro_areas TO app_reporting;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 12. Reporting views (security_invoker: CEO-only policies still apply underneath)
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
  a.city_id,
  a.zone_id,
  a.id AS area_id,
  a.code AS area_code,
  mi.id AS micro_area_id,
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
LEFT JOIN public.micro_areas AS mi ON mi.id = coalesce(d.micro_area_id, c.micro_area_id)
LEFT JOIN public.areas AS a ON a.id = mi.area_id
WHERE v.deviation_status IS DISTINCT FROM 'INVALIDATED';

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
  mi.area_id,
  d.total_visit_count,
  d.created_at
FROM public.doctors AS d
LEFT JOIN public.micro_areas AS mi ON mi.id = d.micro_area_id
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
  mi.area_id,
  c.total_visit_count,
  c.created_at
FROM public.chemists AS c
LEFT JOIN public.micro_areas AS mi ON mi.id = c.micro_area_id;

-- One row per Area (zone columns NULL while ungrouped) plus one per empty Zone and per empty Region.
CREATE VIEW reporting.territory_structure WITH (security_invoker = true) AS
SELECT
  s.id AS state_id,
  s.name AS state_name,
  s.senior_manager_user_id,
  c.id AS city_id,
  c.name AS city_name,
  c.code AS city_code,
  r.rbm_id,
  u.zone_id,
  u.zone_name,
  u.asm_id,
  u.area_id,
  u.area_code,
  u.area_name,
  aa.mr_user_id AS assigned_mr_user_id
FROM public.states AS s
LEFT JOIN public.cities AS c ON c.state_id = s.id
LEFT JOIN public.region_rbm_assignments AS r ON r.city_id = c.id
LEFT JOIN LATERAL (
  SELECT z.id AS zone_id, z.name AS zone_name, z.asm_id, a.id AS area_id, a.code AS area_code, a.name AS area_name
  FROM public.areas AS a
  LEFT JOIN public.zones AS z ON z.id = a.zone_id
  WHERE a.city_id = c.id
  UNION ALL
  SELECT z.id, z.name, z.asm_id, NULL, NULL, NULL
  FROM public.zones AS z
  WHERE z.city_id = c.id AND NOT EXISTS (SELECT 1 FROM public.areas AS a WHERE a.zone_id = z.id)
) AS u ON true
LEFT JOIN public.area_assignments AS aa ON aa.area_id = u.area_id AND aa.unassigned_at IS NULL;

REVOKE ALL ON reporting.visit_outcomes, reporting.entity_directory, reporting.territory_structure FROM PUBLIC;
GRANT SELECT ON reporting.visit_outcomes, reporting.entity_directory, reporting.territory_structure TO app_reporting;

UPDATE app.reporting_views_allowlist
SET description = 'State > region > zone > area tree with owners, ungrouped areas, and the active MR.'
WHERE view_name = 'reporting.territory_structure';
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 13. Fail the migration if any invariant does not hold
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  v_bad text;
BEGIN
  IF to_regclass('public.sub_localities') IS NOT NULL OR to_regclass('public.micro_area_assignments') IS NOT NULL THEN
    RAISE EXCEPTION 'old territory tables still exist';
  END IF;
  IF to_regprocedure('app.my_sub_locality_ids()') IS NOT NULL THEN
    RAISE EXCEPTION 'app.my_sub_locality_ids() still exists';
  END IF;

  SELECT string_agg(c.relname || '.' || a.attname, ', ') INTO v_bad
  FROM pg_attribute AS a
  JOIN pg_class AS c ON c.oid = a.attrelid
  WHERE c.relnamespace IN ('public'::regnamespace, 'reporting'::regnamespace)
    AND c.relkind IN ('r', 'p', 'v')
    AND NOT a.attisdropped AND a.attnum > 0
    AND (
      a.attname ~ 'sub_localit'
      OR a.attname IN ('rbm_user_id', 'source_micro_area_id', 'new_micro_area_id', 'new_micro_area_name')
      OR (c.relname IN ('zones', 'territory_structure') AND a.attname = 'asm_user_id')
    );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'old territory columns remain: %', v_bad;
  END IF;

  FOREACH t IN ARRAY ARRAY['doctors', 'chemists'] LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_constraint AS con
      JOIN pg_attribute AS a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
      WHERE con.conrelid = format('public.%I', t)::regclass
        AND con.contype = 'f'
        AND con.confrelid = 'public.micro_areas'::regclass
        AND a.attname = 'micro_area_id' AND a.attnotnull
        AND cardinality(con.conkey) = 1
        AND con.confdeltype = 'r'
    ) THEN
      RAISE EXCEPTION '%.micro_area_id must be NOT NULL and reference micro_areas(id) ON DELETE RESTRICT', t;
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM pg_index AS i
      JOIN pg_attribute AS a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
      WHERE i.indrelid = format('public.%I', t)::regclass AND a.attname = 'micro_area_id'
    ) THEN
      RAISE EXCEPTION '%.micro_area_id has no leading index', t;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.micro_areas'::regclass AND contype = 'f'
      AND confrelid = 'public.areas'::regclass AND confdeltype = 'r'
  ) THEN
    RAISE EXCEPTION 'micro_areas.area_id must reference areas(id) ON DELETE RESTRICT';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.areas'::regclass AND conname = 'areas_zone_city_fk'
      AND confrelid = 'public.zones'::regclass AND confdeltype = 'n'
      AND cardinality(confdelsetcols) = 1
  ) THEN
    RAISE EXCEPTION 'areas_zone_city_fk must be ON DELETE SET NULL (zone_id)';
  END IF;

  IF (SELECT attnotnull FROM pg_attribute WHERE attrelid = 'public.areas'::regclass AND attname = 'zone_id')
     OR NOT (SELECT attnotnull FROM pg_attribute WHERE attrelid = 'public.areas'::regclass AND attname = 'city_id')
     OR (SELECT attnotnull FROM pg_attribute WHERE attrelid = 'public.zones'::regclass AND attname = 'asm_id') THEN
    RAISE EXCEPTION 'areas.zone_id and zones.asm_id must be nullable; areas.city_id NOT NULL';
  END IF;

  SELECT string_agg(c.relname, ', ') INTO v_bad
  FROM pg_class AS c
  WHERE c.relnamespace = 'public'::regnamespace
    AND c.relname IN ('states', 'cities', 'region_rbm_assignments', 'zones', 'areas', 'micro_areas',
                      'area_assignments', 'territory_split_requests', 'doctors', 'chemists')
    AND NOT (c.relrowsecurity AND c.relforcerowsecurity);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'RLS not enabled+forced: %', v_bad;
  END IF;

  SELECT string_agg(c.relname, ', ') INTO v_bad
  FROM pg_class AS c
  WHERE c.oid IN ('reporting.visit_outcomes'::regclass, 'reporting.entity_directory'::regclass,
                  'reporting.territory_structure'::regclass)
    AND NOT coalesce('security_invoker=true' = ANY (c.reloptions), false);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'Reporting views must be security_invoker: %', v_bad;
  END IF;

  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_bad
  FROM pg_proc AS p
  WHERE p.oid IN ('app.my_territory()'::regprocedure, 'app.my_region_ids()'::regprocedure,
                  'app.my_area_ids()'::regprocedure,
                  'app.my_micro_area_ids()'::regprocedure, 'app_private.require_user_role()'::regprocedure,
                  'app_private.users_guard_territory_role()'::regprocedure)
    AND (has_function_privilege('public', p.oid, 'EXECUTE')
         OR NOT coalesce(EXISTS (SELECT 1 FROM unnest(p.proconfig) AS cfg WHERE cfg LIKE 'search_path=%'), false));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'territory functions need a pinned search_path and no PUBLIC execute: %', v_bad;
  END IF;

  IF (
    SELECT count(*) FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('doctors', 'chemists')
      AND policyname ~ '_(request_select|request_insert|asm_update)$'
  ) <> 6 THEN
    RAISE EXCEPTION 'doctors/chemists request policies were not all recreated';
  END IF;

  IF (SELECT count(*) FROM public.users WHERE role = 'CEO') > 1 THEN
    RAISE EXCEPTION 'more than one CEO row';
  END IF;
END
$$;
