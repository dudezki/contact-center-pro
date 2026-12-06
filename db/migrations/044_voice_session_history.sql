-- One conversation across chat and voice (docs/15-voice-agent.md, "Simulator"): a browser voice session can start
-- from the conversation so far, typed or spoken, so the assistant continues it instead of starting over. The worker
-- (and a Vapi bridge call) reads it once when the call is answered. At most 40 turns of up to 2,000 characters, as
-- the typed simulator sends them. Idempotent: preview builds migrate the production database.
BEGIN;

ALTER TABLE dashboard.voice_sessions ADD COLUMN IF NOT EXISTS history jsonb NOT NULL DEFAULT '[]';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'voice_sessions_history') THEN
    ALTER TABLE dashboard.voice_sessions ADD CONSTRAINT voice_sessions_history
      CHECK (jsonb_typeof(history) = 'array' AND jsonb_array_length(history) <= 40);
  END IF;
END $$;

COMMIT;
