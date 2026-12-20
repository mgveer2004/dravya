-- =============================================================================
-- Dravya 0027: MR monthly target edit counter (Step 5.5A-2).
--
-- A target is set once (edit_count = 0) and may then be changed at most 3 times, shared by every manager writer.
-- The API increments edit_count only when a value actually changes. app_request may UPDATE edit_count but never
-- INSERT it, so every new row starts at 0. RLS policies (0021) and the no-DELETE rule are unchanged.
-- Idempotent: ADD COLUMN IF NOT EXISTS, grant re-applied.
-- =============================================================================

ALTER TABLE public.mr_monthly_targets
  ADD COLUMN IF NOT EXISTS edit_count smallint NOT NULL DEFAULT 0
  CONSTRAINT mr_monthly_targets_edit_count_check CHECK (edit_count BETWEEN 0 AND 3);--> statement-breakpoint

GRANT UPDATE (edit_count) ON TABLE public.mr_monthly_targets TO app_request;--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public.mr_monthly_targets'::regclass AND attname = 'edit_count' AND NOT attisdropped
      AND attnotnull AND atttypid = 'smallint'::regtype
  ) THEN
    RAISE EXCEPTION '0027: mr_monthly_targets.edit_count missing or wrong shape';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.mr_monthly_targets'::regclass AND conname = 'mr_monthly_targets_edit_count_check' AND contype = 'c'
  ) THEN
    RAISE EXCEPTION '0027: mr_monthly_targets_edit_count_check missing';
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'mr_monthly_targets') <> 4 THEN
    RAISE EXCEPTION '0027: expected 4 policies on mr_monthly_targets';
  END IF;
  IF NOT has_column_privilege('app_request', 'public.mr_monthly_targets', 'edit_count', 'UPDATE')
     OR has_column_privilege('app_request', 'public.mr_monthly_targets', 'edit_count', 'INSERT')
     OR has_table_privilege('app_request', 'public.mr_monthly_targets', 'DELETE')
     OR has_table_privilege('app_reporting', 'public.mr_monthly_targets', 'SELECT')
     OR has_table_privilege('app_import_matcher', 'public.mr_monthly_targets', 'SELECT')
     OR has_table_privilege('app_admin', 'public.mr_monthly_targets', 'SELECT') THEN
    RAISE EXCEPTION '0027: mr_monthly_targets edit_count privileges are wrong';
  END IF;
END
$$;
