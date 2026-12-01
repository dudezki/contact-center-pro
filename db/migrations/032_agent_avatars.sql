-- AI Layer agent avatars (docs/13-ai-layer.md, "Avatars"): an optional picture per agent, shown in the AI Layer list,
-- on its profile and wherever an agent is picked; initials when there is none. The browser crops and scales the
-- picture to 256×256 before upload; the server accepts only PNG, JPEG or WebP (never SVG) up to 256 KB.
--
-- Additive and re-runnable: preview builds migrate the production database while production still runs the old code.
BEGIN;

-- The picture's SHA-256 on the agent row: lists name the picture without reading it, and its URL changes with it.
ALTER TABLE dashboard.ai_layer_agents ADD COLUMN IF NOT EXISTS avatar_hash text CHECK (avatar_hash ~ '^[0-9a-f]{64}$');

CREATE TABLE IF NOT EXISTS dashboard.ai_layer_agent_avatars (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    agent_id uuid NOT NULL,
    media_type text NOT NULL CHECK (media_type IN ('image/png', 'image/jpeg', 'image/webp')),
    data bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 262144),
    updated_by uuid NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, agent_id),
    FOREIGN KEY (tenant_id, agent_id) REFERENCES dashboard.ai_layer_agents ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, updated_by) REFERENCES dashboard.memberships
);

ALTER TABLE dashboard.ai_layer_agent_avatars ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'dashboard' AND tablename = 'ai_layer_agent_avatars' AND policyname = 'ai_layer_agent_avatars_scope') THEN
    CREATE POLICY ai_layer_agent_avatars_scope ON dashboard.ai_layer_agent_avatars TO dashboard_tenant
        USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
        WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
  END IF;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.ai_layer_agent_avatars TO dashboard_tenant;
REVOKE ALL ON dashboard.ai_layer_agent_avatars FROM dashboard_control;

COMMIT;
