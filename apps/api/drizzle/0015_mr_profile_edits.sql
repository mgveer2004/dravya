-- 0015: MR profile edits (3 tiers) on doctors / chemists.
--
-- Until now only the ASM could edit an entity. The MR now edits a narrow set of profile fields:
--   - Always editable: phone, whatsapp_number, email (+ opd_window on doctors); clearing to NULL is allowed.
--   - Fill-once: category, gender, medical_reg_number (doctors) / drug_license_number (chemists). Settable only
--     while the stored value is empty; once set only the ASM changes it (SQLSTATE DV409 -> 409 FIELD_ALREADY_SET).
--   - Everything else stays locked for the MR (42501).
-- The MR may edit ACTIVE / INACTIVE rows of their assigned Areas, and their own PENDING_APPROVAL /
-- PIN_REDROP_REQUIRED submissions. REJECTED rows are never editable by the MR.
-- The ASM's editable set gains the 0014 profile columns (category, gender, opd_window, whatsapp_number).

-- -----------------------------------------------------------------------------
-- 1. Column grants (UPDATE only; every other MR column stays ungranted or locked by the guard).
-- -----------------------------------------------------------------------------
GRANT UPDATE (phone, whatsapp_number, email, opd_window, category, gender, medical_reg_number)
  ON public.doctors TO app_request;--> statement-breakpoint
GRANT UPDATE (phone, whatsapp_number, email, drug_license_number) ON public.chemists TO app_request;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 2. UPDATE policy: the MR branch now covers profile edits. Scope only; the guard decides which columns.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['doctors', 'chemists'] LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', t || '_request_update', t);
    EXECUTE format($p$
      CREATE POLICY %1$I ON public.%2$I FOR UPDATE TO app_request
      USING (
        micro_area_id IN (SELECT app.my_micro_area_ids())
        AND (
          (SELECT app.current_app_role()) = 'ASM'
          OR ((SELECT app.current_app_role()) = 'RBM' AND status = 'PENDING_APPROVAL'
              AND created_by IN (SELECT app.my_subtree_user_ids()))
          OR ((SELECT app.current_app_role()) = 'MR'
              AND (status::text IN ('ACTIVE', 'INACTIVE')
                   OR (created_by = (SELECT app.current_user_id())
                       AND status::text IN ('PENDING_APPROVAL', 'PIN_REDROP_REQUIRED'))))
          OR (SELECT app.current_app_role()) = 'CEO'
        )
      )
      WITH CHECK (
        micro_area_id IN (SELECT app.my_micro_area_ids())
        AND (
          (SELECT app.current_app_role()) = 'ASM'
          OR ((SELECT app.current_app_role()) = 'RBM' AND status::text IN ('ACTIVE', 'REJECTED'))
          OR ((SELECT app.current_app_role()) = 'MR'
              AND (status::text IN ('ACTIVE', 'INACTIVE')
                   OR (created_by = (SELECT app.current_user_id())
                       AND status::text IN ('PENDING_APPROVAL', 'PIN_REDROP_REQUIRED'))))
          OR ((SELECT app.current_app_role()) = 'CEO' AND status::text IN ('ACTIVE', 'INACTIVE'))
        )
      )$p$, t || '_request_update', t);
  END LOOP;
END
$$;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 3. guard_entity_update: the 0011 body plus the MR plain-edit branch and the wider ASM editable set.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.guard_entity_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_old text := OLD.status::text;
  v_new text := NEW.status::text;
  v_uid uuid;
  v_role text;
  v_manager uuid;
  v_changed text[];
  v_cs_changed boolean := false;
  v_editable text[] := ARRAY[
    'phone', 'email', 'specialty', 'qualification', 'clinic_name', 'timings', 'date_of_birth',
    'medical_reg_number', 'linked_doctor_id', 'drug_license_number', 'owner_name', 'address',
    'category', 'gender', 'opd_window', 'whatsapp_number'
  ];
  v_mr_editable text[];
  v_fill_once text[];
  v_column text;
BEGIN
  IF current_user IN ('postgres', 'app_admin') THEN
    RETURN NEW;
  END IF;

  v_uid := app.current_user_id();
  v_role := app.current_app_role();
  IF v_uid IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'No signed session' USING ERRCODE = '42501';
  END IF;

  -- Customer lifecycle (chemists only): ASM, NEW -> EXISTING, server-stamped.
  IF TG_TABLE_NAME = 'chemists' THEN
    IF NEW.customer_status IS DISTINCT FROM OLD.customer_status THEN
      IF v_role <> 'ASM' OR OLD.customer_status <> 'NEW' OR NEW.customer_status <> 'EXISTING' THEN
        RAISE EXCEPTION 'CUSTOMER_STATUS_ASM_ONE_WAY' USING ERRCODE = '42501',
          HINT = 'Only the ASM may mark a NEW chemist as EXISTING; it cannot be reversed.';
      END IF;
      v_cs_changed := true;
      NEW.converted_to_existing_at := now();
    ELSE
      NEW.converted_to_existing_at := OLD.converted_to_existing_at;
    END IF;
  END IF;

  -- Generated columns are not recomputed yet in a BEFORE trigger; code is guarded by its own trigger.
  SELECT coalesce(array_agg(n.key), ARRAY[]::text[]) INTO v_changed
  FROM jsonb_each(to_jsonb(NEW)) AS n
  JOIN jsonb_each(to_jsonb(OLD)) AS o ON o.key = n.key
  WHERE n.value IS DISTINCT FROM o.value
    AND n.key NOT IN ('updated_at', 'location', 'code', 'customer_status', 'converted_to_existing_at')
    AND n.key NOT LIKE 'normalized\_%';

  SELECT u.manager_id INTO v_manager FROM public.users AS u WHERE u.id = OLD.created_by;

  IF v_old = v_new THEN
    -- MR profile edits: contact channels any time, fill-once fields only while empty, nothing else.
    IF v_role = 'MR' THEN
      IF NOT (v_old IN ('ACTIVE', 'INACTIVE')
              OR (v_old IN ('PENDING_APPROVAL', 'PIN_REDROP_REQUIRED') AND v_uid = OLD.created_by)) THEN
        RAISE EXCEPTION 'A % row in % cannot be edited by the MR', TG_TABLE_NAME, v_old USING ERRCODE = '42501';
      END IF;
      IF TG_TABLE_NAME = 'doctors' THEN
        v_mr_editable := ARRAY['phone', 'whatsapp_number', 'email', 'opd_window'];
        v_fill_once := ARRAY['category', 'gender', 'medical_reg_number'];
      ELSE
        v_mr_editable := ARRAY['phone', 'whatsapp_number', 'email'];
        v_fill_once := ARRAY['drug_license_number'];
      END IF;
      IF NOT v_changed <@ (v_mr_editable || v_fill_once) THEN
        RAISE EXCEPTION 'Locked column(s) for the MR on a % row: %', TG_TABLE_NAME,
          array_to_string(ARRAY(SELECT unnest(v_changed) EXCEPT SELECT unnest(v_mr_editable || v_fill_once)), ', ')
          USING ERRCODE = '42501';
      END IF;
      FOR v_column IN SELECT unnest(v_changed) INTERSECT SELECT unnest(v_fill_once) LOOP
        IF nullif(btrim(to_jsonb(OLD) ->> v_column), '') IS NOT NULL
           OR nullif(btrim(to_jsonb(NEW) ->> v_column), '') IS NULL THEN
          RAISE EXCEPTION 'FIELD_ALREADY_SET: %', v_column USING ERRCODE = 'DV409',
            HINT = 'A fill-once field may be set while empty; once set only the ASM changes it.';
        END IF;
      END LOOP;
      RETURN NEW;
    END IF;

    -- Plain edits.
    IF v_role <> 'ASM' THEN
      RAISE EXCEPTION 'Only the ASM may edit a % row', TG_TABLE_NAME USING ERRCODE = '42501';
    END IF;
    IF v_old IN ('ACTIVE', 'INACTIVE') THEN
      -- Name, pin, code, visit count, territory, creator and approval stamps are locked for good.
      IF NOT v_changed <@ v_editable THEN
        RAISE EXCEPTION 'Locked column(s) on an approved % row: %', TG_TABLE_NAME, array_to_string(ARRAY(SELECT unnest(v_changed) EXCEPT SELECT unnest(v_editable)), ', ')
          USING ERRCODE = '42501';
      END IF;
    ELSIF v_old = 'PENDING_APPROVAL' THEN
      IF OLD.submitted_by_role::text <> 'MR' THEN
        RAISE EXCEPTION 'Only a Medical Representative submission may be edited by the ASM' USING ERRCODE = '42501';
      END IF;
      IF NOT v_changed <@ (v_editable || TG_ARGV[0]) THEN
        RAISE EXCEPTION 'Locked column(s) on a pending % row: %', TG_TABLE_NAME, array_to_string(ARRAY(SELECT unnest(v_changed) EXCEPT SELECT unnest(v_editable || TG_ARGV[0])), ', ')
          USING ERRCODE = '42501';
      END IF;
    ELSE
      RAISE EXCEPTION 'A % row in % cannot be edited', TG_TABLE_NAME, v_old USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- Status transitions.
  IF v_cs_changed AND NOT (v_old = 'PENDING_APPROVAL' AND v_new = 'ACTIVE') THEN
    RAISE EXCEPTION 'CUSTOMER_STATUS_ONLY_ON_EDIT_OR_APPROVAL' USING ERRCODE = '42501',
      HINT = 'customer_status may change on a plain edit or on the ASM approval, not on other transitions.';
  END IF;
  IF v_old = 'PENDING_APPROVAL' AND v_new IN ('ACTIVE', 'REJECTED') THEN
    IF v_uid IS DISTINCT FROM v_manager
       OR NOT ((v_role = 'ASM' AND OLD.submitted_by_role::text = 'MR') OR (v_role = 'RBM' AND OLD.submitted_by_role::text = 'ASM')) THEN
      RAISE EXCEPTION 'Only the submitter''s manager may decide this submission' USING ERRCODE = '42501';
    END IF;
    IF v_new = 'ACTIVE' THEN
      IF NEW.approved_by IS DISTINCT FROM v_uid OR NEW.approved_at IS NULL THEN
        RAISE EXCEPTION 'Approval must be stamped with the approver' USING ERRCODE = '42501';
      END IF;
      IF NOT v_changed <@ ARRAY['status', 'approved_by', 'approved_at', 'rejection_reason'] THEN
        RAISE EXCEPTION 'Approval may only change status and approval stamps' USING ERRCODE = '42501';
      END IF;
    ELSE
      IF NEW.rejection_reason IS NULL OR NOT v_changed <@ ARRAY['status', 'rejection_reason'] THEN
        RAISE EXCEPTION 'Rejection needs a reason and may only change status and reason' USING ERRCODE = '42501';
      END IF;
    END IF;
  ELSIF v_old = 'PENDING_APPROVAL' AND v_new = 'PIN_REDROP_REQUIRED' THEN
    IF v_role <> 'ASM' OR OLD.submitted_by_role::text <> 'MR' OR v_uid IS DISTINCT FROM v_manager THEN
      RAISE EXCEPTION 'Only the submitting MR''s ASM may request a pin re-drop' USING ERRCODE = '42501';
    END IF;
    IF NEW.rejection_reason IS NULL OR NOT v_changed <@ ARRAY['status', 'rejection_reason'] THEN
      RAISE EXCEPTION 'A pin re-drop request needs a reason and may only change status and reason' USING ERRCODE = '42501';
    END IF;
  ELSIF v_old = 'PIN_REDROP_REQUIRED' AND v_new = 'PENDING_APPROVAL' THEN
    IF v_role <> 'MR' OR v_uid IS DISTINCT FROM OLD.created_by THEN
      RAISE EXCEPTION 'Only the submitting MR may resubmit the pin' USING ERRCODE = '42501';
    END IF;
    IF NOT v_changed <@ ARRAY['status', 'latitude', 'longitude', 'pin_accuracy_meters', 'pin_captured_at', 'rejection_reason'] THEN
      RAISE EXCEPTION 'A pin resubmission may only change the pin' USING ERRCODE = '42501';
    END IF;
  ELSIF v_old IN ('ACTIVE', 'INACTIVE') AND v_new IN ('ACTIVE', 'INACTIVE') THEN
    IF v_role NOT IN ('ASM', 'CEO') OR NOT v_changed <@ ARRAY['status'] THEN
      RAISE EXCEPTION 'Only the ASM or CEO may (de)activate, changing nothing else' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'Illegal status transition % -> %', v_old, v_new USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.guard_entity_update() FROM PUBLIC;
