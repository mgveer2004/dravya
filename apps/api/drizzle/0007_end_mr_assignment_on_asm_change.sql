-- =============================================================================
-- Dravya 0007: an Area's MR assignment ends automatically when the Area's ASM changes.
--
-- An MR is assigned to an Area by the ASM who holds the Area's Zone. If the Area later moves to a
-- Zone owned by a different ASM, goes back to the Region tray (no Zone), its Zone is deleted, or its
-- Zone is handed to another ASM (or the ASM is removed), the old MR no longer belongs to the Area's
-- owner. The assignment is ended (unassigned_at = now(), history kept) so the new ASM sees the Area
-- as "Needs MR assignment". Moves between two Zones held by the SAME ASM leave the MR untouched.
--
-- Triggers (not API code) so every path is covered: RBM moves, ungrouping, Zone deletes, ASM
-- removal, admin fixes. unassigned_by records whoever made the change; when there is no signed
-- session (owner / pg_cron) it falls back to the assignment's original assigner so the
-- unassign_consistency CHECK (unassigned_at and unassigned_by set together) holds.
-- =============================================================================

CREATE FUNCTION app_private.areas_end_mr_assignment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_old_asm uuid;
  v_new_asm uuid;
BEGIN
  SELECT z.asm_id INTO v_old_asm FROM public.zones AS z WHERE z.id = OLD.zone_id;
  SELECT z.asm_id INTO v_new_asm FROM public.zones AS z WHERE z.id = NEW.zone_id;

  -- A deleted Zone is already gone from the lookup above, so "no Zone / no ASM now" always ends it.
  IF v_new_asm IS NULL OR v_old_asm IS DISTINCT FROM v_new_asm THEN
    UPDATE public.area_assignments AS a
    SET unassigned_at = now(),
        unassigned_by = coalesce(app.current_user_id(), a.assigned_by)
    WHERE a.area_id = NEW.id AND a.unassigned_at IS NULL;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER areas_end_mr_assignment
AFTER UPDATE OF zone_id ON public.areas
FOR EACH ROW
WHEN (OLD.zone_id IS DISTINCT FROM NEW.zone_id)
EXECUTE FUNCTION app_private.areas_end_mr_assignment();
--> statement-breakpoint

-- A Zone handed to a different ASM (or left without one) ends the assignments on all of its Areas.
CREATE FUNCTION app_private.zones_end_mr_assignments()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE public.area_assignments AS a
  SET unassigned_at = now(),
      unassigned_by = coalesce(app.current_user_id(), a.assigned_by)
  WHERE a.unassigned_at IS NULL
    AND a.area_id IN (SELECT ar.id FROM public.areas AS ar WHERE ar.zone_id = NEW.id);
  RETURN NEW;
END
$$;

CREATE TRIGGER zones_end_mr_assignments
AFTER UPDATE OF asm_id ON public.zones
FOR EACH ROW
WHEN (OLD.asm_id IS DISTINCT FROM NEW.asm_id)
EXECUTE FUNCTION app_private.zones_end_mr_assignments();

REVOKE ALL ON FUNCTION app_private.areas_end_mr_assignment(), app_private.zones_end_mr_assignments() FROM PUBLIC;
--> statement-breakpoint

DO $$
BEGIN
  IF (
    SELECT count(*) FROM pg_trigger
    WHERE NOT tgisinternal AND tgenabled = 'O'
      AND tgname IN ('areas_end_mr_assignment', 'zones_end_mr_assignments')
  ) <> 2 THEN
    RAISE EXCEPTION 'MR-assignment triggers were not created';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_proc AS p
    WHERE p.oid IN ('app_private.areas_end_mr_assignment()'::regprocedure,
                    'app_private.zones_end_mr_assignments()'::regprocedure)
      AND (has_function_privilege('public', p.oid, 'EXECUTE') OR NOT p.prosecdef
           OR NOT coalesce(EXISTS (SELECT 1 FROM unnest(p.proconfig) AS cfg WHERE cfg LIKE 'search_path=%'), false))
  ) THEN
    RAISE EXCEPTION 'MR-assignment trigger functions must be SECURITY DEFINER, pinned search_path, no PUBLIC execute';
  END IF;
END
$$;
