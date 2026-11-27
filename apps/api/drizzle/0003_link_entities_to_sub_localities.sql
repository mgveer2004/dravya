-- =============================================================================
-- Dravya 0003: doctors & chemists belong to a Sub-Locality, never directly to a Micro-Area.
--
-- Territory is derived as entity -> sub_localities.micro_area_id -> micro_areas, so when an
-- approved split (01 -> 01A / 01B) re-points a sub-locality, every doctor and chemist inside it
-- moves with it in the same UPDATE. ON DELETE RESTRICT: a sub-locality that still holds entities
-- can never be deleted out from under them.
-- =============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.doctors) OR EXISTS (SELECT 1 FROM public.chemists) THEN
    RAISE EXCEPTION '0003 requires empty doctors/chemists: existing rows have no sub_locality to map to';
  END IF;
END
$$;
--> statement-breakpoint

-- Dependents of doctors/chemists.micro_area_id must go before the column does.
DROP VIEW reporting.visit_outcomes;
DROP VIEW reporting.entity_directory;
DROP POLICY doctors_request_select ON public.doctors;
DROP POLICY doctors_request_insert ON public.doctors;
DROP POLICY doctors_asm_update ON public.doctors;
DROP POLICY chemists_request_select ON public.chemists;
DROP POLICY chemists_request_insert ON public.chemists;
DROP POLICY chemists_asm_update ON public.chemists;
--> statement-breakpoint

ALTER TABLE "chemists" DROP CONSTRAINT "chemists_micro_area_id_micro_areas_id_fk";
--> statement-breakpoint
ALTER TABLE "chemists" DROP CONSTRAINT "chemists_sub_locality_id_sub_localities_id_fk";
--> statement-breakpoint
ALTER TABLE "doctors" DROP CONSTRAINT "doctors_micro_area_id_micro_areas_id_fk";
--> statement-breakpoint
ALTER TABLE "doctors" DROP CONSTRAINT "doctors_sub_locality_id_sub_localities_id_fk";
--> statement-breakpoint
DROP INDEX "chemists_micro_area_status_idx";--> statement-breakpoint
DROP INDEX "doctors_micro_area_status_idx";--> statement-breakpoint
ALTER TABLE "chemists" ALTER COLUMN "sub_locality_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "doctors" ALTER COLUMN "sub_locality_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "chemists" ADD CONSTRAINT "chemists_sub_locality_id_sub_localities_id_fk" FOREIGN KEY ("sub_locality_id") REFERENCES "public"."sub_localities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doctors" ADD CONSTRAINT "doctors_sub_locality_id_sub_localities_id_fk" FOREIGN KEY ("sub_locality_id") REFERENCES "public"."sub_localities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chemists_sub_locality_status_idx" ON "chemists" USING btree ("sub_locality_id","status");--> statement-breakpoint
CREATE INDEX "doctors_sub_locality_status_idx" ON "doctors" USING btree ("sub_locality_id","status");--> statement-breakpoint
ALTER TABLE "chemists" DROP COLUMN "micro_area_id";--> statement-breakpoint
ALTER TABLE "doctors" DROP COLUMN "micro_area_id";--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- Territory helper: sub-localities inside the caller's Micro-Areas
-- -----------------------------------------------------------------------------
CREATE FUNCTION app.my_sub_locality_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT sl.id
  FROM public.sub_localities AS sl
  JOIN public.micro_areas AS ma ON ma.id = sl.micro_area_id
  WHERE ma.id IN (SELECT app.my_micro_area_ids())
$$;

REVOKE ALL ON FUNCTION app.my_sub_locality_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_sub_locality_ids() TO app_request, app_reporting;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- Doctors & chemists request policies, now scoped through sub_localities -> micro_areas
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['doctors', 'chemists'] LOOP
    EXECUTE format($p$
      CREATE POLICY %1$I ON public.%2$I FOR SELECT TO app_request
      USING (
        (status = 'ACTIVE' AND sub_locality_id IN (SELECT app.my_sub_locality_ids()))
        OR created_by IN (SELECT app.my_subtree_user_ids())
      )$p$, t || '_request_select', t);

    EXECUTE format($p$
      CREATE POLICY %1$I ON public.%2$I FOR INSERT TO app_request
      WITH CHECK (
        created_by = (SELECT app.current_user_id())
        AND total_visit_count = 0
        AND sub_locality_id IN (SELECT app.my_sub_locality_ids())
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
        AND sub_locality_id IN (SELECT app.my_sub_locality_ids())
      )
      WITH CHECK (
        (SELECT app.current_app_role()) = 'ASM'
        AND sub_locality_id IN (SELECT app.my_sub_locality_ids())
      )$p$, t || '_asm_update', t);
  END LOOP;
END
$$;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- Matcher & reporting now resolve an entity's Micro-Area through sub_localities
-- -----------------------------------------------------------------------------
GRANT SELECT (id, full_name, specialty, facility_type, sub_locality_id, status) ON public.doctors
  TO app_import_matcher;
GRANT SELECT (id, name, linked_doctor_id, sub_locality_id, status) ON public.chemists TO app_import_matcher;
GRANT SELECT (id, micro_area_id) ON public.sub_localities TO app_import_matcher;
CREATE POLICY sub_localities_matcher_select ON public.sub_localities FOR SELECT TO app_import_matcher
  USING (true);

GRANT SELECT (sub_locality_id) ON public.doctors, public.chemists TO app_reporting;
GRANT SELECT (id, micro_area_id) ON public.sub_localities TO app_reporting;
CREATE POLICY sub_localities_reporting_select ON public.sub_localities FOR SELECT TO app_reporting
  USING ((SELECT app.current_app_role()) = 'CEO');
--> statement-breakpoint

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
LEFT JOIN public.sub_localities AS sl ON sl.id = coalesce(d.sub_locality_id, c.sub_locality_id)
LEFT JOIN public.micro_areas AS ma ON ma.id = sl.micro_area_id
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
  d.sub_locality_id,
  sl.micro_area_id,
  d.total_visit_count,
  d.created_at
FROM public.doctors AS d
LEFT JOIN public.sub_localities AS sl ON sl.id = d.sub_locality_id
UNION ALL
SELECT
  'CHEMIST'::public.target_type,
  c.id,
  c.name,
  NULL,
  NULL,
  NULL,
  c.status,
  c.sub_locality_id,
  sl.micro_area_id,
  c.total_visit_count,
  c.created_at
FROM public.chemists AS c
LEFT JOIN public.sub_localities AS sl ON sl.id = c.sub_locality_id;

REVOKE ALL ON reporting.visit_outcomes, reporting.entity_directory FROM PUBLIC;
GRANT SELECT ON reporting.visit_outcomes, reporting.entity_directory TO app_reporting;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- Fail the migration if any invariant does not hold
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  v_bad text;
BEGIN
  FOREACH t IN ARRAY ARRAY['doctors', 'chemists'] LOOP
    IF EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = format('public.%I', t)::regclass AND attname = 'micro_area_id' AND NOT attisdropped
    ) THEN
      RAISE EXCEPTION '%.micro_area_id still exists', t;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = format('public.%I', t)::regclass AND attname = 'sub_locality_id' AND attnotnull
    ) THEN
      RAISE EXCEPTION '%.sub_locality_id must be NOT NULL', t;
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_constraint AS con
      JOIN pg_attribute AS a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
      WHERE con.conrelid = format('public.%I', t)::regclass
        AND con.contype = 'f'
        AND con.confrelid = 'public.sub_localities'::regclass
        AND a.attname = 'sub_locality_id'
        AND cardinality(con.conkey) = 1
        AND con.confdeltype = 'r'
    ) THEN
      RAISE EXCEPTION '%.sub_locality_id must reference sub_localities(id) ON DELETE RESTRICT', t;
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_index AS i
      JOIN pg_attribute AS a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
      WHERE i.indrelid = format('public.%I', t)::regclass AND a.attname = 'sub_locality_id'
    ) THEN
      RAISE EXCEPTION '%.sub_locality_id has no leading index', t;
    END IF;

    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = format('public.%I', t)::regclass AND confrelid = 'public.micro_areas'::regclass
    ) THEN
      RAISE EXCEPTION '% still references micro_areas directly', t;
    END IF;
  END LOOP;

  SELECT string_agg(c.relname, ', ') INTO v_bad
  FROM pg_class AS c
  WHERE c.oid IN ('public.doctors'::regclass, 'public.chemists'::regclass, 'public.sub_localities'::regclass)
    AND NOT (c.relrowsecurity AND c.relforcerowsecurity);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'RLS not enabled+forced: %', v_bad;
  END IF;

  SELECT string_agg(c.relname, ', ') INTO v_bad
  FROM pg_class AS c
  WHERE c.oid IN ('reporting.visit_outcomes'::regclass, 'reporting.entity_directory'::regclass)
    AND NOT coalesce('security_invoker=true' = ANY (c.reloptions), false);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'Reporting views must be security_invoker: %', v_bad;
  END IF;

  IF (
    SELECT count(*) FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('doctors', 'chemists')
      AND policyname ~ '_(request_select|request_insert|asm_update)$'
  ) <> 6 THEN
    RAISE EXCEPTION 'doctors/chemists request policies were not all recreated';
  END IF;
END
$$;
