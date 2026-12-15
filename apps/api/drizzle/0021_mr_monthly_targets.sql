-- =============================================================================
-- Dravya 0021: MR monthly targets (Step 4.6).
--
-- One row per MR per calendar month (YYYY-MM). The MR may read only their own row.
-- ASM, RBM, Senior Manager, and CEO (the admin-level application role; user_role has no ADMIN)
-- may read and upsert targets for MRs inside their reporting subtree.
-- Idempotent: CREATE TABLE IF NOT EXISTS, policies dropped before recreate, grants re-applied.
-- =============================================================================

CREATE TABLE IF NOT EXISTS "mr_monthly_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mr_user_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"month_year" text NOT NULL,
	"pob_target" numeric(12, 2) DEFAULT 0 NOT NULL,
	"doctor_call_target" integer DEFAULT 0 NOT NULL,
	"chemist_call_target" integer DEFAULT 0 NOT NULL,
	"set_by_user_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mr_monthly_targets_mr_month_key" UNIQUE ("mr_user_id", "month_year"),
	CONSTRAINT "mr_monthly_targets_month_year_format" CHECK (month_year ~ '^\d{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "mr_monthly_targets_pob_non_negative" CHECK (pob_target >= 0),
	CONSTRAINT "mr_monthly_targets_doctor_calls_non_negative" CHECK (doctor_call_target >= 0),
	CONSTRAINT "mr_monthly_targets_chemist_calls_non_negative" CHECK (chemist_call_target >= 0)
);--> statement-breakpoint
ALTER TABLE "mr_monthly_targets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mr_monthly_targets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

DROP POLICY IF EXISTS mr_monthly_targets_mr_select ON public.mr_monthly_targets;--> statement-breakpoint
CREATE POLICY mr_monthly_targets_mr_select ON public.mr_monthly_targets FOR SELECT TO app_request
  USING (
    (SELECT app.current_app_role()) = 'MR'
    AND mr_user_id = (SELECT app.current_user_id())
  );--> statement-breakpoint

DROP POLICY IF EXISTS mr_monthly_targets_manager_select ON public.mr_monthly_targets;--> statement-breakpoint
CREATE POLICY mr_monthly_targets_manager_select ON public.mr_monthly_targets FOR SELECT TO app_request
  USING (
    (SELECT app.current_app_role()) IN ('ASM', 'RBM', 'SENIOR_MANAGER', 'CEO')
    AND mr_user_id IN (SELECT app.my_subtree_user_ids())
    AND EXISTS (
      SELECT 1 FROM public.users AS u
      WHERE u.id = mr_monthly_targets.mr_user_id AND u.role = 'MR'
    )
  );--> statement-breakpoint

DROP POLICY IF EXISTS mr_monthly_targets_manager_insert ON public.mr_monthly_targets;--> statement-breakpoint
CREATE POLICY mr_monthly_targets_manager_insert ON public.mr_monthly_targets FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) IN ('ASM', 'RBM', 'SENIOR_MANAGER', 'CEO')
    AND set_by_user_id = (SELECT app.current_user_id())
    AND mr_user_id IN (SELECT app.my_subtree_user_ids())
    AND EXISTS (
      SELECT 1 FROM public.users AS u
      WHERE u.id = mr_monthly_targets.mr_user_id AND u.role = 'MR'
    )
  );--> statement-breakpoint

DROP POLICY IF EXISTS mr_monthly_targets_manager_update ON public.mr_monthly_targets;--> statement-breakpoint
CREATE POLICY mr_monthly_targets_manager_update ON public.mr_monthly_targets FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) IN ('ASM', 'RBM', 'SENIOR_MANAGER', 'CEO')
    AND mr_user_id IN (SELECT app.my_subtree_user_ids())
    AND EXISTS (
      SELECT 1 FROM public.users AS u
      WHERE u.id = mr_monthly_targets.mr_user_id AND u.role = 'MR'
    )
  )
  WITH CHECK (
    (SELECT app.current_app_role()) IN ('ASM', 'RBM', 'SENIOR_MANAGER', 'CEO')
    AND set_by_user_id = (SELECT app.current_user_id())
    AND mr_user_id IN (SELECT app.my_subtree_user_ids())
    AND EXISTS (
      SELECT 1 FROM public.users AS u
      WHERE u.id = mr_monthly_targets.mr_user_id AND u.role = 'MR'
    )
  );--> statement-breakpoint

REVOKE ALL ON TABLE public.mr_monthly_targets FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE public.mr_monthly_targets FROM app_request;--> statement-breakpoint
GRANT SELECT ON TABLE public.mr_monthly_targets TO app_request;--> statement-breakpoint
GRANT INSERT (
  mr_user_id, month_year, pob_target, doctor_call_target, chemist_call_target, set_by_user_id
) ON TABLE public.mr_monthly_targets TO app_request;--> statement-breakpoint
GRANT UPDATE (
  pob_target, doctor_call_target, chemist_call_target, set_by_user_id, updated_at
) ON TABLE public.mr_monthly_targets TO app_request;--> statement-breakpoint

DO $$
BEGIN
  IF NOT (SELECT c.relrowsecurity AND c.relforcerowsecurity FROM pg_class AS c WHERE c.oid = 'public.mr_monthly_targets'::regclass) THEN
    RAISE EXCEPTION '0021: RLS not enabled and forced on mr_monthly_targets';
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'mr_monthly_targets') <> 4 THEN
    RAISE EXCEPTION '0021: expected 4 policies on mr_monthly_targets';
  END IF;
  IF NOT has_table_privilege('app_request', 'public.mr_monthly_targets', 'SELECT')
     OR has_table_privilege('app_request', 'public.mr_monthly_targets', 'DELETE')
     OR NOT has_column_privilege('app_request', 'public.mr_monthly_targets', 'pob_target', 'INSERT')
     OR NOT has_column_privilege('app_request', 'public.mr_monthly_targets', 'pob_target', 'UPDATE')
     OR NOT has_column_privilege('app_request', 'public.mr_monthly_targets', 'updated_at', 'UPDATE')
     OR has_column_privilege('app_request', 'public.mr_monthly_targets', 'mr_user_id', 'UPDATE')
     OR has_column_privilege('app_request', 'public.mr_monthly_targets', 'created_at', 'UPDATE')
     OR has_table_privilege('app_reporting', 'public.mr_monthly_targets', 'SELECT')
     OR has_table_privilege('app_import_matcher', 'public.mr_monthly_targets', 'SELECT')
     OR has_table_privilege('app_admin', 'public.mr_monthly_targets', 'SELECT') THEN
    RAISE EXCEPTION '0021: mr_monthly_targets privileges are wrong';
  END IF;
END
$$;
