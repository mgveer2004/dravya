-- =============================================================================
-- Dravya 0026: MR data integrity fixes and missing indexes. No new table.
--
--   1. Nine indexes for keyset listings and unindexed foreign keys.
--   2. doctor_visit_answers_mr_flag (0018): an MR may flag only their own answers. Reading another MR's answers
--      in the same territory (contradiction history) is unchanged.
--   3. Doctor stage on quarantine: a log that turns quarantined rolls doctors.completed_visit_stage back to the
--      stage before it (anchored on the log's own stage, so a doctor seeded at a stage without logs never falls
--      to 0), unless another clean MET log already covers that stage. A clean MET log advances the stage and
--      carries it up over clean MET logs already on record at the following stages. Replaces 0020's MAX() rebuild.
--   4. Ad-hoc visit decided REJECTED / INVALIDATED: the target's doctor form, its answers and the chemist audit
--      are quarantined (AD_HOC_REJECTED / AD_HOC_INVALIDATED; zero R penalty). 0011's visits_reject_invalidates_form
--      is left as it is.
--   5. 23:30 IST auto-close (0022) diverts only PLANNED targets and rolls each stop up like the API does
--      (refreshStops): open -> ARRIVED, anything worked -> COMPLETED, MR diversions only -> MR_DIVERTED, else
--      EOD_AUTO_DIVERT. One-time repair of targets the old job overwrote.
--   6. Visit recaps (0024) exclude REJECTED ad-hoc visits; the chemist recap returns pob_amount_inr.
--   7. Self-check.
--
-- Plain CREATE INDEX: the migrator runs every file inside one transaction.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Indexes
-- -----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS visits_route_plan_occurred_idx ON public.visits (route_plan_id, occurred_at, id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS doctors_micro_area_created_idx ON public.doctors (micro_area_id, created_at DESC, id DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS chemists_micro_area_created_idx ON public.chemists (micro_area_id, created_at DESC, id DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS doctors_created_id_idx ON public.doctors (created_at DESC, id DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS chemists_created_id_idx ON public.chemists (created_at DESC, id DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS doctor_visit_logs_route_target_idx ON public.doctor_visit_logs (route_target_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS chemist_visit_audits_route_target_idx ON public.chemist_visit_audits (route_target_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS chemist_visit_audits_route_plan_idx ON public.chemist_visit_audits (route_plan_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS field_alerts_route_stop_target_idx ON public.field_alerts (route_stop_target_id);--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 2. An MR flags only their own answers
-- -----------------------------------------------------------------------------
ALTER POLICY doctor_visit_answers_mr_flag ON public.doctor_visit_answers
  USING (
    (SELECT app.current_app_role()) = 'MR'
    AND mr_id = (SELECT app.current_user_id())
    AND doctor_id IN (SELECT d.id FROM public.doctors AS d WHERE d.micro_area_id IN (SELECT app.my_micro_area_ids()))
  )
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND mr_id = (SELECT app.current_user_id())
    AND doctor_id IN (SELECT d.id FROM public.doctors AS d WHERE d.micro_area_id IN (SELECT app.my_micro_area_ids()))
  );--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 3. Doctor stage: anchored rollback on quarantine, contiguous advance on a clean MET log
-- -----------------------------------------------------------------------------
-- WHEN on the row values, not UPDATE OF is_quarantined: 0020's BEFORE trigger quarantines an ASM_DISPUTED log
-- inside an UPDATE that only names asm_* columns.
CREATE OR REPLACE FUNCTION app_private.doctor_visit_logs_quarantine_rollback()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.outcome = 'MET'
     AND NEW.visit_stage <= 9
     AND NEW.visit9_agrees_profile IS DISTINCT FROM false
     AND NOT EXISTS (
       SELECT 1
       FROM public.doctor_visit_logs AS l
       WHERE l.doctor_id = NEW.doctor_id
         AND l.visit_stage = NEW.visit_stage
         AND l.id <> NEW.id
         AND l.outcome = 'MET'
         AND NOT l.is_quarantined
         AND l.visit9_agrees_profile IS DISTINCT FROM false
     ) THEN
    UPDATE public.doctors
    SET completed_visit_stage = NEW.visit_stage - 1
    WHERE id = NEW.doctor_id AND completed_visit_stage >= NEW.visit_stage;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.doctor_visit_logs_quarantine_rollback() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER IF EXISTS doctor_visit_logs_quarantine_rollback ON public.doctor_visit_logs;--> statement-breakpoint
CREATE TRIGGER doctor_visit_logs_quarantine_rollback AFTER UPDATE ON public.doctor_visit_logs
FOR EACH ROW WHEN (NOT OLD.is_quarantined AND NEW.is_quarantined)
EXECUTE FUNCTION app_private.doctor_visit_logs_quarantine_rollback();--> statement-breakpoint

-- The stage rollback of a disputed log now lives in doctor_visit_logs_quarantine_rollback.
CREATE OR REPLACE FUNCTION app_private.doctor_visit_logs_asm_outcome()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.asm_verified_status = 'ASM_DISPUTED' THEN
    UPDATE public.doctor_visit_answers
    SET is_quarantined = true, quality_multiplier_q = 0
    WHERE visit_log_id = NEW.id AND (NOT is_quarantined OR quality_multiplier_q > 0);
  ELSIF NEW.asm_verified_status = 'ASM_AWAY_CONFIRMED' THEN
    INSERT INTO public.rbm_integrity_alerts
      (alert_type, visit_log_id, asm_user_id, mr_user_id, doctor_id, asm_distance_m, radius_limit_m, details_json)
    VALUES (
      'ASM_AWAY_JOINT_CONFIRM', NEW.id, NEW.asm_verified_by, NEW.mr_id, NEW.doctor_id, NEW.asm_distance_m,
      NEW.asm_radius_limit_m,
      jsonb_build_object(
        'route_plan_id', NEW.route_plan_id,
        'visit_stage', NEW.visit_stage,
        'form_submitted_at', NEW.form_submitted_at,
        'asm_verified_at', NEW.asm_verified_at
      )
    )
    ON CONFLICT (visit_log_id, alert_type) DO NOTHING;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.doctor_visit_logs_asm_outcome() FROM PUBLIC;--> statement-breakpoint

-- app_request holds no UPDATE on doctors.completed_visit_stage: only this definer advances it, and only upwards.
CREATE OR REPLACE FUNCTION app_private.doctor_visit_logs_advance_stage()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_stage integer := NEW.visit_stage;
BEGIN
  IF NEW.outcome = 'MET'
     AND NEW.visit_stage <= 9
     AND NOT NEW.is_quarantined
     AND NEW.visit9_agrees_profile IS DISTINCT FROM false THEN
    WHILE v_stage < 9 AND EXISTS (
      SELECT 1
      FROM public.doctor_visit_logs AS l
      WHERE l.doctor_id = NEW.doctor_id
        AND l.visit_stage = v_stage + 1
        AND l.outcome = 'MET'
        AND NOT l.is_quarantined
        AND l.visit9_agrees_profile IS DISTINCT FROM false
    ) LOOP
      v_stage := v_stage + 1;
    END LOOP;

    UPDATE public.doctors
    SET completed_visit_stage = v_stage
    WHERE id = NEW.doctor_id AND completed_visit_stage < v_stage;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.doctor_visit_logs_advance_stage() FROM PUBLIC;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 4. A REJECTED / INVALIDATED ad-hoc visit quarantines the target's forms
-- -----------------------------------------------------------------------------
-- Quarantining the doctor log fires doctor_visit_logs_quarantine_rollback. The reason codes are not in any R
-- penalty list (scoring-engine readMrSignals); the quarantine only removes the visit from scoring and history.
CREATE OR REPLACE FUNCTION app_private.visits_deviation_quarantine_forms()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_reason text := CASE WHEN NEW.deviation_status::text = 'REJECTED' THEN 'AD_HOC_REJECTED' ELSE 'AD_HOC_INVALIDATED' END;
BEGIN
  UPDATE public.doctor_visit_answers AS x
  SET is_quarantined = true,
      quality_multiplier_q = 0,
      conflict_codes = CASE WHEN x.conflict_codes ? v_reason THEN x.conflict_codes
                            ELSE x.conflict_codes || jsonb_build_array(v_reason) END
  FROM public.doctor_visit_logs AS l
  WHERE l.route_target_id = NEW.route_stop_target_id
    AND x.visit_log_id = l.id
    AND (NOT x.is_quarantined OR x.quality_multiplier_q > 0 OR NOT (x.conflict_codes ? v_reason));

  UPDATE public.doctor_visit_logs AS l
  SET is_quarantined = true,
      quality_multiplier_q = 0,
      quarantine_reasons = CASE WHEN l.quarantine_reasons ? v_reason THEN l.quarantine_reasons
                                ELSE l.quarantine_reasons || jsonb_build_array(v_reason) END
  WHERE l.route_target_id = NEW.route_stop_target_id
    AND (NOT l.is_quarantined OR l.quality_multiplier_q > 0 OR NOT (l.quarantine_reasons ? v_reason));

  UPDATE public.chemist_visit_audits AS a
  SET is_quarantined = true,
      quality_multiplier_q = 0,
      quarantine_reasons = CASE WHEN a.quarantine_reasons ? v_reason THEN a.quarantine_reasons
                                ELSE a.quarantine_reasons || jsonb_build_array(v_reason) END
  WHERE a.route_target_id = NEW.route_stop_target_id
    AND (NOT a.is_quarantined OR a.quality_multiplier_q > 0 OR NOT (a.quarantine_reasons ? v_reason));

  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.visits_deviation_quarantine_forms() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER IF EXISTS visits_deviation_quarantine_forms ON public.visits;--> statement-breakpoint
CREATE TRIGGER visits_deviation_quarantine_forms
AFTER UPDATE OF deviation_status ON public.visits
FOR EACH ROW
WHEN (OLD.deviation_status = 'UNAPPROVED_DEVIATION' AND NEW.deviation_status IN ('REJECTED', 'INVALIDATED'))
EXECUTE FUNCTION app_private.visits_deviation_quarantine_forms();--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 5. 23:30 IST auto-close keeps worked targets; stops roll up like refreshStops (field-common.ts)
-- -----------------------------------------------------------------------------
-- Same signature and return type as 0022, so its grants (app_admin EXECUTE, no PUBLIC) stay in place. The
-- targets are diverted before the stops roll up: one statement's CTEs cannot see each other's writes.
CREATE OR REPLACE FUNCTION app_private.auto_close_eod_routes(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_now timestamptz := coalesce(p_now, now());
  v_today_ist date := (v_now AT TIME ZONE 'Asia/Kolkata')::date;
  v_cutoff timestamptz := (v_today_ist + time '23:30') AT TIME ZONE 'Asia/Kolkata';
  v_plan_ids uuid[];
BEGIN
  -- Only plans the MR actually started and never ended; route_ended_at IS NULL makes a second call a no-op.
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
  )
  SELECT coalesce(array_agg(id), ARRAY[]::uuid[]) INTO v_plan_ids FROM closed_plans;

  IF cardinality(v_plan_ids) = 0 THEN
    RETURN 0;
  END IF;

  UPDATE public.route_stop_targets AS t
  SET status = 'EOD_AUTO_DIVERT',
      finished_at = coalesce(t.finished_at, now()),
      updated_at = now()
  FROM public.route_plan_stops AS s
  WHERE t.route_plan_stop_id = s.id
    AND s.route_plan_id = ANY (v_plan_ids)
    AND s.status IN ('PLANNED', 'ARRIVED')
    AND t.status = 'PLANNED';

  UPDATE public.route_plan_stops AS s
  SET status = (CASE
        WHEN agg.open_count > 0 THEN 'ARRIVED'
        WHEN agg.worked_count > 0 THEN 'COMPLETED'
        WHEN agg.diverted_count > 0 THEN 'MR_DIVERTED'
        ELSE 'EOD_AUTO_DIVERT'
      END)::public.visit_status,
      completed_at = CASE WHEN agg.open_count = 0 AND agg.worked_count > 0 THEN agg.last_finished ELSE s.completed_at END,
      divert_reason = CASE
        WHEN agg.open_count = 0 AND agg.worked_count = 0 AND agg.diverted_count > 0
          THEN coalesce(s.divert_reason, agg.reason, 'MR_DIVERTED')
        ELSE s.divert_reason
      END,
      updated_at = now()
  FROM (
    SELECT s2.id AS stop_id,
           count(t.id) FILTER (WHERE t.status = 'PLANNED')::int AS open_count,
           count(t.id) FILTER (WHERE t.status IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK', 'DID_NOT_MEET', 'LEFT_WITHOUT_SUBMIT'))::int AS worked_count,
           count(t.id) FILTER (WHERE t.status = 'MR_DIVERTED')::int AS diverted_count,
           coalesce(max(t.finished_at) FILTER (WHERE t.status <> 'EOD_AUTO_DIVERT'), max(t.finished_at)) AS last_finished,
           max(v.divert_reason) AS reason
    FROM public.route_plan_stops AS s2
    LEFT JOIN public.route_stop_targets AS t ON t.route_plan_stop_id = s2.id
    LEFT JOIN public.visits AS v ON v.route_stop_target_id = t.id
    WHERE s2.route_plan_id = ANY (v_plan_ids)
      AND s2.status IN ('PLANNED', 'ARRIVED')
    GROUP BY s2.id
  ) AS agg
  WHERE s.id = agg.stop_id;

  RETURN cardinality(v_plan_ids);
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.auto_close_eod_routes(timestamptz) FROM PUBLIC;--> statement-breakpoint

-- One-time repair: a worked or MR-diverted target the old job overwrote gets its visit's outcome back
-- (finished_at untouched). End Route writes an EOD_AUTO_DIVERT visit row, so those targets stay closed.
UPDATE public.route_stop_targets AS t
SET status = v.status,
    updated_at = now()
FROM public.visits AS v
WHERE v.route_stop_target_id = t.id
  AND t.status = 'EOD_AUTO_DIVERT'
  AND v.status IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK', 'DID_NOT_MEET', 'LEFT_WITHOUT_SUBMIT', 'MR_DIVERTED');--> statement-breakpoint

-- An EOD_AUTO_DIVERT stop with a worked or MR-diverted target contradicts the roll-up; re-roll exactly those.
UPDATE public.route_plan_stops AS s
SET status = (CASE
      WHEN agg.open_count > 0 THEN 'ARRIVED'
      WHEN agg.worked_count > 0 THEN 'COMPLETED'
      WHEN agg.diverted_count > 0 THEN 'MR_DIVERTED'
      ELSE 'EOD_AUTO_DIVERT'
    END)::public.visit_status,
    completed_at = CASE WHEN agg.open_count = 0 AND agg.worked_count > 0 THEN agg.last_finished ELSE s.completed_at END,
    divert_reason = CASE
      WHEN agg.open_count = 0 AND agg.worked_count = 0 AND agg.diverted_count > 0
        THEN coalesce(s.divert_reason, agg.reason, 'MR_DIVERTED')
      ELSE s.divert_reason
    END,
    updated_at = now()
FROM (
  SELECT t.route_plan_stop_id AS stop_id,
         count(*) FILTER (WHERE t.status = 'PLANNED')::int AS open_count,
         count(*) FILTER (WHERE t.status IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK', 'DID_NOT_MEET', 'LEFT_WITHOUT_SUBMIT'))::int AS worked_count,
         count(*) FILTER (WHERE t.status = 'MR_DIVERTED')::int AS diverted_count,
         coalesce(max(t.finished_at) FILTER (WHERE t.status <> 'EOD_AUTO_DIVERT'), max(t.finished_at)) AS last_finished,
         max(v.divert_reason) AS reason
  FROM public.route_stop_targets AS t
  JOIN public.route_plan_stops AS s3 ON s3.id = t.route_plan_stop_id
  LEFT JOIN public.visits AS v ON v.route_stop_target_id = t.id
  WHERE s3.status = 'EOD_AUTO_DIVERT'
  GROUP BY t.route_plan_stop_id
) AS agg
WHERE s.id = agg.stop_id
  AND s.status = 'EOD_AUTO_DIVERT'
  AND (agg.worked_count > 0 OR agg.diverted_count > 0);--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 6. Visit recaps: REJECTED ad-hoc visits excluded; the chemist recap carries POB
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.get_doctor_visit_recaps(p_doctor_id uuid, p_limit integer DEFAULT 8)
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
    AND (v.deviation_status IS NULL OR v.deviation_status::text NOT IN ('REJECTED', 'INVALIDATED'))
    AND (l.id IS NULL OR NOT (l.quarantine_reasons ? 'MOCK_GPS_DETECTED'))
    AND (l.id IS NULL OR v.status::text = 'DID_NOT_MEET' OR NOT l.is_quarantined)
  ORDER BY v.occurred_at DESC, v.id DESC
  LIMIT least(greatest(coalesce(p_limit, 8), 1), 8)
$$;--> statement-breakpoint

-- The result columns change, which CREATE OR REPLACE cannot do: drop, recreate, re-grant.
DROP FUNCTION app.get_chemist_visit_recaps(uuid, integer);--> statement-breakpoint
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
  pob_amount_inr integer,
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
         a.pob_amount_inr,
         v.mr_user_id,
         u.full_name
  FROM public.chemists AS c
  JOIN public.visits AS v ON v.chemist_id = c.id
  JOIN public.users AS u ON u.id = v.mr_user_id
  LEFT JOIN LATERAL (
    SELECT x.id, x.did_not_meet_reason_code, x.did_not_meet_note, x.pob_amount_inr, x.is_quarantined, x.quarantine_reasons
    FROM public.chemist_visit_audits AS x
    WHERE x.route_target_id = v.route_stop_target_id AND x.chemist_id = c.id
    ORDER BY x.created_at DESC, x.id DESC
    LIMIT 1
  ) AS a ON true
  WHERE c.id = p_chemist_id
    AND app_private.recap_entity_visible(c.status::text, c.micro_area_id, c.created_by)
    AND v.status::text IN ('ON_SITE', 'SUBMITTED_VIA_WATERMARK', 'DID_NOT_MEET')
    AND (v.deviation_status IS NULL OR v.deviation_status::text NOT IN ('REJECTED', 'INVALIDATED'))
    AND (a.id IS NULL OR NOT (a.quarantine_reasons ? 'MOCK_GPS_DETECTED'))
    AND (a.id IS NULL OR v.status::text = 'DID_NOT_MEET' OR NOT a.is_quarantined)
  ORDER BY v.occurred_at DESC, v.id DESC
  LIMIT least(greatest(coalesce(p_limit, 8), 1), 8)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_chemist_visit_recaps(uuid, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_chemist_visit_recaps(uuid, integer) TO app_request;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 7. Fail the migration if any invariant above does not hold.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_bad text;
  v_qual text;
  v_check text;
BEGIN
  IF (SELECT count(*)
      FROM pg_class AS c
      JOIN pg_namespace AS n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition) <> 51 THEN
    RAISE EXCEPTION '0026: public table count is no longer 51';
  END IF;

  SELECT string_agg(i.name, ', ') INTO v_bad
  FROM unnest(ARRAY[
    'visits_route_plan_occurred_idx', 'doctors_micro_area_created_idx', 'chemists_micro_area_created_idx',
    'doctors_created_id_idx', 'chemists_created_id_idx', 'doctor_visit_logs_route_target_idx',
    'chemist_visit_audits_route_target_idx', 'chemist_visit_audits_route_plan_idx', 'field_alerts_route_stop_target_idx'
  ]) AS i(name)
  WHERE to_regclass('public.' || i.name) IS NULL;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '0026: indexes missing: %', v_bad;
  END IF;

  SELECT pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid) INTO v_qual, v_check
  FROM pg_policy AS p
  WHERE p.polrelid = 'public.doctor_visit_answers'::regclass AND p.polname = 'doctor_visit_answers_mr_flag';
  IF v_qual IS NULL OR v_check IS NULL
     OR v_qual NOT LIKE '%mr_id = ( SELECT app.current_user_id()%'
     OR v_check NOT LIKE '%mr_id = ( SELECT app.current_user_id()%' THEN
    RAISE EXCEPTION '0026: doctor_visit_answers_mr_flag is not scoped to the MR''s own answers';
  END IF;

  SELECT string_agg(f.name, ', ') INTO v_bad
  FROM unnest(ARRAY[
    'app_private.doctor_visit_logs_quarantine_rollback()', 'app_private.doctor_visit_logs_asm_outcome()',
    'app_private.doctor_visit_logs_advance_stage()', 'app_private.visits_deviation_quarantine_forms()',
    'app_private.auto_close_eod_routes(timestamptz)', 'app.get_doctor_visit_recaps(uuid, integer)',
    'app.get_chemist_visit_recaps(uuid, integer)'
  ]) AS f(name)
  LEFT JOIN pg_proc AS p ON p.oid = to_regprocedure(f.name)
  WHERE p.oid IS NULL
     OR NOT p.prosecdef
     OR NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS cfg WHERE cfg = 'search_path=pg_catalog, pg_temp')
     OR has_function_privilege('public', p.oid, 'EXECUTE');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '0026: function hardening violated: %', v_bad;
  END IF;

  IF NOT has_function_privilege('app_request', 'app.get_chemist_visit_recaps(uuid, integer)', 'EXECUTE')
     OR NOT has_function_privilege('app_request', 'app.get_doctor_visit_recaps(uuid, integer)', 'EXECUTE')
     OR NOT has_function_privilege('app_admin', 'app_private.auto_close_eod_routes(timestamptz)', 'EXECUTE')
     OR has_column_privilege('app_request', 'public.doctors', 'completed_visit_stage', 'UPDATE') THEN
    RAISE EXCEPTION '0026: function or column privileges are wrong';
  END IF;

  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
        'doctor_visit_logs_quarantine_rollback', 'doctor_visit_logs_advance_stage', 'doctor_visit_logs_asm_outcome',
        'visits_deviation_quarantine_forms', 'visits_reject_invalidates_form')) <> 5 THEN
    RAISE EXCEPTION '0026: triggers missing or disabled';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'app_private'
      AND p.proname = 'visits_reject_invalidates_form'
      AND p.prosecdef
      AND p.proconfig @> ARRAY['search_path=public, pg_temp']
      AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION '0026: 0011 visits_reject_invalidates_form changed';
  END IF;
END
$$;
