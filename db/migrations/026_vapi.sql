-- Vapi as a voice backend (docs/19-vapi.md). A workspace brings its own Vapi assistants, already built in Vapi
-- (persona, prompt, voice, tools). An AI Layer agent links to one of them, and can override it per call from its
-- voice profile. Calls Vapi places or answers become voice sessions and calls like the LiveKit worker's, identified
-- by the Vapi call id. Idempotent: preview builds migrate the same database (HANDOFF.md, "Deploy").
BEGIN;

-- The linked Vapi assistant: its id, the name it had when linked (for display), and how our voice profile is applied:
-- none (the assistant as built; campaign context only as variables), append (our instructions after its prompt, our
-- greeting) or replace (our profile instead of its prompt). Tools, model and voice always stay as built in Vapi.
ALTER TABLE dashboard.ai_layer_agents ADD COLUMN IF NOT EXISTS vapi_assistant_id text CHECK (vapi_assistant_id ~ '^[\w-]{1,100}$');
ALTER TABLE dashboard.ai_layer_agents ADD COLUMN IF NOT EXISTS vapi_assistant_name text CHECK (length(vapi_assistant_name) <= 120);
ALTER TABLE dashboard.ai_layer_agents ADD COLUMN IF NOT EXISTS vapi_override text NOT NULL DEFAULT 'append'
    CHECK (vapi_override IN ('none', 'append', 'replace'));

-- The Vapi number outbound calls use when the campaign has none of its own (Settings → Integrations → Telephony).
ALTER TABLE dashboard.voice_settings ADD COLUMN IF NOT EXISTS vapi_number_id uuid;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'voice_settings_vapi_number_fk') THEN
    ALTER TABLE dashboard.voice_settings ADD CONSTRAINT voice_settings_vapi_number_fk FOREIGN KEY (tenant_id, vapi_number_id)
      REFERENCES dashboard.telephony_numbers ON DELETE SET NULL (vapi_number_id);
  END IF;
END $$;

-- Which backend carried a session, the provider's own call id (Vapi's), and what the provider charged.
ALTER TABLE dashboard.voice_sessions ADD COLUMN IF NOT EXISTS backend text NOT NULL DEFAULT 'livekit' CHECK (backend IN ('livekit', 'vapi'));
ALTER TABLE dashboard.voice_sessions ADD COLUMN IF NOT EXISTS provider_call_id text CHECK (provider_call_id ~ '^[\w-]{1,100}$');
ALTER TABLE dashboard.voice_sessions ADD COLUMN IF NOT EXISTS cost numeric(10,4) CHECK (cost >= 0);
CREATE UNIQUE INDEX IF NOT EXISTS voice_sessions_provider_call ON dashboard.voice_sessions (tenant_id, backend, provider_call_id)
    WHERE provider_call_id IS NOT NULL;

COMMIT;
