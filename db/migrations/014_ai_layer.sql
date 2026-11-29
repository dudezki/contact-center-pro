-- AI Layer: agents a workspace sets up, which the Command Center can hand tasks to (docs/13-ai-layer.md).
-- An agent has no data access of its own. When it runs, it uses only the tools that are both in its setup and
-- allowed for the person who asked, and every tool runs as that person under the tenant's row-level security.
-- These tables hold configuration and usage counts only, never workspace data or keys.
BEGIN;

CREATE TABLE dashboard.ai_layer_agents (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    slug text NOT NULL CHECK (length(slug) <= 60 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
    -- What the Command Center reads to decide when to hand this agent a task.
    purpose text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 1 AND 300),
    instructions text NOT NULL DEFAULT '' CHECK (length(instructions) <= 8000),
    -- Names from the read-only tool catalog in server/assistant.ts. Checked by the API.
    tools text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tools) <= 20),
    -- Roles that may invoke the agent. Empty means every role. It can only narrow access, never widen it.
    allowed_roles text[] NOT NULL DEFAULT '{}' CHECK (cardinality(allowed_roles) <= 10),
    -- Whether this agent may hand tasks to other agents (agent to agent, at most two levels below the Command Center).
    can_delegate boolean NOT NULL DEFAULT false,
    -- One of the workspace's own providers from Settings, Integrations. NULL uses whatever the Command Center uses.
    provider text CHECK (provider IN ('anthropic', 'openai', 'google', 'ollama')),
    active boolean NOT NULL DEFAULT true,
    version integer NOT NULL DEFAULT 1,
    created_by uuid NOT NULL,
    updated_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, slug),
    FOREIGN KEY (tenant_id, created_by) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, updated_by) REFERENCES dashboard.memberships
);

-- Workspace limits for the AI Layer. A workspace without a row uses the defaults in server/agents.ts.
CREATE TABLE dashboard.ai_layer_settings (
    tenant_id uuid PRIMARY KEY REFERENCES dashboard.tenants,
    daily_token_cap integer NOT NULL CHECK (daily_token_cap BETWEEN 10000 AND 100000000),
    updated_by uuid NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (tenant_id, updated_by) REFERENCES dashboard.memberships
);

-- Tokens and runs per workspace per day. `agent` is an agent id, or 'command' for the Command Center itself.
CREATE TABLE dashboard.ai_layer_usage (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    day date NOT NULL DEFAULT current_date,
    agent text NOT NULL CHECK (agent = 'command' OR agent ~ '^[0-9a-f-]{36}$'),
    runs integer NOT NULL DEFAULT 0,
    input_tokens bigint NOT NULL DEFAULT 0,
    output_tokens bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (tenant_id, day, agent)
);

-- An agent's slug names it to the Command Center's model and in links. Like other slugs (009_slugs.sql) it comes
-- from the name on insert, gets a -2 suffix on a clash, and never changes afterwards.
CREATE FUNCTION dashboard.ai_layer_agent_slug() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
BEGIN
  NEW.slug := dashboard.free_slug('dashboard.ai_layer_agents', NEW.tenant_id, dashboard.slugify(NEW.name));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION dashboard.ai_layer_agent_slug() FROM PUBLIC;
CREATE TRIGGER ai_layer_agents_slug BEFORE INSERT ON dashboard.ai_layer_agents FOR EACH ROW EXECUTE FUNCTION dashboard.ai_layer_agent_slug();
CREATE TRIGGER ai_layer_agents_keep_slug BEFORE UPDATE OF slug ON dashboard.ai_layer_agents FOR EACH ROW EXECUTE FUNCTION dashboard.keep_slug();

ALTER TABLE dashboard.ai_layer_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.ai_layer_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.ai_layer_usage ENABLE ROW LEVEL SECURITY;
CREATE POLICY ai_layer_agent_scope ON dashboard.ai_layer_agents TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
CREATE POLICY ai_layer_settings_scope ON dashboard.ai_layer_settings TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
CREATE POLICY ai_layer_usage_scope ON dashboard.ai_layer_usage TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.ai_layer_agents TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE ON dashboard.ai_layer_settings TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE ON dashboard.ai_layer_usage TO dashboard_tenant;
REVOKE ALL ON dashboard.ai_layer_agents, dashboard.ai_layer_settings, dashboard.ai_layer_usage FROM dashboard_control;

COMMIT;
