-- =============================================================================
-- Dravya 0013: ASM-approved Doctor <-> Chemist link requests (Mobile Step 4.3 `+ Link`).
--
-- An MR cannot link an approved doctor and chemist directly (chemists.linked_doctor_id is ASM-edit only,
-- see guard_entity_update). They file a row here instead:
--   * status starts PENDING_APPROVAL and the MR cannot write any other column;
--   * both entities must be ACTIVE, in the SAME Area, inside an Area currently assigned to the MR, and the
--     chemist must not already be linked (all enforced by the INSERT policy, not only by Express);
--   * one open request per chemist (partial unique index), so a double tap is a clean conflict;
--   * only the MR's direct ASM may approve / reject, stamped with decided_by / decided_at;
--   * SECURITY DEFINER triggers notify the ASM on creation and the MR on the decision.
-- The approval itself (setting chemists.linked_doctor_id) is a normal ASM edit done by the API in the
-- same transaction, so the existing audit log and edit guards keep applying.
--
-- Idempotent: every statement tolerates a re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.entity_link_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doctor_id uuid NOT NULL REFERENCES public.doctors (id) ON DELETE CASCADE,
  chemist_id uuid NOT NULL REFERENCES public.chemists (id) ON DELETE CASCADE,
  requested_by uuid NOT NULL REFERENCES public.users (id),
  status text NOT NULL DEFAULT 'PENDING_APPROVAL',
  decided_by uuid REFERENCES public.users (id),
  decided_at timestamptz,
  rejection_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT entity_link_requests_status_domain CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'REJECTED')),
  CONSTRAINT entity_link_requests_decision_consistency CHECK (
    (status = 'PENDING_APPROVAL') = (decided_by IS NULL AND decided_at IS NULL)
  ),
  CONSTRAINT entity_link_requests_rejection_has_reason CHECK (status <> 'REJECTED' OR rejection_reason IS NOT NULL)
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS entity_link_requests_one_pending_per_chemist
  ON public.entity_link_requests (chemist_id) WHERE status = 'PENDING_APPROVAL';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS entity_link_requests_requester_idx
  ON public.entity_link_requests (requested_by, status, created_at DESC, id DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS entity_link_requests_doctor_idx
  ON public.entity_link_requests (doctor_id) WHERE status = 'PENDING_APPROVAL';--> statement-breakpoint

ALTER TABLE public.entity_link_requests ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.entity_link_requests FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- Row-level security
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS owner_maintenance ON public.entity_link_requests;--> statement-breakpoint
CREATE POLICY owner_maintenance ON public.entity_link_requests TO postgres USING (true) WITH CHECK (true);--> statement-breakpoint

-- The requester and everyone above them (ASM, RBM, Senior Manager, CEO) read the request.
DROP POLICY IF EXISTS entity_link_requests_request_select ON public.entity_link_requests;--> statement-breakpoint
CREATE POLICY entity_link_requests_request_select ON public.entity_link_requests FOR SELECT TO app_request
  USING (requested_by IN (SELECT app.my_subtree_user_ids()));--> statement-breakpoint

DROP POLICY IF EXISTS entity_link_requests_request_insert ON public.entity_link_requests;--> statement-breakpoint
CREATE POLICY entity_link_requests_request_insert ON public.entity_link_requests FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) = 'MR'
    AND requested_by = (SELECT app.current_user_id())
    AND status = 'PENDING_APPROVAL'
    AND decided_by IS NULL
    AND decided_at IS NULL
    AND rejection_reason IS NULL
    AND EXISTS (
      SELECT 1
      FROM public.doctors AS d
      JOIN public.chemists AS c ON c.id = entity_link_requests.chemist_id
      JOIN public.micro_areas AS dm ON dm.id = d.micro_area_id
      JOIN public.micro_areas AS cm ON cm.id = c.micro_area_id
      WHERE d.id = entity_link_requests.doctor_id
        AND d.status::text = 'ACTIVE'
        AND c.status::text = 'ACTIVE'
        AND c.linked_doctor_id IS NULL
        AND dm.area_id = cm.area_id
        AND d.micro_area_id IN (SELECT app.my_micro_area_ids())
        AND c.micro_area_id IN (SELECT app.my_micro_area_ids())
    )
  );--> statement-breakpoint

-- Only an ASM decides, only a still-pending request, only for an MR in their own subtree (never themselves).
DROP POLICY IF EXISTS entity_link_requests_request_decide ON public.entity_link_requests;--> statement-breakpoint
CREATE POLICY entity_link_requests_request_decide ON public.entity_link_requests FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) = 'ASM'
    AND status = 'PENDING_APPROVAL'
    AND requested_by <> (SELECT app.current_user_id())
    AND requested_by IN (SELECT app.my_subtree_user_ids())
  )
  WITH CHECK (
    (SELECT app.current_app_role()) = 'ASM'
    AND status IN ('APPROVED', 'REJECTED')
    AND decided_by = (SELECT app.current_user_id())
    AND decided_at IS NOT NULL
  );--> statement-breakpoint

DROP POLICY IF EXISTS entity_link_requests_admin_select ON public.entity_link_requests;--> statement-breakpoint
CREATE POLICY entity_link_requests_admin_select ON public.entity_link_requests FOR SELECT TO app_admin USING (true);--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- Grants: the MR can name only the two parties; the ASM can only stamp the decision.
-- -----------------------------------------------------------------------------
REVOKE ALL ON public.entity_link_requests FROM PUBLIC;--> statement-breakpoint
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_reporting', 'app_import_matcher'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON public.entity_link_requests FROM %I', r);
    END IF;
  END LOOP;
END
$$;--> statement-breakpoint
GRANT SELECT ON public.entity_link_requests TO app_request, app_admin;--> statement-breakpoint
GRANT INSERT (doctor_id, chemist_id, requested_by) ON public.entity_link_requests TO app_request;--> statement-breakpoint
GRANT UPDATE (status, decided_by, decided_at, rejection_reason) ON public.entity_link_requests TO app_request;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- Notifications (written by SECURITY DEFINER code only; app_request cannot insert them)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.notify_link_request_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_doctor text;
  v_chemist text;
  v_requester text;
  v_manager uuid;
  v_meta jsonb;
BEGIN
  SELECT d.full_name INTO v_doctor FROM public.doctors AS d WHERE d.id = NEW.doctor_id;
  SELECT c.name INTO v_chemist FROM public.chemists AS c WHERE c.id = NEW.chemist_id;
  SELECT u.full_name, u.manager_id INTO v_requester, v_manager FROM public.users AS u WHERE u.id = NEW.requested_by;
  v_meta := jsonb_build_object('link_request_id', NEW.id, 'doctor_id', NEW.doctor_id, 'chemist_id', NEW.chemist_id);

  IF TG_OP = 'INSERT' THEN
    IF v_manager IS NOT NULL THEN
      INSERT INTO public.notifications (user_id, type, title, body, metadata)
      VALUES (v_manager, 'ENTITY_LINK_REQUESTED', 'Chemist link awaiting your approval',
              format('%s asked to link chemist "%s" to Dr. %s.', v_requester, v_chemist, v_doctor), v_meta);
    END IF;
  ELSIF NEW.status = 'APPROVED' AND OLD.status = 'PENDING_APPROVAL' THEN
    INSERT INTO public.notifications (user_id, type, title, body, metadata)
    VALUES (NEW.requested_by, 'ENTITY_LINK_APPROVED', 'Link approved',
            format('"%s" is now linked to Dr. %s.', v_chemist, v_doctor), v_meta);
  ELSIF NEW.status = 'REJECTED' AND OLD.status = 'PENDING_APPROVAL' THEN
    INSERT INTO public.notifications (user_id, type, title, body, metadata)
    VALUES (NEW.requested_by, 'ENTITY_LINK_REJECTED', 'Link rejected',
            format('Linking "%s" to Dr. %s was rejected: %s', v_chemist, v_doctor, NEW.rejection_reason), v_meta);
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION app_private.notify_link_request_event() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER IF EXISTS entity_link_requests_notify ON public.entity_link_requests;--> statement-breakpoint
CREATE TRIGGER entity_link_requests_notify
AFTER INSERT OR UPDATE ON public.entity_link_requests
FOR EACH ROW EXECUTE FUNCTION app_private.notify_link_request_event();--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- Invariants: fail the migration if the privilege model does not hold
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class AS c WHERE c.oid = 'public.entity_link_requests'::regclass
                 AND c.relrowsecurity AND c.relforcerowsecurity) THEN
    RAISE EXCEPTION 'entity_link_requests lacks ENABLE + FORCE RLS';
  END IF;
  IF has_table_privilege('app_request', 'public.entity_link_requests', 'DELETE')
     OR has_column_privilege('app_request', 'public.entity_link_requests', 'status', 'INSERT')
     OR has_column_privilege('app_request', 'public.entity_link_requests', 'doctor_id', 'UPDATE')
     OR has_column_privilege('app_request', 'public.entity_link_requests', 'chemist_id', 'UPDATE')
     OR has_column_privilege('app_request', 'public.entity_link_requests', 'requested_by', 'UPDATE')
     OR has_table_privilege('app_reporting', 'public.entity_link_requests', 'SELECT')
     OR has_table_privilege('app_import_matcher', 'public.entity_link_requests', 'SELECT') THEN
    RAISE EXCEPTION 'entity_link_requests privilege model violated';
  END IF;
END
$$;
