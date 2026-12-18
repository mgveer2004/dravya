-- =============================================================================
-- Dravya 0024: territory-safe visit recaps for an Area handover.
--
-- When an ASM moves an Area to another MR, the new MR must see what was said and
-- left at each doctor / chemist before them. The raw RLS on visits,
-- doctor_visit_logs, doctor_visit_answers and chemist_visit_audits stays exactly
-- as it is (subtree-scoped by MR); cross-MR history is reachable ONLY through the
-- two read-only SECURITY DEFINER functions below:
--
--   app.get_doctor_visit_recaps(p_doctor_id, p_limit = 8)
--   app.get_chemist_visit_recaps(p_chemist_id, p_limit = 8)
--
--   * Scope: the doctor / chemist must pass the same predicate as
--     doctors_request_select / chemists_request_select (0010), i.e. the read
--     scope of GET /api/doctors/:id and GET /api/chemists/:id (CEO company-wide,
--     Senior Manager their states, RBM / ASM their Regions / Zones, MR only Areas
--     currently assigned to them). Otherwise zero rows.
--   * p_limit is clamped to 1..8; newest first by visits.occurred_at.
--   * Column whitelist: Part 1 Core Block / Did Not Meet fields of the doctor log,
--     shelf stock and linked-doctor prescription checks of the chemist audit, and
--     who visited. Never V1-V9 answers, conflict codes, quarantine reasons, Q,
--     GPS / sniper / watermark fixes, deviation internals or reliability signals.
--   * Excluded: INVALIDATED ad-hoc visits, any form flagged MOCK_GPS_DETECTED, and
--     quarantined MET forms. A Did Not Meet form stays unless it is mock GPS.
--     A legacy visit with no Step 4.5 form carries no mock-GPS flag to check.
--
-- No new table, no change to any app_request table policy or grant.
-- =============================================================================

-- Owner maintenance (see 0001): definer code runs as the owner, which forced RLS also binds.
DROP POLICY IF EXISTS owner_maintenance ON public.products;--> statement-breakpoint
CREATE POLICY owner_maintenance ON public.products TO postgres USING (true) WITH CHECK (true);--> statement-breakpoint
DROP POLICY IF EXISTS owner_maintenance ON public.chemist_visit_audits;--> statement-breakpoint
CREATE POLICY owner_maintenance ON public.chemist_visit_audits TO postgres USING (true) WITH CHECK (true);--> statement-breakpoint
DROP POLICY IF EXISTS owner_maintenance ON public.chemist_shelf_stocks;--> statement-breakpoint
CREATE POLICY owner_maintenance ON public.chemist_shelf_stocks TO postgres USING (true) WITH CHECK (true);--> statement-breakpoint
DROP POLICY IF EXISTS owner_maintenance ON public.chemist_doctor_rcpa;--> statement-breakpoint
CREATE POLICY owner_maintenance ON public.chemist_doctor_rcpa TO postgres USING (true) WITH CHECK (true);--> statement-breakpoint

-- The doctors_request_select / chemists_request_select predicate (0010) for one entity row.
CREATE FUNCTION app_private.recap_entity_visible(p_status text, p_micro_area_id uuid, p_created_by uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(
    (p_status IN ('ACTIVE', 'INACTIVE') AND p_micro_area_id IN (SELECT app.my_micro_area_ids()))
    OR (
      p_created_by IN (SELECT app.my_subtree_user_ids())
      AND (
        app.current_app_role() IS DISTINCT FROM 'MR'
        OR p_micro_area_id IN (SELECT app.my_micro_area_ids())
      )
    ),
    false
  )
$$;
--> statement-breakpoint

CREATE FUNCTION app.get_doctor_visit_recaps(p_doctor_id uuid, p_limit integer DEFAULT 8)
RETURNS TABLE (
  visit_id uuid,
  visit_log_id uuid,
  occurred_at timestamptz,
  outcome text,
  visit_status text,
  dnm_reason_code text,
  dnm_reason text,
  time_spent text,
  doctor_action integer,
  products_discussed jsonb,
  samples jsonb,
  pob_amount_inr integer,
  next_step text,
  private_note text,
  mr_user_id uuid,
  mr_name text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT v.id,
         l.id,
         v.occurred_at,
         CASE WHEN v.status::text = 'DID_NOT_MEET' THEN 'DID_NOT_MEET' ELSE 'MET' END,
         v.status::text,
         l.did_not_meet_reason_code,
         CASE WHEN l.did_not_meet_reason_code IS NOT NULL THEN l.did_not_meet_note ELSE v.did_not_meet_reason END,
         l.time_spent,
         l.evidence_ladder,
         coalesce((
           SELECT jsonb_agg(p.name ORDER BY e.ord)
           FROM jsonb_array_elements_text(l.products_detailed_ids) WITH ORDINALITY AS e(product_id, ord)
           JOIN public.products AS p ON p.id::text = e.product_id
         ), '[]'::jsonb),
         coalesce((
           SELECT jsonb_agg(jsonb_build_object('product_id', p.id, 'product_name', p.name, 'units', (e.item ->> 'units')::int) ORDER BY e.ord)
           FROM jsonb_array_elements(l.samples_given) WITH ORDINALITY AS e(item, ord)
           JOIN public.products AS p ON p.id::text = e.item ->> 'productId'
         ), '[]'::jsonb),
         l.dispensing_pob_amount_inr,
         l.next_step_agreed,
         l.private_note,
         v.mr_user_id,
         u.full_name
  FROM public.doctors AS d
  JOIN public.visits AS v ON v.doctor_id = d.id
  JOIN public.users AS u ON u.id = v.mr_user_id
  LEFT JOIN LATERAL (
    SELECT x.id, x.did_not_meet_reason_code, x.did_not_meet_note, x.time_spent, x.evidence_ladder,
           x.products_detailed_ids, x.samples_given, x.dispensing_pob_amount_inr, x.next_step_agreed,
           x.private_note, x.is_quarantined, x.quarantine_reasons
    FROM public.doctor_visit_logs AS x
    WHERE x.route_target_id = v.route_stop_target_id AND x.doctor_id = d.id
    ORDER BY x.created_at DESC, x.id DESC
    LIMIT 1
  ) AS l ON true
  WHERE d.id = p_doctor_id
    AND app_private.recap_entity_visible(d.status::text, d.micro_area_id, d.created_by)
    AND v.status::text IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK', 'DID_NOT_MEET')
    AND v.deviation_status IS DISTINCT FROM 'INVALIDATED'
    AND (l.id IS NULL OR NOT (l.quarantine_reasons ? 'MOCK_GPS_DETECTED'))
    AND (l.id IS NULL OR v.status::text = 'DID_NOT_MEET' OR NOT l.is_quarantined)
  ORDER BY v.occurred_at DESC, v.id DESC
  LIMIT least(greatest(coalesce(p_limit, 8), 1), 8)
$$;
--> statement-breakpoint

CREATE FUNCTION app.get_chemist_visit_recaps(p_chemist_id uuid, p_limit integer DEFAULT 8)
RETURNS TABLE (
  visit_id uuid,
  audit_id uuid,
  occurred_at timestamptz,
  outcome text,
  visit_status text,
  dnm_reason_code text,
  dnm_reason text,
  shelf_stocks jsonb,
  rcpa jsonb,
  mr_user_id uuid,
  mr_name text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT v.id,
         a.id,
         v.occurred_at,
         CASE WHEN v.status::text = 'DID_NOT_MEET' THEN 'DID_NOT_MEET' ELSE 'MET' END,
         v.status::text,
         a.did_not_meet_reason_code,
         CASE WHEN a.did_not_meet_reason_code IS NOT NULL THEN a.did_not_meet_note ELSE v.did_not_meet_reason END,
         coalesce((
           SELECT jsonb_agg(jsonb_build_object('product_name', p.name, 'status', s.status, 'shelf_units', s.shelf_units) ORDER BY p.name, p.id)
           FROM public.chemist_shelf_stocks AS s
           JOIN public.products AS p ON p.id = s.product_id
           WHERE s.chemist_audit_id = a.id
         ), '[]'::jsonb),
         -- A linked doctor outside the caller's read scope is reported without a name.
         coalesce((
           SELECT jsonb_agg(jsonb_build_object(
                    'doctor_name', CASE WHEN app_private.recap_entity_visible(rd.status::text, rd.micro_area_id, rd.created_by) THEN rd.full_name END,
                    'writes_dravya', r.writes_dravya)
                  ORDER BY rd.full_name, r.doctor_id)
           FROM public.chemist_doctor_rcpa AS r
           JOIN public.doctors AS rd ON rd.id = r.doctor_id
           WHERE r.chemist_audit_id = a.id
         ), '[]'::jsonb),
         v.mr_user_id,
         u.full_name
  FROM public.chemists AS c
  JOIN public.visits AS v ON v.chemist_id = c.id
  JOIN public.users AS u ON u.id = v.mr_user_id
  LEFT JOIN LATERAL (
    SELECT x.id, x.did_not_meet_reason_code, x.did_not_meet_note, x.is_quarantined, x.quarantine_reasons
    FROM public.chemist_visit_audits AS x
    WHERE x.route_target_id = v.route_stop_target_id AND x.chemist_id = c.id
    ORDER BY x.created_at DESC, x.id DESC
    LIMIT 1
  ) AS a ON true
  WHERE c.id = p_chemist_id
    AND app_private.recap_entity_visible(c.status::text, c.micro_area_id, c.created_by)
    AND v.status::text IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK', 'DID_NOT_MEET')
    AND v.deviation_status IS DISTINCT FROM 'INVALIDATED'
    AND (a.id IS NULL OR NOT (a.quarantine_reasons ? 'MOCK_GPS_DETECTED'))
    AND (a.id IS NULL OR v.status::text = 'DID_NOT_MEET' OR NOT a.is_quarantined)
  ORDER BY v.occurred_at DESC, v.id DESC
  LIMIT least(greatest(coalesce(p_limit, 8), 1), 8)
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.recap_entity_visible(text, uuid, uuid),
  app.get_doctor_visit_recaps(uuid, integer),
  app.get_chemist_visit_recaps(uuid, integer)
FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_doctor_visit_recaps(uuid, integer), app.get_chemist_visit_recaps(uuid, integer) TO app_request;--> statement-breakpoint

DO $$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(p.proname, ', ') INTO v_bad
  FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE ((n.nspname = 'app' AND p.proname IN ('get_doctor_visit_recaps', 'get_chemist_visit_recaps') AND NOT p.prosecdef)
         OR (n.nspname = 'app_private' AND p.proname = 'recap_entity_visible' AND p.prosecdef))
     OR (n.nspname IN ('app', 'app_private') AND p.proname IN ('get_doctor_visit_recaps', 'get_chemist_visit_recaps', 'recap_entity_visible')
         AND (has_function_privilege('public', p.oid, 'EXECUTE')
              OR NOT coalesce(p.proconfig::text LIKE '%search_path=%', false)
              OR p.provolatile <> 's'));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'visit recap function hygiene (definer / invoker, pinned search_path, STABLE, no PUBLIC execute): %', v_bad;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class AS c
    WHERE c.oid IN ('public.visits'::regclass, 'public.doctor_visit_logs'::regclass, 'public.doctor_visit_answers'::regclass,
                    'public.chemist_visit_audits'::regclass)
      AND NOT (c.relrowsecurity AND c.relforcerowsecurity)
  ) THEN
    RAISE EXCEPTION 'visit tables must keep forced RLS';
  END IF;
END
$$;
