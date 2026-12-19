-- =============================================================================
-- Dravya 0025: text-only MR <-> ASM direct messages (Option A, Pass 1).
--
-- One table; a conversation is the set of rows between one unordered pair of users.
--   * Only MR and ASM sessions may read or write; RBM, Senior Manager and CEO see nothing.
--   * A row may be written only by the sender, and only to their direct, ACTIVE counterpart:
--     an MR to the ASM that is their manager, an ASM to an MR they manage (INSERT policy).
--   * The recipient alone may stamp read_at; body and parties are never updatable; nobody deletes.
--   * (sender_id, client_uuid) is unique so a retried send is a no-op.
--   * Isolated from reporting, the import matcher, app_admin and the notifications pipeline.
--
-- Idempotent: every statement tolerates a re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.direct_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id uuid NOT NULL REFERENCES public.users (id) ON DELETE RESTRICT,
  recipient_id uuid NOT NULL REFERENCES public.users (id) ON DELETE RESTRICT,
  body text NOT NULL,
  client_uuid uuid,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT direct_messages_not_self CHECK (sender_id <> recipient_id),
  CONSTRAINT direct_messages_body_not_blank CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000),
  CONSTRAINT direct_messages_body_max_length CHECK (char_length(body) <= 2000)
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS direct_messages_pair_created_idx
  ON public.direct_messages (LEAST(sender_id, recipient_id), GREATEST(sender_id, recipient_id), created_at DESC, id DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS direct_messages_unread_idx
  ON public.direct_messages (recipient_id, sender_id) WHERE read_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS direct_messages_sender_client_uuid_uidx
  ON public.direct_messages (sender_id, client_uuid) WHERE client_uuid IS NOT NULL;--> statement-breakpoint

ALTER TABLE public.direct_messages ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.direct_messages FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- Row-level security
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS owner_maintenance ON public.direct_messages;--> statement-breakpoint
CREATE POLICY owner_maintenance ON public.direct_messages TO postgres USING (true) WITH CHECK (true);--> statement-breakpoint

DROP POLICY IF EXISTS direct_messages_request_select ON public.direct_messages;--> statement-breakpoint
CREATE POLICY direct_messages_request_select ON public.direct_messages FOR SELECT TO app_request
  USING (
    (SELECT app.current_app_role()) IN ('MR', 'ASM')
    AND (sender_id = (SELECT app.current_user_id()) OR recipient_id = (SELECT app.current_user_id()))
  );--> statement-breakpoint

DROP POLICY IF EXISTS direct_messages_request_insert ON public.direct_messages;--> statement-breakpoint
CREATE POLICY direct_messages_request_insert ON public.direct_messages FOR INSERT TO app_request
  WITH CHECK (
    (SELECT app.current_app_role()) IN ('MR', 'ASM')
    AND sender_id = (SELECT app.current_user_id())
    AND recipient_id <> sender_id
    AND EXISTS (
      SELECT 1
      FROM public.users AS s
      JOIN public.users AS r ON r.id = direct_messages.recipient_id
      WHERE s.id = direct_messages.sender_id
        AND s.status = 'ACTIVE'
        AND r.status = 'ACTIVE'
        AND (
          (s.role = 'MR' AND r.role = 'ASM' AND s.manager_id = r.id)
          OR (s.role = 'ASM' AND r.role = 'MR' AND r.manager_id = s.id)
        )
    )
  );--> statement-breakpoint

DROP POLICY IF EXISTS direct_messages_request_mark_read ON public.direct_messages;--> statement-breakpoint
CREATE POLICY direct_messages_request_mark_read ON public.direct_messages FOR UPDATE TO app_request
  USING (
    (SELECT app.current_app_role()) IN ('MR', 'ASM')
    AND recipient_id = (SELECT app.current_user_id())
  )
  WITH CHECK (
    (SELECT app.current_app_role()) IN ('MR', 'ASM')
    AND recipient_id = (SELECT app.current_user_id())
  );--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- Grants: the sender names only the parties, the text and the retry key; the recipient stamps read_at.
-- -----------------------------------------------------------------------------
REVOKE ALL ON public.direct_messages FROM PUBLIC;--> statement-breakpoint
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_reporting', 'app_import_matcher', 'app_admin', 'app_request'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON public.direct_messages FROM %I', r);
    END IF;
  END LOOP;
END
$$;--> statement-breakpoint
GRANT SELECT ON public.direct_messages TO app_request;--> statement-breakpoint
GRANT INSERT (sender_id, recipient_id, body, client_uuid) ON public.direct_messages TO app_request;--> statement-breakpoint
GRANT UPDATE (read_at) ON public.direct_messages TO app_request;--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- Invariants: fail the migration if the privilege model does not hold
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  r text;
BEGIN
  IF NOT (SELECT c.relrowsecurity AND c.relforcerowsecurity FROM pg_class AS c WHERE c.oid = 'public.direct_messages'::regclass) THEN
    RAISE EXCEPTION '0025: RLS not enabled and forced on direct_messages';
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'direct_messages') <> 4 THEN
    RAISE EXCEPTION '0025: expected 4 policies on direct_messages';
  END IF;
  IF NOT has_table_privilege('app_request', 'public.direct_messages', 'SELECT')
     OR has_table_privilege('app_request', 'public.direct_messages', 'DELETE')
     OR has_table_privilege('app_request', 'public.direct_messages', 'TRUNCATE')
     OR NOT has_column_privilege('app_request', 'public.direct_messages', 'body', 'INSERT')
     OR NOT has_column_privilege('app_request', 'public.direct_messages', 'read_at', 'UPDATE')
     OR has_column_privilege('app_request', 'public.direct_messages', 'id', 'INSERT')
     OR has_column_privilege('app_request', 'public.direct_messages', 'read_at', 'INSERT')
     OR has_column_privilege('app_request', 'public.direct_messages', 'created_at', 'INSERT')
     OR has_column_privilege('app_request', 'public.direct_messages', 'body', 'UPDATE')
     OR has_column_privilege('app_request', 'public.direct_messages', 'sender_id', 'UPDATE')
     OR has_column_privilege('app_request', 'public.direct_messages', 'recipient_id', 'UPDATE')
     OR has_column_privilege('app_request', 'public.direct_messages', 'created_at', 'UPDATE') THEN
    RAISE EXCEPTION '0025: app_request privileges on direct_messages are wrong';
  END IF;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_reporting', 'app_import_matcher', 'app_admin'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)
       AND (has_table_privilege(r, 'public.direct_messages', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
            OR has_any_column_privilege(r, 'public.direct_messages', 'SELECT, INSERT, UPDATE, REFERENCES')) THEN
      RAISE EXCEPTION '0025: % holds a privilege on direct_messages', r;
    END IF;
  END LOOP;
END
$$;
