-- =============================================================================
-- Dravya 0020: Step 5A Pass 5A-2A. 3-action Joint Visit verification, RBM integrity alerts and the asm_* column lock.
--
--   1. doctor_visit_logs: asm_within_250m becomes asm_within_radius (the radius is API config, stored per decision in
--      asm_radius_limit_m), plus the dispute reason / note. Statuses: NOT_APPLICABLE, PENDING_ASM, VERIFIED,
--      ASM_AWAY_CONFIRMED, SOLO_FALLBACK, EXPIRED_SOLO, ASM_DISPUTED (legacy MISMATCH rows become ASM_DISPUTED).
--      A MET joint visit is born PENDING_ASM, or EXPIRED_SOLO when it syncs after the Joint Visit window.
--   2. The one-time decision guard (BEFORE trigger) stays: only the route's joint ASM leaves PENDING_ASM, once.
--      Entering ASM_DISPUTED quarantines the log (Q = 0, reason ASM_DISPUTED) in the same row write; the new AFTER
--      trigger (SECURITY DEFINER) then quarantines its answers and rolls doctors.completed_visit_stage back to the
--      highest clean MET stage, or raises an RBM integrity alert on ASM_AWAY_CONFIRMED. Same transaction, always.
--   3. rbm_integrity_alerts: trigger-written only; readable by the subtree RBM / Senior Manager (never MR, ASM, CEO)
--      and app_admin.
--   4. Column lock: app_request loses SELECT on every asm_* column of doctor_visit_logs (explicit column grant).
--      The scoring engine (app_admin) keeps its column grant on asm_verified_status.
--   5. mr_reliability_scores.joint_mismatch_count becomes joint_disputed_count (only ASM_DISPUTED is penalised).
--
-- Idempotent: every statement tolerates a re-run.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. doctor_visit_logs columns
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.doctor_visit_logs'::regclass AND attname = 'asm_within_250m' AND NOT attisdropped) THEN
    ALTER TABLE public.doctor_visit_logs RENAME COLUMN asm_within_250m TO asm_within_radius;
  END IF;
END
$$;--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD COLUMN IF NOT EXISTS "asm_radius_limit_m" integer;--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD COLUMN IF NOT EXISTS "asm_dispute_reason_code" text;--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD COLUMN IF NOT EXISTS "asm_dispute_note" text;--> statement-breakpoint

ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_status_domain";--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_decision_stamped";--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_within_matches_distance";--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_verified_within";--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 2. rbm_integrity_alerts
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "rbm_integrity_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"alert_type" text NOT NULL,
	"visit_log_id" uuid NOT NULL REFERENCES "public"."doctor_visit_logs"("id") ON DELETE cascade,
	"asm_user_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"mr_user_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"doctor_id" uuid NOT NULL REFERENCES "public"."doctors"("id") ON DELETE cascade,
	"asm_distance_m" integer NOT NULL,
	"radius_limit_m" integer NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"details_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rbm_integrity_alerts_visit_type_key" UNIQUE("visit_log_id", "alert_type"),
	CONSTRAINT "rbm_integrity_alerts_type_domain" CHECK (alert_type IN ('ASM_AWAY_JOINT_CONFIRM')),
	CONSTRAINT "rbm_integrity_alerts_status_domain" CHECK (status IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED')),
	CONSTRAINT "rbm_integrity_alerts_distance_range" CHECK (asm_distance_m >= 0 AND radius_limit_m > 0),
	CONSTRAINT "rbm_integrity_alerts_details_is_object" CHECK (jsonb_typeof(details_json) = 'object')
);--> statement-breakpoint
ALTER TABLE "rbm_integrity_alerts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rbm_integrity_alerts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rbm_integrity_alerts_status_created_idx" ON "rbm_integrity_alerts" USING btree ("status", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rbm_integrity_alerts_asm_idx" ON "rbm_integrity_alerts" USING btree ("asm_user_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rbm_integrity_alerts_mr_idx" ON "rbm_integrity_alerts" USING btree ("mr_user_id", "created_at");--> statement-breakpoint

-- Integrity alerts are about an ASM: their RBM and Senior Manager read them; the MR, the ASM and the CEO never do.
DROP POLICY IF EXISTS rbm_integrity_alerts_request_select ON public.rbm_integrity_alerts;--> statement-breakpoint
CREATE POLICY rbm_integrity_alerts_request_select ON public.rbm_integrity_alerts FOR SELECT TO app_request
  USING (
    (SELECT app.current_app_role()) IN ('RBM', 'SENIOR_MANAGER')
    AND asm_user_id IN (SELECT app.my_subtree_user_ids())
  );--> statement-breakpoint
DROP POLICY IF EXISTS rbm_integrity_alerts_admin_select ON public.rbm_integrity_alerts;--> statement-breakpoint
CREATE POLICY rbm_integrity_alerts_admin_select ON public.rbm_integrity_alerts FOR SELECT TO app_admin USING (true);--> statement-breakpoint
DROP POLICY IF EXISTS rbm_integrity_alerts_admin_update ON public.rbm_integrity_alerts;--> statement-breakpoint
CREATE POLICY rbm_integrity_alerts_admin_update ON public.rbm_integrity_alerts FOR UPDATE TO app_admin USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT ON public.rbm_integrity_alerts TO app_request;--> statement-breakpoint
GRANT SELECT, UPDATE (status) ON public.rbm_integrity_alerts TO app_admin;--> statement-breakpoint

-- The definer cascade below writes as the owner under FORCE RLS.
DROP POLICY IF EXISTS owner_maintenance ON public.rbm_integrity_alerts;--> statement-breakpoint
CREATE POLICY owner_maintenance ON public.rbm_integrity_alerts TO postgres USING (true) WITH CHECK (true);--> statement-breakpoint
DROP POLICY IF EXISTS owner_maintenance ON public.doctor_visit_logs;--> statement-breakpoint
CREATE POLICY owner_maintenance ON public.doctor_visit_logs TO postgres USING (true) WITH CHECK (true);--> statement-breakpoint
DROP POLICY IF EXISTS owner_maintenance ON public.doctor_visit_answers;--> statement-breakpoint
CREATE POLICY owner_maintenance ON public.doctor_visit_answers TO postgres USING (true) WITH CHECK (true);--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 3. Triggers
-- -----------------------------------------------------------------------------
-- INSERT: the server owns every asm_* column; a MET joint visit is PENDING_ASM unless the API stamped it EXPIRED_SOLO
-- (synced after the window). UPDATE (request path): only the route's joint ASM, only out of PENDING_ASM, once,
-- stamped with themself (EXPIRED_SOLO: unstamped and unmeasured), never touching the quality flags itself.
-- Entering ASM_DISPUTED (any caller) quarantines the log in the same row write.
CREATE OR REPLACE FUNCTION app_private.doctor_visit_logs_asm_verification()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_role text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.asm_verified_status := CASE
      WHEN NOT (NEW.outcome = 'MET' AND NEW.is_joint_visit) THEN 'NOT_APPLICABLE'
      WHEN NEW.asm_verified_status = 'EXPIRED_SOLO' THEN 'EXPIRED_SOLO'
      ELSE 'PENDING_ASM'
    END;
    NEW.asm_verified_by := NULL;
    NEW.asm_verified_at := NULL;
    NEW.asm_distance_m := NULL;
    NEW.asm_within_radius := NULL;
    NEW.asm_radius_limit_m := NULL;
    NEW.asm_dispute_reason_code := NULL;
    NEW.asm_dispute_note := NULL;
    RETURN NEW;
  END IF;

  IF current_user = 'app_request' THEN
    v_role := app.current_app_role();
    IF ROW(NEW.asm_verified_status, NEW.asm_verified_by, NEW.asm_verified_at, NEW.asm_distance_m, NEW.asm_within_radius,
           NEW.asm_radius_limit_m, NEW.asm_dispute_reason_code, NEW.asm_dispute_note)
       IS NOT DISTINCT FROM ROW(OLD.asm_verified_status, OLD.asm_verified_by, OLD.asm_verified_at, OLD.asm_distance_m,
           OLD.asm_within_radius, OLD.asm_radius_limit_m, OLD.asm_dispute_reason_code, OLD.asm_dispute_note) THEN
      IF v_role = 'ASM' THEN
        RAISE EXCEPTION 'ASM_VERIFICATION_ONE_WAY' USING ERRCODE = '42501',
          HINT = 'An ASM may only record the Joint Visit verification on a visit log.';
      END IF;
      RETURN NEW;
    END IF;

    IF v_role IS DISTINCT FROM 'ASM'
       OR OLD.asm_verified_status <> 'PENDING_ASM'
       OR NEW.asm_verified_status NOT IN ('VERIFIED', 'ASM_AWAY_CONFIRMED', 'SOLO_FALLBACK', 'ASM_DISPUTED', 'EXPIRED_SOLO')
       OR ROW(NEW.is_quarantined, NEW.quality_multiplier_q, NEW.quarantine_reasons)
          IS DISTINCT FROM ROW(OLD.is_quarantined, OLD.quality_multiplier_q, OLD.quarantine_reasons)
       OR (NEW.asm_verified_status = 'EXPIRED_SOLO'
           AND (NEW.asm_verified_by IS NOT NULL OR NEW.asm_distance_m IS NOT NULL OR NEW.asm_radius_limit_m IS NOT NULL
                OR NEW.asm_dispute_reason_code IS NOT NULL OR NEW.asm_dispute_note IS NOT NULL))
       OR (NEW.asm_verified_status <> 'EXPIRED_SOLO' AND NEW.asm_verified_by IS DISTINCT FROM app.current_user_id())
       OR (NEW.asm_verified_status = 'ASM_DISPUTED' AND NEW.asm_dispute_reason_code IS NULL) THEN
      RAISE EXCEPTION 'ASM_VERIFICATION_ONE_WAY' USING ERRCODE = '42501',
        HINT = 'Only the joint ASM moves PENDING_ASM once to VERIFIED, ASM_AWAY_CONFIRMED, SOLO_FALLBACK, ASM_DISPUTED or EXPIRED_SOLO.';
    END IF;
    NEW.asm_verified_at := CASE WHEN NEW.asm_verified_status = 'EXPIRED_SOLO' THEN NULL ELSE now() END;
  END IF;

  IF NEW.asm_verified_status = 'ASM_DISPUTED' AND OLD.asm_verified_status <> 'ASM_DISPUTED' THEN
    NEW.is_quarantined := true;
    NEW.quality_multiplier_q := 0;
    IF NOT NEW.quarantine_reasons ? 'ASM_DISPUTED' THEN
      NEW.quarantine_reasons := NEW.quarantine_reasons || '["ASM_DISPUTED"]'::jsonb;
    END IF;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.doctor_visit_logs_asm_verification() FROM PUBLIC;--> statement-breakpoint

-- app_request holds no UPDATE on doctors.completed_visit_stage, no INSERT on rbm_integrity_alerts and no UPDATE on
-- another MR's answers: only this definer cascades a decision, in the deciding transaction.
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

    UPDATE public.doctors AS d
    SET completed_visit_stage = coalesce((
      SELECT max(l.visit_stage)
      FROM public.doctor_visit_logs AS l
      WHERE l.doctor_id = NEW.doctor_id
        AND l.outcome = 'MET'
        AND NOT l.is_quarantined
        AND l.visit_stage <= 9
        AND l.visit9_agrees_profile IS DISTINCT FROM false
    ), 0)
    WHERE d.id = NEW.doctor_id;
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

DROP TRIGGER IF EXISTS doctor_visit_logs_asm_outcome ON public.doctor_visit_logs;--> statement-breakpoint
CREATE TRIGGER doctor_visit_logs_asm_outcome AFTER UPDATE OF asm_verified_status ON public.doctor_visit_logs
FOR EACH ROW WHEN (OLD.asm_verified_status IS DISTINCT FROM NEW.asm_verified_status)
EXECUTE FUNCTION app_private.doctor_visit_logs_asm_outcome();--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 4. Legacy rows: earlier distances were measured against 250 m; MISMATCH becomes ASM_DISPUTED (and is quarantined
--    with its answers by the triggers above, so every constraint below holds for old and new rows alike).
-- -----------------------------------------------------------------------------
UPDATE "doctor_visit_logs" SET "asm_radius_limit_m" = 250
WHERE "asm_distance_m" IS NOT NULL AND "asm_radius_limit_m" IS NULL;--> statement-breakpoint
UPDATE "doctor_visit_logs" SET "asm_verified_status" = 'ASM_DISPUTED' WHERE "asm_verified_status" = 'MISMATCH';--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 5. Constraints
-- -----------------------------------------------------------------------------
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_status_domain" CHECK (asm_verified_status IN ('NOT_APPLICABLE', 'PENDING_ASM', 'VERIFIED', 'ASM_AWAY_CONFIRMED', 'SOLO_FALLBACK', 'EXPIRED_SOLO', 'ASM_DISPUTED'));--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_decision_stamped" CHECK ((asm_verified_status IN ('VERIFIED', 'ASM_AWAY_CONFIRMED', 'SOLO_FALLBACK', 'ASM_DISPUTED')) = (asm_verified_by IS NOT NULL AND asm_verified_at IS NOT NULL));--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_undecided_unmeasured";--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_undecided_unmeasured" CHECK (asm_verified_status NOT IN ('NOT_APPLICABLE', 'PENDING_ASM', 'EXPIRED_SOLO') OR asm_distance_m IS NULL);--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_radius_range";--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_radius_range" CHECK (asm_radius_limit_m IS NULL OR asm_radius_limit_m BETWEEN 25 AND 5000);--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_measured_together";--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_measured_together" CHECK ((asm_distance_m IS NULL) = (asm_radius_limit_m IS NULL));--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_within_matches_distance" CHECK (asm_within_radius IS NOT DISTINCT FROM (asm_distance_m <= asm_radius_limit_m));--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_presence_measured";--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_presence_measured" CHECK (asm_verified_status NOT IN ('VERIFIED', 'ASM_AWAY_CONFIRMED') OR asm_distance_m IS NOT NULL);--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_verified_within" CHECK (asm_verified_status <> 'VERIFIED' OR asm_within_radius);--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_away_outside";--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_away_outside" CHECK (asm_verified_status <> 'ASM_AWAY_CONFIRMED' OR NOT asm_within_radius);--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_dispute_reason_domain";--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_dispute_reason_domain" CHECK (asm_dispute_reason_code IS NULL OR (asm_verified_status = 'ASM_DISPUTED' AND asm_dispute_reason_code IN ('DOCTOR_NOT_MET', 'MET_STAFF_ONLY', 'CLINIC_CLOSED', 'BLIND_OR_FAKE_ANSWERS', 'WRONG_DOCTOR_OR_CLINIC', 'FAKE_POB_OR_SAMPLE')));--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_dispute_note_shape";--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_dispute_note_shape" CHECK (asm_dispute_note IS NULL OR (asm_verified_status = 'ASM_DISPUTED' AND char_length(asm_dispute_note) BETWEEN 1 AND 500));--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_disputed_quarantined";--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_disputed_quarantined" CHECK (asm_verified_status <> 'ASM_DISPUTED' OR (is_quarantined AND quality_multiplier_q = 0));--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 6. The verification policy: an EXPIRED_SOLO transition is unstamped; every decision is stamped with the ASM.
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS doctor_visit_logs_asm_verify ON public.doctor_visit_logs;--> statement-breakpoint
CREATE POLICY doctor_visit_logs_asm_verify ON public.doctor_visit_logs FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'ASM'
    AND asm_verified_status = 'PENDING_ASM'
    AND mr_id IN (SELECT app.my_subtree_user_ids())
    AND EXISTS (
      SELECT 1 FROM public.route_plans AS p
      WHERE p.id = doctor_visit_logs.route_plan_id AND p.joint_visit_asm_user_id = (SELECT app.current_user_id())
    )
  )
  WITH CHECK (
    (SELECT app.current_app_role()) = 'ASM'
    AND (
      asm_verified_by = (SELECT app.current_user_id())
      OR (asm_verified_status = 'EXPIRED_SOLO' AND asm_verified_by IS NULL)
    )
    AND mr_id IN (SELECT app.my_subtree_user_ids())
    AND EXISTS (
      SELECT 1 FROM public.route_plans AS p
      WHERE p.id = doctor_visit_logs.route_plan_id AND p.joint_visit_asm_user_id = (SELECT app.current_user_id())
    )
  );--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 7. Grants: the ASM writes (never reads) its decision; the request path reads no asm_* column at all.
-- -----------------------------------------------------------------------------
GRANT UPDATE (asm_verified_status, asm_verified_by, asm_verified_at, asm_distance_m, asm_within_radius, asm_radius_limit_m,
  asm_dispute_reason_code, asm_dispute_note) ON public.doctor_visit_logs TO app_request;--> statement-breakpoint
REVOKE SELECT ON public.doctor_visit_logs FROM app_request;--> statement-breakpoint
GRANT SELECT (id, client_event_id, route_plan_id, route_target_id, doctor_id, mr_id, visit_stage, outcome,
  did_not_meet_reason_code, did_not_meet_note, is_joint_visit, time_spent, evidence_ladder, products_detailed_ids,
  samples_given, dispensing_pob_amount_inr, next_step_agreed, visit9_agrees_profile, visit9_dispute_reason, private_note,
  form_opened_at, form_submitted_at, form_duration_sec, quality_multiplier_q, is_quarantined, quarantine_reasons,
  created_at) ON public.doctor_visit_logs TO app_request;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 8. MR reliability: the penalty counts ASM disputes only.
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.mr_reliability_scores'::regclass AND attname = 'joint_mismatch_count' AND NOT attisdropped) THEN
    ALTER TABLE public.mr_reliability_scores RENAME COLUMN joint_mismatch_count TO joint_disputed_count;
  END IF;
END
$$;--> statement-breakpoint
UPDATE "mr_reliability_scores"
SET "breakdown_json" = jsonb_set(breakdown_json #- '{penalties,jointMismatch}', '{penalties,jointDisputed}', breakdown_json -> 'penalties' -> 'jointMismatch')
WHERE breakdown_json -> 'penalties' ? 'jointMismatch';--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 9. Fail the migration if any invariant above does not hold.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_bad text;
BEGIN
  IF NOT (SELECT c.relrowsecurity AND c.relforcerowsecurity FROM pg_class AS c WHERE c.oid = 'public.rbm_integrity_alerts'::regclass) THEN
    RAISE EXCEPTION '0020: RLS not enabled + forced on rbm_integrity_alerts';
  END IF;

  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
        'doctor_visit_logs_asm_verification', 'doctor_visit_logs_asm_outcome', 'doctor_visit_logs_quality_one_way')) <> 3 THEN
    RAISE EXCEPTION '0020: triggers missing or disabled';
  END IF;

  IF EXISTS (SELECT 1 FROM public.doctor_visit_logs WHERE asm_verified_status = 'MISMATCH')
     OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.doctor_visit_logs'::regclass AND attname = 'asm_within_250m' AND NOT attisdropped) THEN
    RAISE EXCEPTION '0020: legacy Joint Visit shape survived';
  END IF;

  -- Column lock: app_request reads no asm_* column, but still reads the rest of the row.
  SELECT string_agg(a.attname, ', ' ORDER BY a.attname) INTO v_bad
  FROM pg_attribute AS a
  WHERE a.attrelid = 'public.doctor_visit_logs'::regclass AND a.attnum > 0 AND NOT a.attisdropped
    AND starts_with(a.attname, 'asm_')
    AND has_column_privilege('app_request', 'public.doctor_visit_logs', a.attname, 'SELECT');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '0020: app_request can SELECT asm_* columns: %', v_bad;
  END IF;
  IF (SELECT count(*) FROM pg_attribute AS a
      WHERE a.attrelid = 'public.doctor_visit_logs'::regclass AND a.attnum > 0 AND NOT a.attisdropped
        AND starts_with(a.attname, 'asm_')) <> 8 THEN
    RAISE EXCEPTION '0020: expected exactly 8 asm_* columns on doctor_visit_logs';
  END IF;
  SELECT string_agg(a.attname, ', ' ORDER BY a.attname) INTO v_bad
  FROM pg_attribute AS a
  WHERE a.attrelid = 'public.doctor_visit_logs'::regclass AND a.attnum > 0 AND NOT a.attisdropped
    AND NOT starts_with(a.attname, 'asm_')
    AND NOT has_column_privilege('app_request', 'public.doctor_visit_logs', a.attname, 'SELECT');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '0020: app_request lost SELECT on non-asm columns: %', v_bad;
  END IF;

  IF has_table_privilege('app_request', 'public.doctor_visit_logs', 'SELECT')
     OR has_table_privilege('app_request', 'public.rbm_integrity_alerts', 'INSERT')
     OR has_table_privilege('app_request', 'public.rbm_integrity_alerts', 'UPDATE')
     OR has_table_privilege('app_request', 'public.rbm_integrity_alerts', 'DELETE')
     OR has_table_privilege('app_admin', 'public.rbm_integrity_alerts', 'INSERT')
     OR has_table_privilege('app_admin', 'public.rbm_integrity_alerts', 'DELETE')
     OR has_table_privilege('app_admin', 'public.doctor_visit_logs', 'UPDATE')
     OR has_column_privilege('app_request', 'public.doctors', 'completed_visit_stage', 'UPDATE')
     OR has_column_privilege('app_request', 'public.doctor_visit_logs', 'outcome', 'UPDATE')
     OR NOT has_column_privilege('app_admin', 'public.doctor_visit_logs', 'asm_verified_status', 'SELECT')
     OR has_column_privilege('app_admin', 'public.doctor_visit_logs', 'private_note', 'SELECT') THEN
    RAISE EXCEPTION '0020: Joint Visit / integrity alert privileges are wrong';
  END IF;

  SELECT string_agg(p.proname, ', ') INTO v_bad
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'app_private'
    AND p.proname IN ('doctor_visit_logs_asm_verification', 'doctor_visit_logs_asm_outcome')
    AND (
      NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS cfg WHERE cfg LIKE 'search_path=%')
      OR has_function_privilege('public', p.oid, 'EXECUTE')
      OR p.prosecdef <> (p.proname = 'doctor_visit_logs_asm_outcome')
    );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '0020: function hardening violated: %', v_bad;
  END IF;
END
$$;
