-- Direct messages can carry one structured attachment beside their text: today only a queue snapshot that a member
-- with call-floor access shares into a chat (server/messages.ts computes it; the browser never supplies the numbers).
-- The snapshot is a copy taken when it was sent, so the recipient sees the same figures whatever their own access.
--
-- Re-runnable: the column and the constraint are added only when missing. Table-level grants from migration 013
-- already cover the new column (SELECT and INSERT; payloads are never updated).
BEGIN;

ALTER TABLE dashboard.direct_messages ADD COLUMN IF NOT EXISTS payload jsonb;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'direct_messages_payload_check'
      AND conrelid = 'dashboard.direct_messages'::regclass) THEN
    ALTER TABLE dashboard.direct_messages ADD CONSTRAINT direct_messages_payload_check
      CHECK (payload IS NULL OR (jsonb_typeof(payload) = 'object' AND payload->>'type' = 'queue' AND octet_length(payload::text) <= 1024));
  END IF;
END $$;

COMMIT;
