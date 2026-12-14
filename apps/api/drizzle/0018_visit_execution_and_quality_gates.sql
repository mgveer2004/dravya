-- =============================================================================
-- Dravya 0018: Step 4.5 structured visit execution, instant quality gates and morning-bundle metadata.
--
--   1. doctors.completed_visit_stage (0..9): the highest profiling stage completed. Never client-written: the
--      doctor_visit_logs_advance_stage AFTER INSERT trigger (SECURITY DEFINER, pinned search_path) raises it for a
--      MET, non-quarantined log whose Visit 9 confirmation is not a dispute. is_dispensing and whatsapp_number
--      already exist (0014 / 0015) and are reused.
--   2. products gains category + default_competitors (the V3_Q1 / chemist competitor presets).
--   3. doctor_visit_logs + doctor_visit_answers: the Doctor Core Block / Did Not Meet record and its five
--      normalized answers, idempotent on client_event_id (the sync item's client_uuid).
--   4. chemist_visit_audits + chemist_doctor_rcpa + chemist_shelf_stocks: the chemist Core Audit, its per-doctor
--      prescription check and shelf stock rows (shelf stock rows also hold a dispensing doctor's clinic stock).
--   5. launch_surveys (CEO / app_admin managed) + chemist_survey_responses (once per survey and chemist).
--   6. Quality flags (quality_multiplier_q, is_quarantined, quarantine_reasons / conflict_codes) are one-way for
--      the request path: Q can only fall, a quarantine can never be lifted and reasons can only grow.
--
-- Every table is ENABLE + FORCE RLS. The MR writes only their own rows inside their own route and territory;
-- managers read their subtree. Idempotent: every statement tolerates a re-run.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. doctors.completed_visit_stage
-- -----------------------------------------------------------------------------
ALTER TABLE "doctors" ADD COLUMN IF NOT EXISTS "completed_visit_stage" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "doctors" DROP CONSTRAINT IF EXISTS "doctors_completed_visit_stage_range";--> statement-breakpoint
ALTER TABLE "doctors" ADD CONSTRAINT "doctors_completed_visit_stage_range" CHECK (completed_visit_stage BETWEEN 0 AND 9);--> statement-breakpoint
GRANT SELECT (completed_visit_stage) ON public.doctors TO app_request;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 2. products: category + competitor presets
-- -----------------------------------------------------------------------------
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "category" text DEFAULT 'General' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "default_competitors" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "products" DROP CONSTRAINT IF EXISTS "products_category_length";--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_category_length" CHECK (length(btrim(category)) BETWEEN 1 AND 120);--> statement-breakpoint
ALTER TABLE "products" DROP CONSTRAINT IF EXISTS "products_default_competitors_shape";--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_default_competitors_shape" CHECK (jsonb_typeof(default_competitors) = 'array' AND jsonb_array_length(default_competitors) <= 20);--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 3. Doctor visit execution
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "doctor_visit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_event_id" text NOT NULL,
	"route_plan_id" uuid NOT NULL REFERENCES "public"."route_plans"("id") ON DELETE cascade,
	"route_target_id" uuid REFERENCES "public"."route_stop_targets"("id") ON DELETE set null,
	"doctor_id" uuid NOT NULL REFERENCES "public"."doctors"("id") ON DELETE cascade,
	"mr_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"visit_stage" integer NOT NULL,
	"outcome" text NOT NULL,
	"did_not_meet_reason_code" text,
	"did_not_meet_note" text,
	"is_joint_visit" boolean DEFAULT false NOT NULL,
	"time_spent" text,
	"evidence_ladder" integer,
	"products_detailed_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"samples_given" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"dispensing_pob_amount_inr" integer,
	"next_step_agreed" text,
	"visit9_agrees_profile" boolean,
	"visit9_dispute_reason" text,
	"private_note" text,
	"form_opened_at" timestamp with time zone,
	"form_submitted_at" timestamp with time zone,
	"form_duration_sec" integer,
	"quality_multiplier_q" numeric(4, 3) DEFAULT 1.000 NOT NULL,
	"is_quarantined" boolean DEFAULT false NOT NULL,
	"quarantine_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doctor_visit_logs_client_event_id_key" UNIQUE("client_event_id"),
	CONSTRAINT "doctor_visit_logs_outcome_domain" CHECK (outcome IN ('MET', 'NOT_AVAILABLE', 'MET_STAFF_ONLY', 'REFUSED_TO_MEET')),
	CONSTRAINT "doctor_visit_logs_visit_stage_range" CHECK (visit_stage BETWEEN 1 AND 10),
	CONSTRAINT "doctor_visit_logs_time_spent_domain" CHECK (time_spent IS NULL OR time_spent IN ('UNDER_1_MIN', 'ONE_TO_THREE_MIN', 'THREE_TO_FIVE_MIN', 'OVER_5_MIN')),
	CONSTRAINT "doctor_visit_logs_evidence_ladder_range" CHECK (evidence_ladder IS NULL OR evidence_ladder BETWEEN 0 AND 4),
	CONSTRAINT "doctor_visit_logs_met_has_core_block" CHECK (outcome <> 'MET' OR (time_spent IS NOT NULL AND evidence_ladder IS NOT NULL AND next_step_agreed IS NOT NULL)),
	CONSTRAINT "doctor_visit_logs_did_not_meet_has_reason" CHECK (outcome = 'MET' OR did_not_meet_reason_code IS NOT NULL),
	CONSTRAINT "doctor_visit_logs_refused_is_ladder_zero" CHECK (outcome <> 'REFUSED_TO_MEET' OR evidence_ladder = 0),
	CONSTRAINT "doctor_visit_logs_pob_non_negative" CHECK (dispensing_pob_amount_inr IS NULL OR dispensing_pob_amount_inr >= 0),
	CONSTRAINT "doctor_visit_logs_duration_non_negative" CHECK (form_duration_sec IS NULL OR form_duration_sec >= 0),
	CONSTRAINT "doctor_visit_logs_q_range" CHECK (quality_multiplier_q BETWEEN 0 AND 1),
	CONSTRAINT "doctor_visit_logs_json_arrays" CHECK (jsonb_typeof(products_detailed_ids) = 'array' AND jsonb_typeof(samples_given) = 'array' AND jsonb_typeof(quarantine_reasons) = 'array')
);--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "doctor_visit_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "doctor_visit_logs_doctor_idx" ON "doctor_visit_logs" USING btree ("doctor_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "doctor_visit_logs_mr_stage_idx" ON "doctor_visit_logs" USING btree ("mr_id", "visit_stage", "form_submitted_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "doctor_visit_logs_route_plan_idx" ON "doctor_visit_logs" USING btree ("route_plan_id");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "doctor_visit_answers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"visit_log_id" uuid NOT NULL REFERENCES "public"."doctor_visit_logs"("id") ON DELETE cascade,
	"doctor_id" uuid NOT NULL REFERENCES "public"."doctors"("id") ON DELETE cascade,
	"mr_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"visit_stage" integer NOT NULL,
	"question_code" text NOT NULL,
	"option_code" text NOT NULL,
	"other_text" text,
	"source_tag" text NOT NULL,
	"source_weight_s" numeric(4, 3) NOT NULL,
	"quality_multiplier_q" numeric(4, 3) DEFAULT 1.000 NOT NULL,
	"is_quarantined" boolean DEFAULT false NOT NULL,
	"conflict_codes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doctor_visit_answers_log_question_key" UNIQUE("visit_log_id", "question_code"),
	CONSTRAINT "doctor_visit_answers_visit_stage_range" CHECK (visit_stage BETWEEN 1 AND 9),
	CONSTRAINT "doctor_visit_answers_question_code_format" CHECK (question_code ~ '^V[1-9]_Q[1-5]$'),
	CONSTRAINT "doctor_visit_answers_source_tag_domain" CHECK (source_tag IN ('SAW_MYSELF', 'DOCTOR_SAID', 'CHEMIST_STAFF', 'MY_IMPRESSION', 'NOT_OBSERVED')),
	CONSTRAINT "doctor_visit_answers_weight_range" CHECK (source_weight_s BETWEEN 0 AND 1),
	CONSTRAINT "doctor_visit_answers_q_range" CHECK (quality_multiplier_q BETWEEN 0 AND 1),
	CONSTRAINT "doctor_visit_answers_conflicts_is_array" CHECK (jsonb_typeof(conflict_codes) = 'array')
);--> statement-breakpoint
ALTER TABLE "doctor_visit_answers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "doctor_visit_answers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "doctor_visit_answers_doctor_question_idx" ON "doctor_visit_answers" USING btree ("doctor_id", "question_code", "created_at");--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 4. Chemist audit, prescription check and shelf stock
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "chemist_visit_audits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_event_id" text NOT NULL,
	"route_plan_id" uuid NOT NULL REFERENCES "public"."route_plans"("id") ON DELETE cascade,
	"route_target_id" uuid REFERENCES "public"."route_stop_targets"("id") ON DELETE set null,
	"chemist_id" uuid NOT NULL REFERENCES "public"."chemists"("id") ON DELETE cascade,
	"mr_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"outcome" text NOT NULL,
	"did_not_meet_reason_code" text,
	"did_not_meet_note" text,
	"top_competitor_brand" text,
	"competitor_issue" text,
	"dravya_counter_issue" text,
	"pob_amount_inr" integer,
	"pob_attributed_doctor_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"private_note" text,
	"form_opened_at" timestamp with time zone,
	"form_submitted_at" timestamp with time zone,
	"form_duration_sec" integer,
	"quality_multiplier_q" numeric(4, 3) DEFAULT 1.000 NOT NULL,
	"is_quarantined" boolean DEFAULT false NOT NULL,
	"quarantine_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chemist_visit_audits_client_event_id_key" UNIQUE("client_event_id"),
	CONSTRAINT "chemist_visit_audits_outcome_domain" CHECK (outcome IN ('MET', 'DID_NOT_MEET')),
	CONSTRAINT "chemist_visit_audits_met_has_core_audit" CHECK (outcome <> 'MET' OR (top_competitor_brand IS NOT NULL AND competitor_issue IS NOT NULL AND dravya_counter_issue IS NOT NULL)),
	CONSTRAINT "chemist_visit_audits_did_not_meet_has_reason" CHECK (outcome <> 'DID_NOT_MEET' OR did_not_meet_reason_code IS NOT NULL),
	CONSTRAINT "chemist_visit_audits_competitor_issue_domain" CHECK (competitor_issue IS NULL OR competitor_issue IN ('NONE', 'STOCK_OUT', 'PRICE_HIKE', 'SLOW_MOVING')),
	CONSTRAINT "chemist_visit_audits_counter_issue_domain" CHECK (dravya_counter_issue IS NULL OR dravya_counter_issue IN ('NONE', 'DISTRIBUTOR_DELAY', 'SUBSTITUTION_REQUEST')),
	CONSTRAINT "chemist_visit_audits_pob_non_negative" CHECK (pob_amount_inr IS NULL OR pob_amount_inr >= 0),
	CONSTRAINT "chemist_visit_audits_duration_non_negative" CHECK (form_duration_sec IS NULL OR form_duration_sec >= 0),
	CONSTRAINT "chemist_visit_audits_q_range" CHECK (quality_multiplier_q BETWEEN 0 AND 1),
	CONSTRAINT "chemist_visit_audits_json_arrays" CHECK (jsonb_typeof(pob_attributed_doctor_ids) = 'array' AND jsonb_typeof(quarantine_reasons) = 'array')
);--> statement-breakpoint
ALTER TABLE "chemist_visit_audits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chemist_visit_audits" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chemist_visit_audits_chemist_idx" ON "chemist_visit_audits" USING btree ("chemist_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chemist_visit_audits_mr_idx" ON "chemist_visit_audits" USING btree ("mr_id", "created_at");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "chemist_doctor_rcpa" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chemist_audit_id" uuid NOT NULL REFERENCES "public"."chemist_visit_audits"("id") ON DELETE cascade,
	"doctor_id" uuid NOT NULL REFERENCES "public"."doctors"("id") ON DELETE cascade,
	"writes_dravya" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chemist_doctor_rcpa_audit_doctor_key" UNIQUE("chemist_audit_id", "doctor_id"),
	CONSTRAINT "chemist_doctor_rcpa_writes_dravya_domain" CHECK (writes_dravya IN ('REGULARLY', 'SOMETIMES', 'NOT_SEEN', 'DONT_KNOW'))
);--> statement-breakpoint
ALTER TABLE "chemist_doctor_rcpa" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chemist_doctor_rcpa" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chemist_doctor_rcpa_doctor_idx" ON "chemist_doctor_rcpa" USING btree ("doctor_id");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "chemist_shelf_stocks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chemist_audit_id" uuid REFERENCES "public"."chemist_visit_audits"("id") ON DELETE cascade,
	"doctor_visit_log_id" uuid REFERENCES "public"."doctor_visit_logs"("id") ON DELETE cascade,
	"product_id" uuid NOT NULL REFERENCES "public"."products"("id") ON DELETE restrict,
	"status" text NOT NULL,
	"shelf_units" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chemist_shelf_stocks_audit_product_key" UNIQUE("chemist_audit_id", "product_id"),
	CONSTRAINT "chemist_shelf_stocks_log_product_key" UNIQUE("doctor_visit_log_id", "product_id"),
	CONSTRAINT "chemist_shelf_stocks_exactly_one_parent" CHECK (num_nonnulls(chemist_audit_id, doctor_visit_log_id) = 1),
	CONSTRAINT "chemist_shelf_stocks_status_domain" CHECK (status IN ('IN_STOCK', 'LOW', 'OUT_OF_STOCK', 'NEVER_STOCKED')),
	CONSTRAINT "chemist_shelf_stocks_units_range" CHECK (shelf_units IS NULL OR shelf_units BETWEEN 0 AND 10000)
);--> statement-breakpoint
ALTER TABLE "chemist_shelf_stocks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chemist_shelf_stocks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 5. Launch surveys
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "launch_surveys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"product_name" text NOT NULL,
	"category_name" text NOT NULL,
	"area_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "launch_surveys_window_order" CHECK (ends_at > starts_at),
	CONSTRAINT "launch_surveys_area_ids_is_array" CHECK (jsonb_typeof(area_ids) = 'array')
);--> statement-breakpoint
ALTER TABLE "launch_surveys" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "launch_surveys" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "launch_surveys_active_idx" ON "launch_surveys" USING btree ("is_active", "ends_at");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "chemist_survey_responses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"survey_id" uuid NOT NULL REFERENCES "public"."launch_surveys"("id") ON DELETE cascade,
	"chemist_audit_id" uuid NOT NULL REFERENCES "public"."chemist_visit_audits"("id") ON DELETE cascade,
	"chemist_id" uuid NOT NULL REFERENCES "public"."chemists"("id") ON DELETE cascade,
	"category_movement" text NOT NULL,
	"leading_brand" text NOT NULL,
	"sales_driver" text NOT NULL,
	"stocking_interest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chemist_survey_responses_survey_chemist_key" UNIQUE("survey_id", "chemist_id"),
	CONSTRAINT "chemist_survey_responses_movement_domain" CHECK (category_movement IN ('FAST_MOVING', 'MODERATE', 'SLOW', 'NO_DEMAND')),
	CONSTRAINT "chemist_survey_responses_driver_domain" CHECK (sales_driver IN ('DOCTOR_RX', 'CHEMIST_PUSH', 'BOTH')),
	CONSTRAINT "chemist_survey_responses_interest_domain" CHECK (stocking_interest IN ('READY_NOW', 'IF_DOCTOR_PRESCRIBES', 'NEEDS_SCHEME', 'NOT_INTERESTED'))
);--> statement-breakpoint
ALTER TABLE "chemist_survey_responses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chemist_survey_responses" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 6. Policies. The MR writes only inside their own route plan and territory; reads are subtree-scoped. Profile
--    answers are also readable (and quarantinable) for doctors in the caller's territory, so the contradiction
--    engine and the chemist cross-check see a doctor's history even after an Area changes hands.
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS doctor_visit_logs_request_select ON public.doctor_visit_logs;--> statement-breakpoint
CREATE POLICY doctor_visit_logs_request_select ON public.doctor_visit_logs FOR SELECT TO app_request
  USING (mr_id IN (SELECT app.my_subtree_user_ids()));--> statement-breakpoint
DROP POLICY IF EXISTS doctor_visit_logs_mr_insert ON public.doctor_visit_logs;--> statement-breakpoint
CREATE POLICY doctor_visit_logs_mr_insert ON public.doctor_visit_logs FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND mr_id = (SELECT app.current_user_id())
    AND EXISTS (SELECT 1 FROM public.route_plans AS p WHERE p.id = doctor_visit_logs.route_plan_id AND p.mr_user_id = (SELECT app.current_user_id()))
    AND EXISTS (SELECT 1 FROM public.doctors AS d WHERE d.id = doctor_visit_logs.doctor_id AND d.micro_area_id IN (SELECT app.my_micro_area_ids()))
    AND (
      route_target_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.route_stop_targets AS t
        JOIN public.route_plan_stops AS s ON s.id = t.route_plan_stop_id
        WHERE t.id = doctor_visit_logs.route_target_id
          AND s.route_plan_id = doctor_visit_logs.route_plan_id
          AND t.doctor_id = doctor_visit_logs.doctor_id
      )
    )
  );--> statement-breakpoint
DROP POLICY IF EXISTS doctor_visit_logs_mr_flag ON public.doctor_visit_logs;--> statement-breakpoint
CREATE POLICY doctor_visit_logs_mr_flag ON public.doctor_visit_logs FOR UPDATE TO app_request
  USING ((SELECT app.current_app_role()) = 'MR' AND mr_id = (SELECT app.current_user_id()))
  WITH CHECK ((SELECT app.current_app_role()) = 'MR' AND mr_id = (SELECT app.current_user_id()));--> statement-breakpoint

DROP POLICY IF EXISTS doctor_visit_answers_request_select ON public.doctor_visit_answers;--> statement-breakpoint
CREATE POLICY doctor_visit_answers_request_select ON public.doctor_visit_answers FOR SELECT TO app_request
  USING (
    mr_id IN (SELECT app.my_subtree_user_ids())
    OR doctor_id IN (SELECT d.id FROM public.doctors AS d WHERE d.micro_area_id IN (SELECT app.my_micro_area_ids()))
  );--> statement-breakpoint
DROP POLICY IF EXISTS doctor_visit_answers_mr_insert ON public.doctor_visit_answers;--> statement-breakpoint
CREATE POLICY doctor_visit_answers_mr_insert ON public.doctor_visit_answers FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND mr_id = (SELECT app.current_user_id())
    AND EXISTS (
      SELECT 1 FROM public.doctor_visit_logs AS l
      WHERE l.id = doctor_visit_answers.visit_log_id
        AND l.mr_id = (SELECT app.current_user_id())
        AND l.doctor_id = doctor_visit_answers.doctor_id
        AND l.visit_stage = doctor_visit_answers.visit_stage
    )
  );--> statement-breakpoint
DROP POLICY IF EXISTS doctor_visit_answers_mr_flag ON public.doctor_visit_answers;--> statement-breakpoint
CREATE POLICY doctor_visit_answers_mr_flag ON public.doctor_visit_answers FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'MR'
    AND doctor_id IN (SELECT d.id FROM public.doctors AS d WHERE d.micro_area_id IN (SELECT app.my_micro_area_ids()))
  )
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND doctor_id IN (SELECT d.id FROM public.doctors AS d WHERE d.micro_area_id IN (SELECT app.my_micro_area_ids()))
  );--> statement-breakpoint

DROP POLICY IF EXISTS chemist_visit_audits_request_select ON public.chemist_visit_audits;--> statement-breakpoint
CREATE POLICY chemist_visit_audits_request_select ON public.chemist_visit_audits FOR SELECT TO app_request
  USING (mr_id IN (SELECT app.my_subtree_user_ids()));--> statement-breakpoint
DROP POLICY IF EXISTS chemist_visit_audits_mr_insert ON public.chemist_visit_audits;--> statement-breakpoint
CREATE POLICY chemist_visit_audits_mr_insert ON public.chemist_visit_audits FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND mr_id = (SELECT app.current_user_id())
    AND EXISTS (SELECT 1 FROM public.route_plans AS p WHERE p.id = chemist_visit_audits.route_plan_id AND p.mr_user_id = (SELECT app.current_user_id()))
    AND EXISTS (SELECT 1 FROM public.chemists AS c WHERE c.id = chemist_visit_audits.chemist_id AND c.micro_area_id IN (SELECT app.my_micro_area_ids()))
    AND (
      route_target_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.route_stop_targets AS t
        JOIN public.route_plan_stops AS s ON s.id = t.route_plan_stop_id
        WHERE t.id = chemist_visit_audits.route_target_id
          AND s.route_plan_id = chemist_visit_audits.route_plan_id
          AND t.chemist_id = chemist_visit_audits.chemist_id
      )
    )
  );--> statement-breakpoint

DROP POLICY IF EXISTS chemist_doctor_rcpa_request_select ON public.chemist_doctor_rcpa;--> statement-breakpoint
CREATE POLICY chemist_doctor_rcpa_request_select ON public.chemist_doctor_rcpa FOR SELECT TO app_request
  USING (EXISTS (SELECT 1 FROM public.chemist_visit_audits AS a WHERE a.id = chemist_doctor_rcpa.chemist_audit_id));--> statement-breakpoint
DROP POLICY IF EXISTS chemist_doctor_rcpa_mr_insert ON public.chemist_doctor_rcpa;--> statement-breakpoint
CREATE POLICY chemist_doctor_rcpa_mr_insert ON public.chemist_doctor_rcpa FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND EXISTS (
      SELECT 1 FROM public.chemist_visit_audits AS a
      WHERE a.id = chemist_doctor_rcpa.chemist_audit_id AND a.mr_id = (SELECT app.current_user_id())
    )
  );--> statement-breakpoint

DROP POLICY IF EXISTS chemist_shelf_stocks_request_select ON public.chemist_shelf_stocks;--> statement-breakpoint
CREATE POLICY chemist_shelf_stocks_request_select ON public.chemist_shelf_stocks FOR SELECT TO app_request
  USING (
    EXISTS (SELECT 1 FROM public.chemist_visit_audits AS a WHERE a.id = chemist_shelf_stocks.chemist_audit_id)
    OR EXISTS (SELECT 1 FROM public.doctor_visit_logs AS l WHERE l.id = chemist_shelf_stocks.doctor_visit_log_id)
  );--> statement-breakpoint
DROP POLICY IF EXISTS chemist_shelf_stocks_mr_insert ON public.chemist_shelf_stocks;--> statement-breakpoint
CREATE POLICY chemist_shelf_stocks_mr_insert ON public.chemist_shelf_stocks FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND (
      EXISTS (
        SELECT 1 FROM public.chemist_visit_audits AS a
        WHERE a.id = chemist_shelf_stocks.chemist_audit_id AND a.mr_id = (SELECT app.current_user_id())
      )
      OR EXISTS (
        SELECT 1 FROM public.doctor_visit_logs AS l
        WHERE l.id = chemist_shelf_stocks.doctor_visit_log_id AND l.mr_id = (SELECT app.current_user_id())
      )
    )
  );--> statement-breakpoint

DROP POLICY IF EXISTS launch_surveys_request_select ON public.launch_surveys;--> statement-breakpoint
CREATE POLICY launch_surveys_request_select ON public.launch_surveys FOR SELECT TO app_request
  USING ((SELECT app.current_user_id()) IS NOT NULL);--> statement-breakpoint
DROP POLICY IF EXISTS launch_surveys_admin_all ON public.launch_surveys;--> statement-breakpoint
CREATE POLICY launch_surveys_admin_all ON public.launch_surveys TO app_admin USING (true) WITH CHECK (true);--> statement-breakpoint

DROP POLICY IF EXISTS chemist_survey_responses_request_select ON public.chemist_survey_responses;--> statement-breakpoint
CREATE POLICY chemist_survey_responses_request_select ON public.chemist_survey_responses FOR SELECT TO app_request
  USING (
    EXISTS (SELECT 1 FROM public.chemist_visit_audits AS a WHERE a.id = chemist_survey_responses.chemist_audit_id)
    OR chemist_id IN (SELECT c.id FROM public.chemists AS c WHERE c.micro_area_id IN (SELECT app.my_micro_area_ids()))
  );--> statement-breakpoint
DROP POLICY IF EXISTS chemist_survey_responses_mr_insert ON public.chemist_survey_responses;--> statement-breakpoint
CREATE POLICY chemist_survey_responses_mr_insert ON public.chemist_survey_responses FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND EXISTS (
      SELECT 1 FROM public.chemist_visit_audits AS a
      WHERE a.id = chemist_survey_responses.chemist_audit_id
        AND a.mr_id = (SELECT app.current_user_id())
        AND a.chemist_id = chemist_survey_responses.chemist_id
    )
    AND EXISTS (SELECT 1 FROM public.launch_surveys AS s WHERE s.id = chemist_survey_responses.survey_id AND s.is_active)
  );--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 7. Grants: append-only for the request path, except the one-way quality flag columns.
-- -----------------------------------------------------------------------------
GRANT SELECT, INSERT ON public.doctor_visit_logs, public.doctor_visit_answers, public.chemist_visit_audits,
  public.chemist_doctor_rcpa, public.chemist_shelf_stocks, public.chemist_survey_responses TO app_request;--> statement-breakpoint
GRANT UPDATE (is_quarantined, quality_multiplier_q, quarantine_reasons) ON public.doctor_visit_logs TO app_request;--> statement-breakpoint
GRANT UPDATE (is_quarantined, quality_multiplier_q, conflict_codes) ON public.doctor_visit_answers TO app_request;--> statement-breakpoint
GRANT SELECT ON public.launch_surveys TO app_request;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON public.launch_surveys TO app_admin;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 8. Triggers
-- -----------------------------------------------------------------------------
-- TG_ARGV[0] names the reasons column ('quarantine_reasons' on logs, 'conflict_codes' on answers).
CREATE OR REPLACE FUNCTION app_private.quality_flags_one_way()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF current_user <> 'app_request' THEN
    RETURN NEW;
  END IF;
  IF (OLD.is_quarantined AND NOT NEW.is_quarantined)
     OR NEW.quality_multiplier_q > OLD.quality_multiplier_q
     OR NOT ((to_jsonb(NEW) -> TG_ARGV[0]) @> (to_jsonb(OLD) -> TG_ARGV[0])) THEN
    RAISE EXCEPTION 'QUALITY_FLAGS_ONE_WAY' USING ERRCODE = '42501',
      HINT = 'A quality multiplier can only fall, a quarantine is never lifted and reasons can only be added.';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.quality_flags_one_way() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER IF EXISTS doctor_visit_logs_quality_one_way ON public.doctor_visit_logs;--> statement-breakpoint
CREATE TRIGGER doctor_visit_logs_quality_one_way BEFORE UPDATE ON public.doctor_visit_logs
FOR EACH ROW EXECUTE FUNCTION app_private.quality_flags_one_way('quarantine_reasons');--> statement-breakpoint
DROP TRIGGER IF EXISTS doctor_visit_answers_quality_one_way ON public.doctor_visit_answers;--> statement-breakpoint
CREATE TRIGGER doctor_visit_answers_quality_one_way BEFORE UPDATE ON public.doctor_visit_answers
FOR EACH ROW EXECUTE FUNCTION app_private.quality_flags_one_way('conflict_codes');--> statement-breakpoint

-- app_request holds no UPDATE on doctors.completed_visit_stage: only this definer advances it, and only upwards.
CREATE OR REPLACE FUNCTION app_private.doctor_visit_logs_advance_stage()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.outcome = 'MET'
     AND NEW.visit_stage <= 9
     AND NOT NEW.is_quarantined
     AND NEW.visit9_agrees_profile IS DISTINCT FROM false THEN
    UPDATE public.doctors
    SET completed_visit_stage = NEW.visit_stage
    WHERE id = NEW.doctor_id AND completed_visit_stage < NEW.visit_stage;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.doctor_visit_logs_advance_stage() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER IF EXISTS doctor_visit_logs_advance_stage ON public.doctor_visit_logs;--> statement-breakpoint
CREATE TRIGGER doctor_visit_logs_advance_stage AFTER INSERT ON public.doctor_visit_logs
FOR EACH ROW EXECUTE FUNCTION app_private.doctor_visit_logs_advance_stage();--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 9. Fail the migration if any invariant above does not hold.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(c.relname, ', ') INTO v_bad
  FROM pg_class AS c
  WHERE c.oid IN (
      'public.doctor_visit_logs'::regclass, 'public.doctor_visit_answers'::regclass,
      'public.chemist_visit_audits'::regclass, 'public.chemist_doctor_rcpa'::regclass,
      'public.chemist_shelf_stocks'::regclass, 'public.launch_surveys'::regclass,
      'public.chemist_survey_responses'::regclass)
    AND NOT (c.relrowsecurity AND c.relforcerowsecurity);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '0018: RLS not enabled + forced on: %', v_bad;
  END IF;

  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
        'doctor_visit_logs_quality_one_way', 'doctor_visit_answers_quality_one_way', 'doctor_visit_logs_advance_stage')) <> 3 THEN
    RAISE EXCEPTION '0018: triggers missing or disabled';
  END IF;

  IF has_column_privilege('app_request', 'public.doctors', 'completed_visit_stage', 'UPDATE')
     OR has_table_privilege('app_request', 'public.launch_surveys', 'INSERT')
     OR has_table_privilege('app_request', 'public.launch_surveys', 'UPDATE')
     OR has_column_privilege('app_request', 'public.doctor_visit_logs', 'outcome', 'UPDATE')
     OR has_column_privilege('app_request', 'public.doctor_visit_answers', 'option_code', 'UPDATE')
     OR has_table_privilege('app_request', 'public.chemist_visit_audits', 'UPDATE')
     OR has_table_privilege('app_request', 'public.doctor_visit_logs', 'DELETE')
     OR has_table_privilege('app_request', 'public.doctor_visit_answers', 'DELETE')
     OR has_table_privilege('app_request', 'public.chemist_visit_audits', 'DELETE')
     OR has_table_privilege('app_request', 'public.chemist_shelf_stocks', 'DELETE')
     OR has_table_privilege('app_request', 'public.chemist_survey_responses', 'DELETE') THEN
    RAISE EXCEPTION '0018: request-path privileges on the visit execution tables are too wide';
  END IF;

  SELECT string_agg(p.proname, ', ') INTO v_bad
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'app_private'
    AND p.proname IN ('quality_flags_one_way', 'doctor_visit_logs_advance_stage')
    AND (
      NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS cfg WHERE cfg LIKE 'search_path=%')
      OR has_function_privilege('public', p.oid, 'EXECUTE')
      OR p.prosecdef <> (p.proname = 'doctor_visit_logs_advance_stage')
    );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '0018: function hardening violated: %', v_bad;
  END IF;
END
$$;
