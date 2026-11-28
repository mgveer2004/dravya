-- =============================================================================
-- Dravya 0008: row-level security + grants for the Step 3A territory API.
--
-- The API runs every territory write as app_request through withSession (never app_admin), so each
-- actor's powers must exist as RLS policies. Who may do what:
--
--   CEO / Senior Manager  assign Regions to RBMs (SM: their states; CEO: any), create the starter Zone,
--                         clear a Zone's ASM when a Region changes hands, create / rename / delete
--                         master Areas (Region scope via app.my_region_ids())
--   RBM                   already creates / renames Zones and moves Areas (0006); now also deletes Zones
--   ASM                   create / rename / delete Micro-Areas inside Areas of their own Zones
--
-- Policies are permissive and OR together, so the 0006 RBM policies (needed to approve splits) stay.
-- The route layer is stricter than these policies (direct reports only, role checks, 409 guards).
-- =============================================================================

-- Region <-> RBM: the CEO manages any Region (the Senior Manager policies came with 0006).
CREATE POLICY region_rbm_assignments_ceo_insert ON public.region_rbm_assignments FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'CEO'
    AND assigned_by = (SELECT app.current_user_id())
  );
CREATE POLICY region_rbm_assignments_ceo_update ON public.region_rbm_assignments FOR UPDATE TO app_request
  USING ((SELECT app.current_app_role()) = 'CEO')
  WITH CHECK (
    (SELECT app.current_app_role()) = 'CEO'
    AND assigned_by = (SELECT app.current_user_id())
  );
CREATE POLICY region_rbm_assignments_ceo_delete ON public.region_rbm_assignments FOR DELETE TO app_request
  USING ((SELECT app.current_app_role()) = 'CEO');
--> statement-breakpoint

-- Zones: CEO / Senior Manager may only create an unassigned starter Zone and clear a Zone's ASM
-- (when the Region changes RBM); choosing an ASM stays with the Region's RBM.
CREATE POLICY zones_manager_insert ON public.zones FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) IN ('CEO', 'SENIOR_MANAGER')
    AND city_id IN (SELECT app.my_region_ids())
    AND asm_id IS NULL
  );
CREATE POLICY zones_manager_update ON public.zones FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) IN ('CEO', 'SENIOR_MANAGER')
    AND city_id IN (SELECT app.my_region_ids())
  )
  WITH CHECK (
    (SELECT app.current_app_role()) IN ('CEO', 'SENIOR_MANAGER')
    AND city_id IN (SELECT app.my_region_ids())
    AND asm_id IS NULL
  );

-- Deleting a Zone returns its Areas to the Region tray (areas_zone_city_fk) and ends their MR
-- assignments (0007 triggers).
GRANT DELETE ON public.zones TO app_request;
CREATE POLICY zones_rbm_delete ON public.zones FOR DELETE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'RBM'
    AND city_id IN (SELECT app.my_region_ids())
  );
--> statement-breakpoint

-- Master Areas: created, renamed, and deleted by the CEO / Senior Manager of the Region.
GRANT DELETE ON public.areas TO app_request;
CREATE POLICY areas_manager_insert ON public.areas FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) IN ('CEO', 'SENIOR_MANAGER')
    AND created_by = (SELECT app.current_user_id())
    AND city_id IN (SELECT app.my_region_ids())
  );
CREATE POLICY areas_manager_update ON public.areas FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) IN ('CEO', 'SENIOR_MANAGER')
    AND city_id IN (SELECT app.my_region_ids())
  )
  WITH CHECK (
    (SELECT app.current_app_role()) IN ('CEO', 'SENIOR_MANAGER')
    AND city_id IN (SELECT app.my_region_ids())
  );
CREATE POLICY areas_manager_delete ON public.areas FOR DELETE TO app_request
  USING (
    (SELECT app.current_app_role()) IN ('CEO', 'SENIOR_MANAGER')
    AND city_id IN (SELECT app.my_region_ids())
  );
--> statement-breakpoint

-- Micro-Areas: the ASM who holds the Area's Zone maintains the blocks inside it.
GRANT DELETE ON public.micro_areas TO app_request;
CREATE POLICY micro_areas_asm_insert ON public.micro_areas FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'ASM'
    AND created_by = (SELECT app.current_user_id())
    AND area_id IN (SELECT app.my_area_ids())
  );
CREATE POLICY micro_areas_asm_update ON public.micro_areas FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'ASM'
    AND area_id IN (SELECT app.my_area_ids())
  )
  WITH CHECK (
    (SELECT app.current_app_role()) = 'ASM'
    AND area_id IN (SELECT app.my_area_ids())
  );
CREATE POLICY micro_areas_asm_delete ON public.micro_areas FOR DELETE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'ASM'
    AND area_id IN (SELECT app.my_area_ids())
  );
--> statement-breakpoint

DO $$
DECLARE
  v_missing text;
BEGIN
  SELECT string_agg(p.name, ', ') INTO v_missing
  FROM unnest(ARRAY[
    'region_rbm_assignments_ceo_insert', 'region_rbm_assignments_ceo_update', 'region_rbm_assignments_ceo_delete',
    'zones_manager_insert', 'zones_manager_update', 'zones_rbm_delete',
    'areas_manager_insert', 'areas_manager_update', 'areas_manager_delete',
    'micro_areas_asm_insert', 'micro_areas_asm_update', 'micro_areas_asm_delete'
  ]) AS p(name)
  WHERE NOT EXISTS (SELECT 1 FROM pg_policies AS pp WHERE pp.schemaname = 'public' AND pp.policyname = p.name);
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'territory API policies missing: %', v_missing;
  END IF;

  -- The new DELETE grants must be exactly these three tables, still behind forced RLS.
  IF EXISTS (
    SELECT 1 FROM pg_class AS c
    WHERE c.oid IN ('public.zones'::regclass, 'public.areas'::regclass, 'public.micro_areas'::regclass)
      AND NOT (c.relrowsecurity AND c.relforcerowsecurity)
  ) THEN
    RAISE EXCEPTION 'zones / areas / micro_areas must keep forced RLS';
  END IF;
  IF has_table_privilege('app_request', 'public.doctors', 'DELETE')
     OR has_table_privilege('app_request', 'public.chemists', 'DELETE')
     OR has_table_privilege('app_request', 'public.area_assignments', 'DELETE') THEN
    RAISE EXCEPTION 'app_request must never delete doctors, chemists, or MR assignment history';
  END IF;
END
$$;

--> statement-breakpoint

-- Code allocation must see EVERY Area of a Region (an ASM's RLS only shows their own Zones, so a split
-- proposal could otherwise reuse a prefix or suffix held by an Area in the tray or another Zone). This
-- exposes only id / name / code columns of Areas in Regions the caller already belongs to.
CREATE FUNCTION app.region_area_directory(p_city_id uuid)
RETURNS TABLE (id uuid, name text, code text, area_code text, sequence_number smallint, split_suffix text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.id, a.name, a.code, a.area_code, a.sequence_number, a.split_suffix
  FROM public.areas AS a
  WHERE a.city_id = p_city_id
    AND p_city_id IN (SELECT t.city_id FROM app.my_territory() AS t WHERE t.city_id IS NOT NULL)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.region_area_directory(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.region_area_directory(uuid) TO app_request;
