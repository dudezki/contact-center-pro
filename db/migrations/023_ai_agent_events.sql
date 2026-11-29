-- AI Layer agent activity: what happened to and with an agent, for the activity log on its profile page
-- (docs/13-ai-layer.md). Written by server/agents.ts and server/voice.ts as the tenant role; test and phone calls
-- come from voice_sessions directly. Re-runnable: preview builds run migrations against the shared database.
BEGIN;

CREATE TABLE IF NOT EXISTS dashboard.ai_layer_agent_events (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id bigint GENERATED ALWAYS AS IDENTITY,
    agent_id uuid NOT NULL,
    -- created, edited (fields changed, version), voice (voice profile saved), campaign (assigned or removed),
    -- handoff (the Command Center handed it a task).
    kind text NOT NULL CHECK (kind IN ('created', 'edited', 'voice', 'campaign', 'handoff')),
    actor_id uuid,
    -- Short, server-written text. Hand-off tasks are cut to 200 characters and shown only to admins and the asker.
    summary text NOT NULL DEFAULT '' CHECK (length(summary) <= 400),
    detail jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(detail) = 'object' AND octet_length(detail::text) <= 4000),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, agent_id) REFERENCES dashboard.ai_layer_agents ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ai_layer_agent_events_agent ON dashboard.ai_layer_agent_events (tenant_id, agent_id, created_at DESC);

ALTER TABLE dashboard.ai_layer_agent_events ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'dashboard' AND tablename = 'ai_layer_agent_events' AND policyname = 'ai_layer_agent_events_scope') THEN
    CREATE POLICY ai_layer_agent_events_scope ON dashboard.ai_layer_agent_events TO dashboard_tenant
        USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
        WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
  END IF;
END $$;
-- Append only: no UPDATE or DELETE for the application.
GRANT SELECT, INSERT ON dashboard.ai_layer_agent_events TO dashboard_tenant;
REVOKE ALL ON dashboard.ai_layer_agent_events FROM dashboard_control;

COMMIT;
