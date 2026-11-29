-- Model providers: the platform's registry of language model platforms (docs/14-model-providers.md).
-- Each provider is a declarative definition (endpoint, auth style, request template, response mapping), never
-- code. Platform admins edit it in the platform console; every save is a new version, and rollback points the
-- provider back at an older one, so an endpoint change on a platform is fixed here without a redeploy.
-- Workspaces pick a provider in Settings, Integrations and add their own key; AI Layer agents list several.
-- Re-runnable: preview builds run migrations against the shared database (see 015_assistant_files.sql).
BEGIN;

CREATE TABLE IF NOT EXISTS dashboard.model_providers (
    key text PRIMARY KEY CHECK (length(key) <= 40 AND key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 60),
    -- Off: workspaces cannot choose it, and agents or workspaces using it fall back.
    active boolean NOT NULL DEFAULT true,
    current_version integer NOT NULL CHECK (current_version >= 1),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dashboard.model_provider_versions (
    provider text NOT NULL REFERENCES dashboard.model_providers DEFERRABLE INITIALLY DEFERRED,
    version integer NOT NULL CHECK (version >= 1),
    -- Validated by server/providers.ts before it is stored.
    definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object' AND octet_length(definition::text) <= 16384),
    note text NOT NULL DEFAULT '' CHECK (length(note) <= 300),
    -- NULL for the built-in definitions this migration adds.
    created_by uuid REFERENCES dashboard.users,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, version)
);

-- The built-in providers, version 1. ON CONFLICT keeps whatever a platform admin has changed since.
INSERT INTO dashboard.model_providers (key, label, current_version) VALUES
    ('anthropic', 'Anthropic', 1), ('openai', 'OpenAI', 1), ('google', 'Google AI', 1),
    ('azure-openai', 'Microsoft Azure OpenAI', 1), ('ollama', 'Ollama', 1)
ON CONFLICT (key) DO NOTHING;
INSERT INTO dashboard.model_provider_versions (provider, version, definition, note) VALUES
    ('anthropic', 1, '{"format":"anthropic-messages","endpoint":"fixed","baseUrl":"https://api.anthropic.com","path":"/v1/messages","query":{},"auth":{"type":"header","header":"x-api-key"},"headers":{},"body":{},"modelInBody":true,"keyRequired":true,"models":["claude-opus-5-5","claude-sonnet-5-5","claude-haiku-5-5"],"suggestedModel":"claude-opus-5-5","pdfInput":true,"usage":{}}', 'Built in'),
    ('openai', 1, '{"format":"openai-chat","endpoint":"fixed","baseUrl":"https://api.openai.com/v1","path":"/chat/completions","query":{},"auth":{"type":"bearer"},"headers":{},"body":{},"modelInBody":true,"keyRequired":true,"models":null,"suggestedModel":"gpt-5","pdfInput":true,"usage":{}}', 'Built in'),
    ('google', 1, '{"format":"openai-chat","endpoint":"fixed","baseUrl":"https://generativelanguage.googleapis.com/v1beta/openai","path":"/chat/completions","query":{},"auth":{"type":"bearer"},"headers":{},"body":{},"modelInBody":true,"keyRequired":true,"models":null,"suggestedModel":"gemini-2.5-flash","pdfInput":false,"usage":{}}', 'Built in'),
    ('azure-openai', 1, '{"format":"openai-chat","endpoint":"tenant","baseUrl":null,"path":"/openai/deployments/{model}/chat/completions","query":{"api-version":"2024-10-21"},"auth":{"type":"header","header":"api-key"},"headers":{},"body":{},"modelInBody":false,"keyRequired":true,"models":null,"suggestedModel":"gpt-4o","pdfInput":false,"usage":{}}', 'Built in'),
    ('ollama', 1, '{"format":"openai-chat","endpoint":"tenant","baseUrl":null,"path":"/v1/chat/completions","query":{},"auth":{"type":"bearer"},"headers":{},"body":{},"modelInBody":true,"keyRequired":false,"models":null,"suggestedModel":"llama3.1","pdfInput":false,"usage":{}}', 'Built in')
ON CONFLICT (provider, version) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON dashboard.model_providers, dashboard.model_provider_versions TO dashboard_control;
GRANT SELECT ON dashboard.model_providers, dashboard.model_provider_versions TO dashboard_tenant;

-- Workspace integrations name any registry provider now; which ones need a key or an endpoint is the
-- definition's business, checked by server/integrations.ts. Drop the fixed lists from 011.
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
      WHERE conrelid = 'dashboard.tenant_integrations'::regclass AND contype = 'c'
        AND (pg_get_constraintdef(oid) LIKE '%provider%' AND pg_get_constraintdef(oid) NOT LIKE '%key_hint%') LOOP
    EXECUTE format('ALTER TABLE dashboard.tenant_integrations DROP CONSTRAINT %I', c.conname);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenant_integrations_provider_registry') THEN
    ALTER TABLE dashboard.tenant_integrations ADD CONSTRAINT tenant_integrations_provider_registry
      FOREIGN KEY (provider) REFERENCES dashboard.model_providers;
  END IF;
END $$;
ALTER TABLE dashboard.tenant_integrations ALTER COLUMN model TYPE text;

-- AI Layer agents: an ordered list of models instead of one provider. The first that answers is used.
-- [{ "provider": "openai", "model": "gpt-5" | null }, ...]; a null model uses the workspace's saved model.
ALTER TABLE dashboard.ai_layer_agents ADD COLUMN IF NOT EXISTS models jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(models) = 'array' AND jsonb_array_length(models) <= 4);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'dashboard' AND table_name = 'ai_layer_agents' AND column_name = 'provider') THEN
    UPDATE dashboard.ai_layer_agents SET models = jsonb_build_array(jsonb_build_object('provider', provider, 'model', NULL))
      WHERE provider IS NOT NULL AND models = '[]';
    ALTER TABLE dashboard.ai_layer_agents DROP COLUMN provider;
  END IF;
END $$;

-- Usage by provider, model and person as well as by agent. Rows from before carry '' for provider and model and
-- the zero id for the person. The platform console reads totals across workspaces (platform_admin only, checked
-- by the API), so the control role may read this table; it still cannot write it.
ALTER TABLE dashboard.ai_layer_usage ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT '' CHECK (length(provider) <= 40);
ALTER TABLE dashboard.ai_layer_usage ADD COLUMN IF NOT EXISTS model text NOT NULL DEFAULT '' CHECK (length(model) <= 100);
ALTER TABLE dashboard.ai_layer_usage ADD COLUMN IF NOT EXISTS user_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_layer_usage_detail_key') THEN
    ALTER TABLE dashboard.ai_layer_usage DROP CONSTRAINT IF EXISTS ai_usage_pkey;
    ALTER TABLE dashboard.ai_layer_usage DROP CONSTRAINT IF EXISTS ai_layer_usage_pkey;
    ALTER TABLE dashboard.ai_layer_usage ADD CONSTRAINT ai_layer_usage_detail_key PRIMARY KEY (tenant_id, day, agent, provider, model, user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'dashboard' AND tablename = 'ai_layer_usage' AND policyname = 'ai_layer_usage_platform_read') THEN
    CREATE POLICY ai_layer_usage_platform_read ON dashboard.ai_layer_usage FOR SELECT TO dashboard_control USING (true);
  END IF;
END $$;
GRANT SELECT ON dashboard.ai_layer_usage TO dashboard_control;

COMMIT;
