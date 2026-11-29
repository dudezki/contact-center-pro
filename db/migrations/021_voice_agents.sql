-- Voice agents (docs/15-voice-agent.md): an AI Layer agent can answer inbound calls, place outbound calls, or
-- both. Its voice profile is one provider-neutral JSON document (cc.voice-agent/v1, validated by
-- server/voice-profile.ts) that each voice backend adapter (server/voice-backends.ts) translates for its provider.
-- A workspace picks its voice backend and its default inbound agent (the Gatekeeper). Outbound calls happen only
-- inside campaigns: an outbound campaign picks its outbound agent. Any campaign may pick its own agent. Idempotent: Vercel previews run migrations on the shared database.
BEGIN;

ALTER TABLE dashboard.ai_layer_agents ADD COLUMN IF NOT EXISTS voice_direction text
    CHECK (voice_direction IN ('inbound', 'outbound', 'both'));
ALTER TABLE dashboard.ai_layer_agents ADD COLUMN IF NOT EXISTS voice_profile jsonb
    CHECK (voice_profile IS NULL OR (jsonb_typeof(voice_profile) = 'object' AND pg_column_size(voice_profile) <= 32768));
ALTER TABLE dashboard.ai_layer_agents ADD COLUMN IF NOT EXISTS voice_version integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS dashboard.voice_settings (
    tenant_id uuid PRIMARY KEY REFERENCES dashboard.tenants,
    -- A voice_agent provider key from server/telephony-providers.ts that has an adapter, e.g. 'livekit'.
    backend text NOT NULL DEFAULT 'livekit' CHECK (backend ~ '^[a-z0-9_]{1,40}$'),
    inbound_agent_id uuid,
    -- LiveKit: the SIP outbound trunk an outbound campaign's "Call my phone" test dials through (not a secret).
    outbound_trunk text CHECK (outbound_trunk ~ '^[\w-]{1,80}$'),
    updated_by uuid NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (tenant_id, inbound_agent_id) REFERENCES dashboard.ai_layer_agents ON DELETE SET NULL (inbound_agent_id),
    FOREIGN KEY (tenant_id, updated_by) REFERENCES dashboard.memberships
);

-- The campaign's own voice agent for its direction. None means the workspace default.
ALTER TABLE dashboard.campaigns ADD COLUMN IF NOT EXISTS voice_agent_id uuid;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'campaigns_voice_agent_fk') THEN
    ALTER TABLE dashboard.campaigns ADD CONSTRAINT campaigns_voice_agent_fk FOREIGN KEY (tenant_id, voice_agent_id)
      REFERENCES dashboard.ai_layer_agents ON DELETE SET NULL (voice_agent_id);
  END IF;
END $$;

-- Sessions now start from an agent (AI Layer) or a campaign, in either direction, and outbound tests can dial a phone.
ALTER TABLE dashboard.voice_sessions ADD COLUMN IF NOT EXISTS agent_id uuid;
ALTER TABLE dashboard.voice_sessions ADD COLUMN IF NOT EXISTS direction text NOT NULL DEFAULT 'inbound'
    CHECK (direction IN ('inbound', 'outbound'));
ALTER TABLE dashboard.voice_sessions ALTER COLUMN campaign_id DROP NOT NULL;
DO $$
DECLARE item record;
BEGIN
  -- Replace 018's channel rules: 'phone_out' is a test call the agent places to a number the tester typed.
  FOR item IN SELECT conname FROM pg_constraint WHERE conrelid = 'dashboard.voice_sessions'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%channel%' LOOP
    EXECUTE format('ALTER TABLE dashboard.voice_sessions DROP CONSTRAINT %I', item.conname);
  END LOOP;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'voice_sessions_agent_fk') THEN
    ALTER TABLE dashboard.voice_sessions ADD CONSTRAINT voice_sessions_agent_fk FOREIGN KEY (tenant_id, agent_id)
      REFERENCES dashboard.ai_layer_agents ON DELETE SET NULL (agent_id);
  END IF;
  -- A person starts every test (browser or phone_out); only a real inbound phone call has no one behind it.
  ALTER TABLE dashboard.voice_sessions ADD CONSTRAINT voice_sessions_channel_rule
    CHECK (channel IN ('browser', 'phone', 'phone_out') AND (channel = 'phone') = (started_by IS NULL)
      AND (channel <> 'phone_out' OR direction = 'outbound'));
  -- A session names a campaign, an agent or both (checked by server/voice.ts). No CHECK for it: deleting an agent
  -- sets agent_id to NULL on its old test sessions, which must stay readable.
END $$;

ALTER TABLE dashboard.voice_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS voice_settings_scope ON dashboard.voice_settings;
CREATE POLICY voice_settings_scope ON dashboard.voice_settings TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON dashboard.voice_settings TO dashboard_tenant;
REVOKE ALL ON dashboard.voice_settings FROM dashboard_control;

COMMIT;
