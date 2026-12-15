-- =============================================================================
-- Dravya 0019: Step 5A trust-weighted doctor profiling, MR reliability R and Joint Visit ASM verification.
--
--   1. doctors gains read-only summary columns (primary_profile, doctor_tier, dravya_stage) for fast list queries.
--      Only the doctor_profile_snapshots_sync_doctor AFTER trigger (SECURITY DEFINER) writes them.
--   2. doctor_visit_logs gains the ASM verification of a Joint Visit. A MET joint visit is born PENDING_ASM (the
--      BEFORE INSERT trigger owns every asm_* column on INSERT); the route's joint ASM moves it once to VERIFIED
--      (confirmed and within 250 m) or MISMATCH. Nothing else may touch these columns.
--   3. mr_reliability_scores: one row per MR (R, the rolling 60-day evidence counts and the breakdown).
--   4. doctor_profile_snapshots: one row per doctor (7 profile scores, hysteresis decision, tier, Dravya stage).
--   5. The scoring engine runs as app_admin (post-commit, on behalf of a re-verified actor): it reads the visit
--      execution tables through column lists (never private notes) and is the only writer of the two score tables.
--      The request path reads them subtree / territory scoped and never writes them.
--
-- Every new table is ENABLE + FORCE RLS. Idempotent: every statement tolerates a re-run.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. doctors summary columns
-- -----------------------------------------------------------------------------
ALTER TABLE "doctors" ADD COLUMN IF NOT EXISTS "primary_profile" text;--> statement-breakpoint
ALTER TABLE "doctors" ADD COLUMN IF NOT EXISTS "doctor_tier" text;--> statement-breakpoint
ALTER TABLE "doctors" ADD COLUMN IF NOT EXISTS "dravya_stage" text;--> statement-breakpoint
ALTER TABLE "doctors" DROP CONSTRAINT IF EXISTS "doctors_primary_profile_domain";--> statement-breakpoint
ALTER TABLE "doctors" ADD CONSTRAINT "doctors_primary_profile_domain" CHECK (primary_profile IS NULL OR primary_profile IN ('EVIDENCE_DRIVEN', 'HIGH_VOLUME_PRAGMATIST', 'BRAND_LOYAL_TRADITIONALIST', 'PRICE_VALUE_FOCUSED', 'PATIENT_OUTCOME_CENTRIC', 'EARLY_ADOPTER_TRIALIST', 'RELATIONSHIP_SERVICE_DRIVEN'));--> statement-breakpoint
ALTER TABLE "doctors" DROP CONSTRAINT IF EXISTS "doctors_doctor_tier_domain";--> statement-breakpoint
ALTER TABLE "doctors" ADD CONSTRAINT "doctors_doctor_tier_domain" CHECK (doctor_tier IS NULL OR doctor_tier IN ('A', 'B', 'C'));--> statement-breakpoint
ALTER TABLE "doctors" DROP CONSTRAINT IF EXISTS "doctors_dravya_stage_domain";--> statement-breakpoint
ALTER TABLE "doctors" ADD CONSTRAINT "doctors_dravya_stage_domain" CHECK (dravya_stage IS NULL OR dravya_stage IN ('UNAWARE', 'AWARE', 'TRIALING', 'ADOPTING', 'ADVOCATE', 'AT_RISK'));--> statement-breakpoint
GRANT SELECT (primary_profile, doctor_tier, dravya_stage) ON public.doctors TO app_request;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 2. Joint Visit ASM verification on doctor_visit_logs
-- -----------------------------------------------------------------------------
ALTER TABLE "doctor_visit_logs" ADD COLUMN IF NOT EXISTS "asm_verified_status" text DEFAULT 'NOT_APPLICABLE' NOT NULL;--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD COLUMN IF NOT EXISTS "asm_verified_by" uuid REFERENCES "public"."users"("id");--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD COLUMN IF NOT EXISTS "asm_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD COLUMN IF NOT EXISTS "asm_distance_m" integer;--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD COLUMN IF NOT EXISTS "asm_within_250m" boolean;--> statement-breakpoint

-- Joint visits recorded before this migration wait for their ASM like new ones.
UPDATE "doctor_visit_logs" SET "asm_verified_status" = 'PENDING_ASM'
WHERE "outcome" = 'MET' AND "is_joint_visit" AND "asm_verified_status" = 'NOT_APPLICABLE';--> statement-breakpoint

ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_status_domain";--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_status_domain" CHECK (asm_verified_status IN ('NOT_APPLICABLE', 'PENDING_ASM', 'VERIFIED', 'MISMATCH'));--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_only_on_met_joint";--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_only_on_met_joint" CHECK (asm_verified_status = 'NOT_APPLICABLE' OR (outcome = 'MET' AND is_joint_visit));--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_decision_stamped";--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_decision_stamped" CHECK ((asm_verified_status IN ('VERIFIED', 'MISMATCH')) = (asm_verified_by IS NOT NULL AND asm_verified_at IS NOT NULL));--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_distance_non_negative";--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_distance_non_negative" CHECK (asm_distance_m IS NULL OR asm_distance_m >= 0);--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_within_matches_distance";--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_within_matches_distance" CHECK (asm_within_250m IS NOT DISTINCT FROM (asm_distance_m <= 250));--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" DROP CONSTRAINT IF EXISTS "doctor_visit_logs_asm_verified_within";--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ADD CONSTRAINT "doctor_visit_logs_asm_verified_within" CHECK (asm_verified_status <> 'VERIFIED' OR asm_within_250m);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "doctor_visit_logs_mr_created_idx" ON "doctor_visit_logs" USING btree ("mr_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "doctor_visit_answers_mr_created_idx" ON "doctor_visit_answers" USING btree ("mr_id", "created_at");--> statement-breakpoint

-- The route's joint ASM decides a PENDING_ASM visit of their own subtree, once.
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
    AND asm_verified_by = (SELECT app.current_user_id())
    AND mr_id IN (SELECT app.my_subtree_user_ids())
    AND EXISTS (
      SELECT 1 FROM public.route_plans AS p
      WHERE p.id = doctor_visit_logs.route_plan_id AND p.joint_visit_asm_user_id = (SELECT app.current_user_id())
    )
  );--> statement-breakpoint
GRANT UPDATE (asm_verified_status, asm_verified_by, asm_verified_at, asm_distance_m, asm_within_250m)
  ON public.doctor_visit_logs TO app_request;--> statement-breakpoint

-- INSERT: the server owns every asm_* column. UPDATE (request path): only the ASM, only PENDING_ASM -> VERIFIED /
-- MISMATCH, stamped with themself, consistent with the measured distance, and nothing else on the row.
CREATE OR REPLACE FUNCTION app_private.doctor_visit_logs_asm_verification()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_role text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.asm_verified_status := CASE WHEN NEW.outcome = 'MET' AND NEW.is_joint_visit THEN 'PENDING_ASM' ELSE 'NOT_APPLICABLE' END;
    NEW.asm_verified_by := NULL;
    NEW.asm_verified_at := NULL;
    NEW.asm_distance_m := NULL;
    NEW.asm_within_250m := NULL;
    RETURN NEW;
  END IF;

  IF current_user <> 'app_request' THEN
    RETURN NEW;
  END IF;
  v_role := app.current_app_role();

  IF ROW(NEW.asm_verified_status, NEW.asm_verified_by, NEW.asm_verified_at, NEW.asm_distance_m, NEW.asm_within_250m)
     IS NOT DISTINCT FROM ROW(OLD.asm_verified_status, OLD.asm_verified_by, OLD.asm_verified_at, OLD.asm_distance_m, OLD.asm_within_250m) THEN
    IF v_role = 'ASM' THEN
      RAISE EXCEPTION 'ASM_VERIFICATION_ONE_WAY' USING ERRCODE = '42501',
        HINT = 'An ASM may only record the Joint Visit verification on a visit log.';
    END IF;
    RETURN NEW;
  END IF;

  IF v_role IS DISTINCT FROM 'ASM'
     OR OLD.asm_verified_status <> 'PENDING_ASM'
     OR NEW.asm_verified_status NOT IN ('VERIFIED', 'MISMATCH')
     OR NEW.asm_verified_by IS DISTINCT FROM app.current_user_id()
     OR NEW.asm_within_250m IS DISTINCT FROM (NEW.asm_distance_m <= 250)
     OR (NEW.asm_verified_status = 'VERIFIED' AND NEW.asm_within_250m IS NOT TRUE)
     OR ROW(NEW.is_quarantined, NEW.quality_multiplier_q, NEW.quarantine_reasons)
        IS DISTINCT FROM ROW(OLD.is_quarantined, OLD.quality_multiplier_q, OLD.quarantine_reasons) THEN
    RAISE EXCEPTION 'ASM_VERIFICATION_ONE_WAY' USING ERRCODE = '42501',
      HINT = 'Only the joint ASM moves PENDING_ASM once to VERIFIED (confirmed, within 250 m) or MISMATCH.';
  END IF;
  NEW.asm_verified_at := now();
  RETURN NEW;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.doctor_visit_logs_asm_verification() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER IF EXISTS doctor_visit_logs_asm_verification ON public.doctor_visit_logs;--> statement-breakpoint
CREATE TRIGGER doctor_visit_logs_asm_verification BEFORE INSERT OR UPDATE ON public.doctor_visit_logs
FOR EACH ROW EXECUTE FUNCTION app_private.doctor_visit_logs_asm_verification();--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 3. MR reliability
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "mr_reliability_scores" (
	"mr_id" uuid PRIMARY KEY NOT NULL REFERENCES "public"."users"("id") ON DELETE cascade,
	"reliability_r" numeric(4, 3) DEFAULT 0.700 NOT NULL,
	"total_visits_evaluated" integer DEFAULT 0 NOT NULL,
	"speed_tap_count" integer DEFAULT 0 NOT NULL,
	"clone_count" integer DEFAULT 0 NOT NULL,
	"contradiction_count" integer DEFAULT 0 NOT NULL,
	"cv2_mismatch_count" integer DEFAULT 0 NOT NULL,
	"chemist_corroborated_count" integer DEFAULT 0 NOT NULL,
	"joint_verified_count" integer DEFAULT 0 NOT NULL,
	"joint_mismatch_count" integer DEFAULT 0 NOT NULL,
	"breakdown_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mr_reliability_scores_r_range" CHECK (reliability_r BETWEEN 0.2 AND 1),
	CONSTRAINT "mr_reliability_scores_counts_non_negative" CHECK (
		total_visits_evaluated >= 0 AND speed_tap_count >= 0 AND clone_count >= 0 AND contradiction_count >= 0
		AND cv2_mismatch_count >= 0 AND chemist_corroborated_count >= 0 AND joint_verified_count >= 0 AND joint_mismatch_count >= 0
	),
	CONSTRAINT "mr_reliability_scores_breakdown_is_object" CHECK (jsonb_typeof(breakdown_json) = 'object')
);--> statement-breakpoint
ALTER TABLE "mr_reliability_scores" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mr_reliability_scores" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 4. Doctor profile snapshots
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "doctor_profile_snapshots" (
	"doctor_id" uuid PRIMARY KEY NOT NULL REFERENCES "public"."doctors"("id") ON DELETE cascade,
	"primary_profile" text,
	"secondary_profile" text,
	"confidence" text NOT NULL,
	"hysteresis_state" text DEFAULT 'NONE' NOT NULL,
	"profile_scores_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tier" text DEFAULT 'B' NOT NULL,
	"dravya_stage" text DEFAULT 'UNAWARE' NOT NULL,
	"effective_answer_count" integer DEFAULT 0 NOT NULL,
	"distinct_stage_count" integer DEFAULT 0 NOT NULL,
	"total_effective_weight" numeric(8, 3) DEFAULT 0 NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doctor_profile_snapshots_primary_domain" CHECK (primary_profile IS NULL OR primary_profile IN ('EVIDENCE_DRIVEN', 'HIGH_VOLUME_PRAGMATIST', 'BRAND_LOYAL_TRADITIONALIST', 'PRICE_VALUE_FOCUSED', 'PATIENT_OUTCOME_CENTRIC', 'EARLY_ADOPTER_TRIALIST', 'RELATIONSHIP_SERVICE_DRIVEN')),
	CONSTRAINT "doctor_profile_snapshots_secondary_domain" CHECK (secondary_profile IS NULL OR secondary_profile IN ('EVIDENCE_DRIVEN', 'HIGH_VOLUME_PRAGMATIST', 'BRAND_LOYAL_TRADITIONALIST', 'PRICE_VALUE_FOCUSED', 'PATIENT_OUTCOME_CENTRIC', 'EARLY_ADOPTER_TRIALIST', 'RELATIONSHIP_SERVICE_DRIVEN')),
	CONSTRAINT "doctor_profile_snapshots_secondary_needs_primary" CHECK (secondary_profile IS NULL OR (primary_profile IS NOT NULL AND secondary_profile <> primary_profile)),
	CONSTRAINT "doctor_profile_snapshots_confidence_domain" CHECK (confidence IN ('INSUFFICIENT_DATA', 'EMERGING', 'ESTABLISHED')),
	CONSTRAINT "doctor_profile_snapshots_insufficient_has_no_primary" CHECK (confidence <> 'INSUFFICIENT_DATA' OR primary_profile IS NULL),
	CONSTRAINT "doctor_profile_snapshots_hysteresis_domain" CHECK (hysteresis_state IN ('NONE', 'ENTERED', 'RETAINED', 'SWITCHED', 'DROPPED')),
	CONSTRAINT "doctor_profile_snapshots_tier_domain" CHECK (tier IN ('A', 'B', 'C')),
	CONSTRAINT "doctor_profile_snapshots_stage_domain" CHECK (dravya_stage IN ('UNAWARE', 'AWARE', 'TRIALING', 'ADOPTING', 'ADVOCATE', 'AT_RISK')),
	CONSTRAINT "doctor_profile_snapshots_counts_non_negative" CHECK (effective_answer_count >= 0 AND distinct_stage_count BETWEEN 0 AND 9 AND total_effective_weight >= 0),
	CONSTRAINT "doctor_profile_snapshots_scores_is_object" CHECK (jsonb_typeof(profile_scores_json) = 'object')
);--> statement-breakpoint
ALTER TABLE "doctor_profile_snapshots" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "doctor_profile_snapshots" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- app_request holds no UPDATE on the doctors summary columns: only this definer mirrors the snapshot.
CREATE OR REPLACE FUNCTION app_private.doctor_profile_snapshots_sync_doctor()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE public.doctors
  SET primary_profile = NEW.primary_profile, doctor_tier = NEW.tier, dravya_stage = NEW.dravya_stage
  WHERE id = NEW.doctor_id
    AND ROW(primary_profile, doctor_tier, dravya_stage) IS DISTINCT FROM ROW(NEW.primary_profile, NEW.tier, NEW.dravya_stage);
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.doctor_profile_snapshots_sync_doctor() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER IF EXISTS doctor_profile_snapshots_sync_doctor ON public.doctor_profile_snapshots;--> statement-breakpoint
CREATE TRIGGER doctor_profile_snapshots_sync_doctor AFTER INSERT OR UPDATE ON public.doctor_profile_snapshots
FOR EACH ROW EXECUTE FUNCTION app_private.doctor_profile_snapshots_sync_doctor();--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 5. Policies and grants
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS mr_reliability_scores_request_select ON public.mr_reliability_scores;--> statement-breakpoint
CREATE POLICY mr_reliability_scores_request_select ON public.mr_reliability_scores FOR SELECT TO app_request
  USING (mr_id IN (SELECT app.my_subtree_user_ids()));--> statement-breakpoint
DROP POLICY IF EXISTS doctor_profile_snapshots_request_select ON public.doctor_profile_snapshots;--> statement-breakpoint
CREATE POLICY doctor_profile_snapshots_request_select ON public.doctor_profile_snapshots FOR SELECT TO app_request
  USING (EXISTS (SELECT 1 FROM public.doctors AS d WHERE d.id = doctor_profile_snapshots.doctor_id));--> statement-breakpoint

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['mr_reliability_scores', 'doctor_profile_snapshots'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_admin_select', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO app_admin USING (true)', t || '_admin_select', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_admin_insert', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO app_admin WITH CHECK (true)', t || '_admin_insert', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_admin_update', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO app_admin USING (true) WITH CHECK (true)', t || '_admin_update', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['doctor_visit_logs', 'doctor_visit_answers', 'chemist_visit_audits', 'chemist_doctor_rcpa', 'chemist_shelf_stocks'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_scoring_select', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO app_admin USING (true)', t || '_scoring_select', t);
  END LOOP;
END
$$;--> statement-breakpoint

GRANT SELECT ON public.mr_reliability_scores, public.doctor_profile_snapshots TO app_request;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON public.mr_reliability_scores, public.doctor_profile_snapshots TO app_admin;--> statement-breakpoint
GRANT SELECT (id, client_event_id, route_plan_id, doctor_id, mr_id, visit_stage, outcome, is_joint_visit, evidence_ladder,
  samples_given, dispensing_pob_amount_inr, form_submitted_at, quality_multiplier_q, is_quarantined, quarantine_reasons,
  asm_verified_status, created_at) ON public.doctor_visit_logs TO app_admin;--> statement-breakpoint
GRANT SELECT (id, visit_log_id, doctor_id, mr_id, visit_stage, question_code, option_code, source_weight_s,
  quality_multiplier_q, is_quarantined, conflict_codes, created_at) ON public.doctor_visit_answers TO app_admin;--> statement-breakpoint
GRANT SELECT (id, client_event_id, chemist_id, mr_id, outcome, pob_amount_inr, pob_attributed_doctor_ids,
  quality_multiplier_q, is_quarantined, quarantine_reasons, created_at) ON public.chemist_visit_audits TO app_admin;--> statement-breakpoint
GRANT SELECT (id, chemist_audit_id, doctor_id, writes_dravya, created_at) ON public.chemist_doctor_rcpa TO app_admin;--> statement-breakpoint
GRANT SELECT (id, doctor_visit_log_id) ON public.chemist_shelf_stocks TO app_admin;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 6. Fail the migration if any invariant above does not hold.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(c.relname, ', ') INTO v_bad
  FROM pg_class AS c
  WHERE c.oid IN ('public.mr_reliability_scores'::regclass, 'public.doctor_profile_snapshots'::regclass)
    AND NOT (c.relrowsecurity AND c.relforcerowsecurity);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '0019: RLS not enabled + forced on: %', v_bad;
  END IF;

  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
        'doctor_visit_logs_asm_verification', 'doctor_profile_snapshots_sync_doctor')) <> 2 THEN
    RAISE EXCEPTION '0019: triggers missing or disabled';
  END IF;

  IF has_table_privilege('app_request', 'public.mr_reliability_scores', 'INSERT')
     OR has_table_privilege('app_request', 'public.mr_reliability_scores', 'UPDATE')
     OR has_table_privilege('app_request', 'public.mr_reliability_scores', 'DELETE')
     OR has_table_privilege('app_request', 'public.doctor_profile_snapshots', 'INSERT')
     OR has_table_privilege('app_request', 'public.doctor_profile_snapshots', 'UPDATE')
     OR has_table_privilege('app_request', 'public.doctor_profile_snapshots', 'DELETE')
     OR has_column_privilege('app_request', 'public.doctors', 'primary_profile', 'UPDATE')
     OR has_column_privilege('app_request', 'public.doctors', 'doctor_tier', 'UPDATE')
     OR has_column_privilege('app_request', 'public.doctors', 'dravya_stage', 'UPDATE')
     OR has_column_privilege('app_admin', 'public.doctors', 'primary_profile', 'UPDATE')
     OR has_column_privilege('app_admin', 'public.doctor_visit_logs', 'private_note', 'SELECT')
     OR has_table_privilege('app_admin', 'public.mr_reliability_scores', 'DELETE')
     OR has_table_privilege('app_admin', 'public.doctor_profile_snapshots', 'DELETE')
     OR has_table_privilege('app_admin', 'public.doctor_visit_logs', 'UPDATE')
     OR has_column_privilege('app_request', 'public.doctor_visit_logs', 'outcome', 'UPDATE') THEN
    RAISE EXCEPTION '0019: scoring privileges are too wide';
  END IF;

  SELECT string_agg(p.proname, ', ') INTO v_bad
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'app_private'
    AND p.proname IN ('doctor_visit_logs_asm_verification', 'doctor_profile_snapshots_sync_doctor')
    AND (
      NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS cfg WHERE cfg LIKE 'search_path=%')
      OR has_function_privilege('public', p.oid, 'EXECUTE')
      OR p.prosecdef <> (p.proname = 'doctor_profile_snapshots_sync_doctor')
    );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '0019: function hardening violated: %', v_bad;
  END IF;
END
$$;
