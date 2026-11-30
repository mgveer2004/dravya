-- =============================================================================
-- Dravya 0009: doctors & chemists lifecycle, two-level approvals, same-RBM multi-clinic matching,
-- in-app notifications.
--
--   * Permanent codes (DHC26HCPA0001 / DHC26PHRA0001) are stamped ONLY when a row first becomes
--     ACTIVE. PENDING_APPROVAL / PIN_REDROP_REQUIRED / REJECTED rows have code NULL, so a rejected
--     submission never burns a sequence number. NULL <-> ACTIVE/INACTIVE is a CHECK, not a convention.
--   * entity_status gains PIN_REDROP_REQUIRED and INACTIVE. ALTER TYPE ... ADD VALUE runs inside the
--     drizzle migration transaction, where the new labels cannot be USED until it commits; every
--     expression below therefore compares status::text (or only old labels), never the new labels
--     as enum literals. PL/pgSQL bodies are parsed lazily, so they are safe.
--   * Post-approval anti-collusion: a BEFORE UPDATE guard makes name / pin / code / visit count
--     immutable for app_request once a row is ACTIVE or INACTIVE (only app_admin and the owner, i.e. the
--     developer relocation CLI and SECURITY DEFINER maintenance, may move a pin). The same guard is a
--     state machine for status transitions and a column allow-list per transition and per actor.
--   * Approval authority: MR submissions are decided by the MR's ASM, ASM submissions by the ASM's RBM
--     (creator's manager). An ASM can never approve their own submission; an RBM cannot touch MR rows.
--   * identity_group_id (hidden multi-clinic link) is granted to nobody on the request path.
--   * Same-RBM match detector: SECURITY DEFINER trigger, exact normalized NAME + (REG and/or DOB),
--     never across RBMs, REJECTED rows excluded, one PENDING review per canonical pair.
--   * notifications are written only by SECURITY DEFINER triggers and app_admin; users read and mark
--     read only their own.
-- =============================================================================

ALTER TYPE public.entity_status ADD VALUE IF NOT EXISTS 'PIN_REDROP_REQUIRED';
--> statement-breakpoint
ALTER TYPE public.entity_status ADD VALUE IF NOT EXISTS 'INACTIVE';
--> statement-breakpoint
ALTER TYPE public.entity_approval_action ADD VALUE IF NOT EXISTS 'PIN_REDROP_REQUESTED';
--> statement-breakpoint
ALTER TYPE public.entity_approval_action ADD VALUE IF NOT EXISTS 'STATUS_CHANGED';
--> statement-breakpoint
ALTER TYPE public.entity_approval_action ADD VALUE IF NOT EXISTS 'RELOCATED';
--> statement-breakpoint

CREATE TYPE public.doctor_match_criteria AS ENUM ('NAME_REG_DOB', 'NAME_REG', 'NAME_DOB');
--> statement-breakpoint
CREATE TYPE public.doctor_match_status AS ENUM ('PENDING', 'CONFIRMED_SAME', 'NOT_SAME');
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 1. Retire the insert-time code trigger and the blanket code-immutability trigger
-- -----------------------------------------------------------------------------
DROP TRIGGER doctors_assign_code ON public.doctors;
DROP TRIGGER chemists_assign_code ON public.chemists;
DROP TRIGGER doctors_code_immutable ON public.doctors;
DROP TRIGGER chemists_code_immutable ON public.chemists;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 2. Doctors: new columns, generated normalizations, nullable code
-- -----------------------------------------------------------------------------
ALTER TABLE public.doctors
  ALTER COLUMN code DROP NOT NULL,
  ADD COLUMN email text,
  ADD COLUMN qualification text,
  ADD COLUMN timings text,
  ADD COLUMN clinic_name text,
  ADD COLUMN date_of_birth date,
  ADD COLUMN medical_reg_number text,
  ADD COLUMN identity_group_id uuid,
  ADD COLUMN submitted_by_role public.user_role,
  ADD COLUMN normalized_name text GENERATED ALWAYS AS (
    btrim(regexp_replace(regexp_replace(lower(btrim(full_name)), '^(dr|doctor)[. ]+', ''), '[^[:alnum:]]+', ' ', 'g'))
  ) STORED,
  ADD COLUMN normalized_clinic_name text GENERATED ALWAYS AS (
    btrim(regexp_replace(lower(clinic_name), '[^[:alnum:]]+', ' ', 'g'))
  ) STORED,
  ADD COLUMN normalized_reg_number text GENERATED ALWAYS AS (
    upper(regexp_replace(medical_reg_number, '[^[:alnum:]]', '', 'g'))
  ) STORED;
--> statement-breakpoint
UPDATE public.doctors AS d SET submitted_by_role = u.role FROM public.users AS u WHERE u.id = d.created_by;
--> statement-breakpoint
UPDATE public.doctors SET code = NULL WHERE status = 'PENDING_APPROVAL' OR status = 'REJECTED';
--> statement-breakpoint
ALTER TABLE public.doctors
  ALTER COLUMN submitted_by_role SET NOT NULL,
  ADD CONSTRAINT doctors_code_matches_status CHECK ((status::text IN ('ACTIVE', 'INACTIVE')) = (code IS NOT NULL)),
  ADD CONSTRAINT doctors_dob_range CHECK (date_of_birth IS NULL OR date_of_birth BETWEEN DATE '1900-01-01' AND DATE '2100-01-01');
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 3. Chemists
-- -----------------------------------------------------------------------------
ALTER TABLE public.chemists
  ALTER COLUMN code DROP NOT NULL,
  ADD COLUMN email text,
  ADD COLUMN timings text,
  ADD COLUMN drug_license_number text,
  ADD COLUMN submitted_by_role public.user_role,
  ADD COLUMN normalized_name text GENERATED ALWAYS AS (
    btrim(regexp_replace(lower(name), '[^[:alnum:]]+', ' ', 'g'))
  ) STORED;
--> statement-breakpoint
UPDATE public.chemists AS c SET submitted_by_role = u.role FROM public.users AS u WHERE u.id = c.created_by;
--> statement-breakpoint
UPDATE public.chemists SET code = NULL WHERE status = 'PENDING_APPROVAL' OR status = 'REJECTED';
--> statement-breakpoint
ALTER TABLE public.chemists
  ALTER COLUMN submitted_by_role SET NOT NULL,
  ADD CONSTRAINT chemists_code_matches_status CHECK ((status::text IN ('ACTIVE', 'INACTIVE')) = (code IS NOT NULL)),
  ADD CONSTRAINT chemists_drug_license_format CHECK (
    drug_license_number IS NULL OR (drug_license_number = upper(btrim(drug_license_number)) AND length(drug_license_number) BETWEEN 3 AND 40)
  );
--> statement-breakpoint

-- Duplicate guards live in the database so they hold regardless of what the caller's RLS can see
-- (an MR cannot see a pending submission an ASM made in the same Micro-Area). REJECTED rows free the slot.
CREATE UNIQUE INDEX doctors_micro_area_name_clinic_key
  ON public.doctors (micro_area_id, normalized_name, normalized_clinic_name)
  WHERE status <> 'REJECTED' AND normalized_clinic_name IS NOT NULL;
CREATE UNIQUE INDEX doctors_micro_area_name_reg_key
  ON public.doctors (micro_area_id, normalized_name, normalized_reg_number)
  WHERE status <> 'REJECTED' AND normalized_reg_number IS NOT NULL;
CREATE UNIQUE INDEX doctors_micro_area_name_dob_key
  ON public.doctors (micro_area_id, normalized_name, date_of_birth)
  WHERE status <> 'REJECTED' AND date_of_birth IS NOT NULL;
CREATE UNIQUE INDEX chemists_micro_area_name_key
  ON public.chemists (micro_area_id, normalized_name)
  WHERE status <> 'REJECTED';
CREATE UNIQUE INDEX chemists_drug_license_key
  ON public.chemists ((upper(btrim(drug_license_number))))
  WHERE status <> 'REJECTED' AND drug_license_number IS NOT NULL;
CREATE INDEX doctors_normalized_name_idx ON public.doctors (normalized_name) WHERE status <> 'REJECTED';
CREATE INDEX doctors_identity_group_idx ON public.doctors (identity_group_id) WHERE identity_group_id IS NOT NULL;
CREATE INDEX doctors_status_created_by_idx ON public.doctors (status, created_by);
CREATE INDEX chemists_status_created_by_idx ON public.chemists (status, created_by);
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 4. New tables
-- -----------------------------------------------------------------------------
CREATE TABLE public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  type text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notifications_type_format CHECK (type ~ '^[A-Z][A-Z_]*$'),
  CONSTRAINT notifications_metadata_is_object CHECK (jsonb_typeof(metadata) = 'object')
);
CREATE INDEX notifications_user_created_idx ON public.notifications (user_id, created_at DESC, id DESC);
CREATE INDEX notifications_user_unread_idx ON public.notifications (user_id) WHERE read_at IS NULL;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- One review per unordered pair of doctors; (doctor_a_id < doctor_b_id) is the canonical order.
CREATE TABLE public.doctor_match_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rbm_id uuid NOT NULL REFERENCES public.users (id),
  doctor_a_id uuid NOT NULL REFERENCES public.doctors (id) ON DELETE CASCADE,
  doctor_b_id uuid NOT NULL REFERENCES public.doctors (id) ON DELETE CASCADE,
  match_criteria public.doctor_match_criteria NOT NULL,
  status public.doctor_match_status NOT NULL DEFAULT 'PENDING',
  decided_by uuid REFERENCES public.users (id),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT doctor_match_reviews_pair_key UNIQUE (doctor_a_id, doctor_b_id),
  CONSTRAINT doctor_match_reviews_canonical_order CHECK (doctor_a_id < doctor_b_id),
  CONSTRAINT doctor_match_reviews_decision_consistency CHECK (
    (status = 'PENDING') = (decided_by IS NULL AND decided_at IS NULL)
  )
);
CREATE INDEX doctor_match_reviews_rbm_idx ON public.doctor_match_reviews (rbm_id, status, created_at DESC, id DESC);
CREATE INDEX doctor_match_reviews_doctor_b_idx ON public.doctor_match_reviews (doctor_b_id);
ALTER TABLE public.doctor_match_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.doctor_match_reviews FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 5. Code stamping at approval, code immutability afterwards
-- -----------------------------------------------------------------------------
-- TG_ARGV: [0] type infix (HCP / PHR), [1] sequence. BEFORE INSERT OR UPDATE OF status.
-- The first time a row is ACTIVE/INACTIVE (INSERT as such, or PENDING -> ACTIVE) it draws the next
-- number; otherwise code stays NULL. A stamped code is carried over untouched on every later update.
CREATE OR REPLACE FUNCTION app_private.assign_entity_code()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_n bigint;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.code IS NOT NULL THEN
    NEW.code := OLD.code;
    RETURN NEW;
  END IF;

  IF NEW.status::text NOT IN ('ACTIVE', 'INACTIVE') THEN
    NEW.code := NULL;
    RETURN NEW;
  END IF;

  v_n := nextval(TG_ARGV[1]::regclass);
  NEW.code := 'DHC'
    || to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YY')
    || TG_ARGV[0]
    || chr(65 + ((v_n - 1) / 9999)::int)
    || lpad((((v_n - 1) % 9999) + 1)::text, 4, '0');
  RETURN NEW;
END
$$;

CREATE TRIGGER doctors_assign_code
BEFORE INSERT OR UPDATE OF status ON public.doctors
FOR EACH ROW EXECUTE FUNCTION app_private.assign_entity_code('HCP', 'app.doctor_code_seq');
CREATE TRIGGER chemists_assign_code
BEFORE INSERT OR UPDATE OF status ON public.chemists
FOR EACH ROW EXECUTE FUNCTION app_private.assign_entity_code('PHR', 'app.chemist_code_seq');

-- A NULL code may become a value (by the trigger above); a value may never change or disappear.
CREATE FUNCTION app_private.reject_entity_code_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.code IS NOT NULL AND NEW.code IS DISTINCT FROM OLD.code THEN
    RAISE EXCEPTION '%.code is immutable once stamped', TG_TABLE_NAME USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER doctors_code_immutable
BEFORE UPDATE ON public.doctors
FOR EACH ROW EXECUTE FUNCTION app_private.reject_entity_code_change();
CREATE TRIGGER chemists_code_immutable
BEFORE UPDATE ON public.chemists
FOR EACH ROW EXECUTE FUNCTION app_private.reject_entity_code_change();
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 6. Submitter stamp (never client-supplied) and the update guard
-- -----------------------------------------------------------------------------
CREATE FUNCTION app_private.stamp_entity_submitter()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  SELECT u.role INTO NEW.submitted_by_role FROM public.users AS u WHERE u.id = NEW.created_by;
  RETURN NEW;
END
$$;

CREATE TRIGGER doctors_stamp_submitter
BEFORE INSERT ON public.doctors
FOR EACH ROW EXECUTE FUNCTION app_private.stamp_entity_submitter();
CREATE TRIGGER chemists_stamp_submitter
BEFORE INSERT ON public.chemists
FOR EACH ROW EXECUTE FUNCTION app_private.stamp_entity_submitter();
--> statement-breakpoint

-- Runs as the caller (SECURITY INVOKER) so current_user is the real database role. app_admin and the
-- owner (developer relocation CLI, SECURITY DEFINER maintenance such as visit-count increments) are
-- exempt; every other role is held to this state machine and column allow-list.
-- TG_ARGV: [0] name column (full_name / name).
CREATE FUNCTION app_private.guard_entity_update()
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
  v_editable text[] := ARRAY[
    'phone', 'email', 'specialty', 'qualification', 'clinic_name', 'timings', 'date_of_birth',
    'medical_reg_number', 'linked_doctor_id', 'drug_license_number', 'owner_name', 'address'
  ];
BEGIN
  IF current_user IN ('postgres', 'app_admin') THEN
    RETURN NEW;
  END IF;

  v_uid := app.current_user_id();
  v_role := app.current_app_role();
  IF v_uid IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'No signed session' USING ERRCODE = '42501';
  END IF;

  -- Generated columns are not recomputed yet in a BEFORE trigger; code is guarded by its own trigger.
  SELECT coalesce(array_agg(n.key), ARRAY[]::text[]) INTO v_changed
  FROM jsonb_each(to_jsonb(NEW)) AS n
  JOIN jsonb_each(to_jsonb(OLD)) AS o ON o.key = n.key
  WHERE n.value IS DISTINCT FROM o.value
    AND n.key NOT IN ('updated_at', 'location', 'code')
    AND n.key NOT LIKE 'normalized\_%';

  SELECT u.manager_id INTO v_manager FROM public.users AS u WHERE u.id = OLD.created_by;

  IF v_old = v_new THEN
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
$$;

CREATE TRIGGER doctors_guard_update
BEFORE UPDATE ON public.doctors
FOR EACH ROW EXECUTE FUNCTION app_private.guard_entity_update('full_name');
CREATE TRIGGER chemists_guard_update
BEFORE UPDATE ON public.chemists
FOR EACH ROW EXECUTE FUNCTION app_private.guard_entity_update('name');
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 7. In-app notifications for the approval workflow (recipients are derived, never client-chosen)
-- -----------------------------------------------------------------------------
-- TG_ARGV: [0] label (Doctor / Chemist), [1] name column.
CREATE FUNCTION app_private.notify_entity_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_label text := lower(TG_ARGV[0]);
  v_name text := to_jsonb(NEW) ->> TG_ARGV[1];
  v_meta jsonb := jsonb_build_object('entity_type', lower(TG_ARGV[0]), 'entity_id', NEW.id);
  v_creator_name text;
  v_creator_manager uuid;
  v_approver_name text;
  v_approver_manager uuid;
BEGIN
  SELECT u.full_name, u.manager_id INTO v_creator_name, v_creator_manager FROM public.users AS u WHERE u.id = NEW.created_by;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text = 'PENDING_APPROVAL' AND v_creator_manager IS NOT NULL THEN
      INSERT INTO public.notifications (user_id, type, title, body, metadata)
      VALUES (v_creator_manager, 'ENTITY_SUBMITTED', format('New %s awaiting your approval', v_label),
              format('%s submitted %s "%s" for approval.', v_creator_name, v_label, v_name), v_meta);
    END IF;
    RETURN NULL;
  END IF;

  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NULL;
  END IF;

  IF OLD.status::text = 'PENDING_APPROVAL' AND NEW.status::text = 'ACTIVE' THEN
    SELECT u.full_name, u.manager_id INTO v_approver_name, v_approver_manager FROM public.users AS u WHERE u.id = NEW.approved_by;
    IF NEW.created_by IS DISTINCT FROM NEW.approved_by THEN
      INSERT INTO public.notifications (user_id, type, title, body, metadata)
      VALUES (NEW.created_by, 'ENTITY_APPROVED', format('%s approved', initcap(v_label)),
              format('"%s" was approved with code %s.', v_name, NEW.code), v_meta || jsonb_build_object('code', NEW.code));
    END IF;
    -- An ASM approving an MR submission keeps the RBM informed.
    IF OLD.submitted_by_role::text = 'MR' AND v_approver_manager IS NOT NULL THEN
      INSERT INTO public.notifications (user_id, type, title, body, metadata)
      VALUES (v_approver_manager, 'ENTITY_ASM_APPROVED', format('ASM approved new %s', v_label),
              format('%s approved new %s "%s" (%s).', v_approver_name, v_label, v_name, NEW.code), v_meta || jsonb_build_object('code', NEW.code));
    END IF;
  ELSIF OLD.status::text = 'PENDING_APPROVAL' AND NEW.status::text = 'REJECTED' THEN
    INSERT INTO public.notifications (user_id, type, title, body, metadata)
    VALUES (NEW.created_by, 'ENTITY_REJECTED', format('%s rejected', initcap(v_label)),
            format('"%s" was rejected: %s', v_name, NEW.rejection_reason), v_meta);
  ELSIF OLD.status::text = 'PENDING_APPROVAL' AND NEW.status::text = 'PIN_REDROP_REQUIRED' THEN
    INSERT INTO public.notifications (user_id, type, title, body, metadata)
    VALUES (NEW.created_by, 'ENTITY_PIN_REDROP_REQUESTED', 'Please re-drop the pin',
            format('Re-drop the pin for %s "%s": %s', v_label, v_name, NEW.rejection_reason), v_meta);
  ELSIF OLD.status::text = 'PIN_REDROP_REQUIRED' AND NEW.status::text = 'PENDING_APPROVAL' AND v_creator_manager IS NOT NULL THEN
    INSERT INTO public.notifications (user_id, type, title, body, metadata)
    VALUES (v_creator_manager, 'ENTITY_PIN_RESUBMITTED', format('Pin re-dropped for %s', v_label),
            format('%s re-dropped the pin for %s "%s".', v_creator_name, v_label, v_name), v_meta);
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER doctors_notify_event
AFTER INSERT OR UPDATE OF status ON public.doctors
FOR EACH ROW EXECUTE FUNCTION app_private.notify_entity_event('Doctor', 'full_name');
CREATE TRIGGER chemists_notify_event
AFTER INSERT OR UPDATE OF status ON public.chemists
FOR EACH ROW EXECUTE FUNCTION app_private.notify_entity_event('Chemist', 'name');
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 8. Same-RBM multi-clinic match detector
-- -----------------------------------------------------------------------------
-- Fires only on exact normalized NAME plus REG and/or DOB, only between doctors in Regions held by the
-- SAME RBM (a different RBM never matches), never for REJECTED rows, and never within one Micro-Area
-- (that case is the hard duplicate guard). One PENDING review per canonical pair; ASMs get a privacy-safe
-- alert naming only their own doctor; the RBM gets the review.
CREATE FUNCTION app_private.detect_doctor_matches()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_rbm uuid;
  v_asm_new uuid;
  v_asm_other uuid;
  v_other record;
  v_reg boolean;
  v_dob boolean;
  v_criteria public.doctor_match_criteria;
  v_review uuid;
  v_rows integer;
BEGIN
  IF NEW.status::text = 'REJECTED' OR (NEW.normalized_reg_number IS NULL AND NEW.date_of_birth IS NULL) THEN
    RETURN NULL;
  END IF;

  SELECT rra.rbm_id, z.asm_id INTO v_rbm, v_asm_new
  FROM public.micro_areas AS m
  JOIN public.areas AS a ON a.id = m.area_id
  JOIN public.region_rbm_assignments AS rra ON rra.city_id = a.city_id
  LEFT JOIN public.zones AS z ON z.id = a.zone_id
  WHERE m.id = NEW.micro_area_id;
  IF v_rbm IS NULL THEN
    RETURN NULL;
  END IF;

  -- Serialize per RBM so two concurrent submissions of the same doctor cannot both miss each other.
  PERFORM pg_advisory_xact_lock(hashtext('doctor-match:' || v_rbm::text));

  FOR v_other IN
    SELECT y.id, y.date_of_birth, y.normalized_reg_number, z.asm_id
    FROM public.doctors AS y
    JOIN public.micro_areas AS ym ON ym.id = y.micro_area_id
    JOIN public.areas AS ya ON ya.id = ym.area_id
    JOIN public.region_rbm_assignments AS yr ON yr.city_id = ya.city_id AND yr.rbm_id = v_rbm
    LEFT JOIN public.zones AS z ON z.id = ya.zone_id
    WHERE y.id <> NEW.id
      AND y.status <> 'REJECTED'
      AND y.micro_area_id <> NEW.micro_area_id
      AND y.normalized_name = NEW.normalized_name
      AND (
        (NEW.normalized_reg_number IS NOT NULL AND y.normalized_reg_number = NEW.normalized_reg_number)
        OR (NEW.date_of_birth IS NOT NULL AND y.date_of_birth = NEW.date_of_birth)
      )
  LOOP
    v_reg := NEW.normalized_reg_number IS NOT NULL AND v_other.normalized_reg_number = NEW.normalized_reg_number;
    v_dob := NEW.date_of_birth IS NOT NULL AND v_other.date_of_birth = NEW.date_of_birth;
    v_criteria := CASE WHEN v_reg AND v_dob THEN 'NAME_REG_DOB' WHEN v_reg THEN 'NAME_REG' ELSE 'NAME_DOB' END;

    INSERT INTO public.doctor_match_reviews (rbm_id, doctor_a_id, doctor_b_id, match_criteria)
    VALUES (v_rbm, least(NEW.id, v_other.id), greatest(NEW.id, v_other.id), v_criteria)
    ON CONFLICT (doctor_a_id, doctor_b_id) DO NOTHING
    RETURNING id INTO v_review;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    CONTINUE WHEN v_rows = 0;

    v_asm_other := v_other.asm_id;
    INSERT INTO public.notifications (user_id, type, title, body, metadata)
    VALUES (v_rbm, 'DOCTOR_MATCH_REVIEW', 'Possible multi-clinic doctor to review',
            'The same doctor may practise at two clinics in your Regions. Please review.',
            jsonb_build_object('review_id', v_review));

    IF v_asm_new IS NOT NULL AND v_asm_new IS NOT DISTINCT FROM v_asm_other THEN
      INSERT INTO public.notifications (user_id, type, title, body, metadata)
      VALUES (v_asm_new, 'DOCTOR_MATCH_ASM_ALERT', 'Possible multi-clinic doctor',
              'Possible same doctor found at another clinic — please contact RBM',
              jsonb_build_object('doctor_ids', jsonb_build_array(NEW.id, v_other.id)));
    ELSE
      IF v_asm_new IS NOT NULL THEN
        INSERT INTO public.notifications (user_id, type, title, body, metadata)
        VALUES (v_asm_new, 'DOCTOR_MATCH_ASM_ALERT', 'Possible multi-clinic doctor',
                'Possible same doctor found at another clinic — please contact RBM',
                jsonb_build_object('doctor_ids', jsonb_build_array(NEW.id)));
      END IF;
      IF v_asm_other IS NOT NULL THEN
        INSERT INTO public.notifications (user_id, type, title, body, metadata)
        VALUES (v_asm_other, 'DOCTOR_MATCH_ASM_ALERT', 'Possible multi-clinic doctor',
                'Possible same doctor found at another clinic — please contact RBM',
                jsonb_build_object('doctor_ids', jsonb_build_array(v_other.id)));
      END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;

CREATE TRIGGER doctors_detect_matches
AFTER INSERT OR UPDATE OF status, full_name, date_of_birth, medical_reg_number ON public.doctors
FOR EACH ROW WHEN (NEW.status <> 'REJECTED')
EXECUTE FUNCTION app_private.detect_doctor_matches();
--> statement-breakpoint

-- The RBM's Yes / No. CONFIRMED_SAME links both rows (and any group either already belongs to) under one
-- identity_group_id, which no request-path role can read or write. Both clinic records stay separate.
CREATE FUNCTION app.decide_doctor_match(p_review_id uuid, p_decision text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_uid uuid := app.current_user_id();
  v_review public.doctor_match_reviews%ROWTYPE;
  v_group uuid;
BEGIN
  IF v_uid IS NULL OR app.current_app_role() IS DISTINCT FROM 'RBM' THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = 'DV403';
  END IF;
  IF p_decision NOT IN ('CONFIRMED_SAME', 'NOT_SAME') THEN
    RAISE EXCEPTION 'INVALID_DECISION' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_review FROM public.doctor_match_reviews AS r WHERE r.id = p_review_id AND r.rbm_id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MATCH_NOT_FOUND' USING ERRCODE = 'DV404';
  END IF;
  IF v_review.status <> 'PENDING' THEN
    RAISE EXCEPTION 'MATCH_ALREADY_DECIDED' USING ERRCODE = 'DV409';
  END IF;

  UPDATE public.doctor_match_reviews
  SET status = p_decision::public.doctor_match_status, decided_by = v_uid, decided_at = now()
  WHERE id = v_review.id;

  IF p_decision = 'CONFIRMED_SAME' THEN
    SELECT coalesce(
      (SELECT d.identity_group_id FROM public.doctors AS d WHERE d.id IN (v_review.doctor_a_id, v_review.doctor_b_id) AND d.identity_group_id IS NOT NULL ORDER BY d.identity_group_id LIMIT 1),
      gen_random_uuid()
    ) INTO v_group;
    UPDATE public.doctors AS d
    SET identity_group_id = v_group
    WHERE d.id IN (v_review.doctor_a_id, v_review.doctor_b_id)
       OR d.identity_group_id IN (
         SELECT x.identity_group_id FROM public.doctors AS x
         WHERE x.id IN (v_review.doctor_a_id, v_review.doctor_b_id) AND x.identity_group_id IS NOT NULL
       );
  END IF;
  RETURN v_review.id;
END
$$;
--> statement-breakpoint

-- Functions are reachable only through triggers, except decide_doctor_match (verifies RBM itself).
REVOKE ALL ON FUNCTION
  app_private.assign_entity_code(), app_private.reject_entity_code_change(), app_private.stamp_entity_submitter(),
  app_private.guard_entity_update(), app_private.notify_entity_event(), app_private.detect_doctor_matches(),
  app.decide_doctor_match(uuid, text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.decide_doctor_match(uuid, text) TO app_request;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 9. Row-level security
-- -----------------------------------------------------------------------------
-- micro_areas had no owner policy, so SECURITY DEFINER code running as the owner could not read it
-- on platforms where postgres lacks BYPASSRLS (see 0001 "Owner maintenance").
CREATE POLICY owner_maintenance ON public.micro_areas TO postgres USING (true) WITH CHECK (true);
CREATE POLICY owner_maintenance ON public.notifications TO postgres USING (true) WITH CHECK (true);
CREATE POLICY owner_maintenance ON public.doctor_match_reviews TO postgres USING (true) WITH CHECK (true);
--> statement-breakpoint

DROP POLICY doctors_request_select ON public.doctors;
DROP POLICY doctors_request_insert ON public.doctors;
DROP POLICY doctors_asm_update ON public.doctors;
DROP POLICY chemists_request_select ON public.chemists;
DROP POLICY chemists_request_insert ON public.chemists;
DROP POLICY chemists_asm_update ON public.chemists;
--> statement-breakpoint

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['doctors', 'chemists'] LOOP
    -- Active / inactive rows by territory; anything else (pending, redrop, rejected) only via the
    -- hierarchy: the submitter, their manager chain, and so on up.
    EXECUTE format($p$
      CREATE POLICY %1$I ON public.%2$I FOR SELECT TO app_request
      USING (
        (status::text IN ('ACTIVE', 'INACTIVE') AND micro_area_id IN (SELECT app.my_micro_area_ids()))
        OR created_by IN (SELECT app.my_subtree_user_ids())
      )$p$, t || '_request_select', t);

    -- MR and ASM only submit, always PENDING_APPROVAL, inside Micro-Areas of their own Areas / Zones.
    EXECUTE format($p$
      CREATE POLICY %1$I ON public.%2$I FOR INSERT TO app_request
      WITH CHECK (
        (SELECT app.current_app_role()) IN ('MR', 'ASM')
        AND created_by = (SELECT app.current_user_id())
        AND status = 'PENDING_APPROVAL'
        AND approved_by IS NULL
        AND approved_at IS NULL
        AND total_visit_count = 0
        AND micro_area_id IN (SELECT app.my_micro_area_ids())
      )$p$, t || '_request_insert', t);

    -- Scope only; who may do which transition / edit is the guard_entity_update trigger.
    EXECUTE format($p$
      CREATE POLICY %1$I ON public.%2$I FOR UPDATE TO app_request
      USING (
        micro_area_id IN (SELECT app.my_micro_area_ids())
        AND (
          (SELECT app.current_app_role()) = 'ASM'
          OR ((SELECT app.current_app_role()) = 'RBM' AND status = 'PENDING_APPROVAL'
              AND created_by IN (SELECT app.my_subtree_user_ids()))
          OR ((SELECT app.current_app_role()) = 'MR' AND created_by = (SELECT app.current_user_id())
              AND status::text = 'PIN_REDROP_REQUIRED')
          OR (SELECT app.current_app_role()) = 'CEO'
        )
      )
      WITH CHECK (
        micro_area_id IN (SELECT app.my_micro_area_ids())
        AND (
          (SELECT app.current_app_role()) = 'ASM'
          OR ((SELECT app.current_app_role()) = 'RBM' AND status::text IN ('ACTIVE', 'REJECTED'))
          OR ((SELECT app.current_app_role()) = 'MR' AND created_by = (SELECT app.current_user_id())
              AND status = 'PENDING_APPROVAL')
          OR ((SELECT app.current_app_role()) = 'CEO' AND status::text IN ('ACTIVE', 'INACTIVE'))
        )
      )$p$, t || '_request_update', t);

    -- Developer relocation CLI (app_admin): pin columns of an ACTIVE row, nothing else.
    EXECUTE format($p$
      CREATE POLICY %1$I ON public.%2$I FOR UPDATE TO app_admin
      USING (status = 'ACTIVE') WITH CHECK (status = 'ACTIVE')$p$, t || '_admin_relocate', t);
  END LOOP;
END
$$;
--> statement-breakpoint

CREATE POLICY approval_logs_admin_select ON public.entity_approval_logs FOR SELECT TO app_admin USING (true);
CREATE POLICY approval_logs_admin_insert ON public.entity_approval_logs FOR INSERT TO app_admin WITH CHECK (true);
--> statement-breakpoint

CREATE POLICY notifications_request_select ON public.notifications FOR SELECT TO app_request
  USING (user_id = (SELECT app.current_user_id()));
CREATE POLICY notifications_request_mark_read ON public.notifications FOR UPDATE TO app_request
  USING (user_id = (SELECT app.current_user_id()))
  WITH CHECK (user_id = (SELECT app.current_user_id()) AND read_at IS NOT NULL);
CREATE POLICY notifications_admin_all ON public.notifications TO app_admin USING (true) WITH CHECK (true);
--> statement-breakpoint

-- The RBM who owns the review decides it; Senior Managers and the CEO read their subtree's reviews.
-- MRs and ASMs match no row at all.
CREATE POLICY doctor_match_reviews_request_select ON public.doctor_match_reviews FOR SELECT TO app_request
  USING (
    (
      (SELECT app.current_app_role()) = 'RBM'
      AND rbm_id = (SELECT app.current_user_id())
    )
    OR (
      (SELECT app.current_app_role()) IN ('SENIOR_MANAGER', 'CEO')
      AND rbm_id IN (SELECT app.my_subtree_user_ids())
    )
  );
CREATE POLICY doctor_match_reviews_admin_select ON public.doctor_match_reviews FOR SELECT TO app_admin USING (true);
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 10. Grants
-- -----------------------------------------------------------------------------
-- Table-level SELECT / INSERT would silently cover new columns, so they are replaced by column lists
-- that leave out identity_group_id and the generated normalizations (and, for INSERT, everything a
-- trigger owns: code, submitted_by_role, approval stamps, visit count).
REVOKE SELECT, INSERT ON public.doctors, public.chemists FROM app_request;
GRANT SELECT (
  id, code, full_name, phone, email, specialty, qualification, category, facility_type, shared_pin_doctor_id,
  micro_area_id, address, clinic_name, timings, date_of_birth, medical_reg_number, latitude, longitude,
  pin_accuracy_meters, pin_captured_at, location, status, submitted_by_role, created_by, approved_by,
  approved_at, rejection_reason, total_visit_count, created_at, updated_at
) ON public.doctors TO app_request;
GRANT INSERT (
  micro_area_id, full_name, phone, email, specialty, qualification, category, facility_type, address,
  clinic_name, timings, date_of_birth, medical_reg_number, latitude, longitude, pin_accuracy_meters,
  pin_captured_at, status, created_by
) ON public.doctors TO app_request;
GRANT UPDATE (email, qualification, timings, clinic_name, date_of_birth, medical_reg_number)
  ON public.doctors TO app_request;

GRANT SELECT (
  id, code, name, owner_name, phone, email, linked_doctor_id, micro_area_id, address, timings,
  drug_license_number, latitude, longitude, pin_accuracy_meters, pin_captured_at, location, status,
  submitted_by_role, created_by, approved_by, approved_at, rejection_reason, total_visit_count,
  created_at, updated_at
) ON public.chemists TO app_request;
GRANT INSERT (
  micro_area_id, name, owner_name, phone, email, linked_doctor_id, address, timings, drug_license_number,
  latitude, longitude, pin_accuracy_meters, pin_captured_at, status, created_by
) ON public.chemists TO app_request;
GRANT UPDATE (email, timings, drug_license_number) ON public.chemists TO app_request;

GRANT SELECT ON public.notifications, public.doctor_match_reviews TO app_request;
GRANT UPDATE (read_at) ON public.notifications TO app_request;

-- app_admin: the developer relocation CLI moves pins and writes the audit entry; month-end jobs notify.
GRANT UPDATE (latitude, longitude, pin_accuracy_meters, pin_captured_at, updated_at)
  ON public.doctors, public.chemists TO app_admin;
GRANT SELECT, INSERT ON public.entity_approval_logs TO app_admin;
GRANT SELECT, INSERT ON public.notifications TO app_admin;
GRANT SELECT ON public.doctor_match_reviews TO app_admin;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 11. Invariants: fail the migration if the privilege or integrity model does not hold
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_bad text[] := ARRAY[]::text[];
  t text;
BEGIN
  IF (SELECT count(*) FROM pg_enum WHERE enumtypid = 'public.entity_status'::regtype
        AND enumlabel IN ('PENDING_APPROVAL', 'ACTIVE', 'REJECTED', 'PIN_REDROP_REQUIRED', 'INACTIVE')) <> 5 THEN
    v_bad := v_bad || 'entity_status labels'::text;
  END IF;

  FOREACH t IN ARRAY ARRAY['notifications', 'doctor_match_reviews'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class AS c WHERE c.oid = format('public.%I', t)::regclass
                   AND c.relrowsecurity AND c.relforcerowsecurity) THEN
      v_bad := v_bad || (t || ' lacks ENABLE + FORCE RLS');
    END IF;
  END LOOP;

  FOREACH t IN ARRAY ARRAY['app_request', 'app_import_matcher', 'app_reporting'] LOOP
    IF has_column_privilege(t, 'public.doctors', 'identity_group_id', 'SELECT')
       OR has_column_privilege(t, 'public.doctors', 'identity_group_id', 'INSERT')
       OR has_column_privilege(t, 'public.doctors', 'identity_group_id', 'UPDATE') THEN
      v_bad := v_bad || (t || ' can reach doctors.identity_group_id');
    END IF;
  END LOOP;
  IF has_column_privilege('app_request', 'public.doctors', 'code', 'UPDATE')
     OR has_column_privilege('app_request', 'public.chemists', 'code', 'UPDATE')
     OR has_column_privilege('app_request', 'public.doctors', 'code', 'INSERT')
     OR has_column_privilege('app_request', 'public.chemists', 'code', 'INSERT')
     OR has_column_privilege('app_request', 'public.doctors', 'total_visit_count', 'UPDATE')
     OR has_column_privilege('app_request', 'public.chemists', 'total_visit_count', 'UPDATE') THEN
    v_bad := v_bad || 'app_request can write code / total_visit_count'::text;
  END IF;
  IF has_table_privilege('app_request', 'public.doctors', 'DELETE')
     OR has_table_privilege('app_request', 'public.chemists', 'DELETE')
     OR has_table_privilege('app_request', 'public.notifications', 'INSERT')
     OR has_table_privilege('app_request', 'public.doctor_match_reviews', 'INSERT')
     OR has_table_privilege('app_request', 'public.doctor_match_reviews', 'UPDATE') THEN
    v_bad := v_bad || 'app_request holds a forbidden table privilege'::text;
  END IF;

  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN (
        'doctors_assign_code', 'chemists_assign_code', 'doctors_code_immutable', 'chemists_code_immutable',
        'doctors_stamp_submitter', 'chemists_stamp_submitter', 'doctors_guard_update', 'chemists_guard_update',
        'doctors_notify_event', 'chemists_notify_event', 'doctors_detect_matches')) <> 11 THEN
    v_bad := v_bad || 'entity triggers missing or disabled'::text;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc AS p
    WHERE p.oid IN (
      'app_private.stamp_entity_submitter()'::regprocedure, 'app_private.notify_entity_event()'::regprocedure,
      'app_private.detect_doctor_matches()'::regprocedure, 'app.decide_doctor_match(uuid, text)'::regprocedure
    ) AND (NOT p.prosecdef OR NOT coalesce(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=pg_catalog, pg_temp'])
  ) OR EXISTS (
    SELECT 1 FROM pg_proc AS p
    WHERE p.oid IN (
      'app_private.assign_entity_code()'::regprocedure, 'app_private.guard_entity_update()'::regprocedure,
      'app_private.reject_entity_code_change()'::regprocedure
    ) AND (p.prosecdef OR NOT coalesce(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=pg_catalog, pg_temp'])
  ) THEN
    v_bad := v_bad || 'entity function hygiene (SECURITY DEFINER vs INVOKER, pinned search_path)'::text;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_proc AS p
    WHERE p.oid IN (
      'app_private.assign_entity_code()'::regprocedure, 'app_private.reject_entity_code_change()'::regprocedure,
      'app_private.stamp_entity_submitter()'::regprocedure, 'app_private.guard_entity_update()'::regprocedure,
      'app_private.notify_entity_event()'::regprocedure, 'app_private.detect_doctor_matches()'::regprocedure,
      'app.decide_doctor_match(uuid, text)'::regprocedure
    ) AND has_function_privilege('public', p.oid, 'EXECUTE')
  ) THEN
    v_bad := v_bad || 'entity functions executable by PUBLIC'::text;
  END IF;

  IF cardinality(v_bad) > 0 THEN
    RAISE EXCEPTION 'Entity / approval invariants violated: %', array_to_string(v_bad, '; ');
  END IF;
END
$$;
