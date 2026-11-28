-- Tenant integrations: the language model provider that answers in a workspace's Command Center.
-- API keys are stored encrypted by the server (server/integrations.ts) and are never returned to the browser.
-- Only the control role can reach this table, and its policy shows only the workspace the transaction names.
BEGIN;

CREATE TABLE dashboard.tenant_integrations (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    provider text NOT NULL CHECK (provider IN ('anthropic', 'openai', 'google', 'ollama')),
    model text NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
    -- Self-hosted providers only (Ollama): the HTTPS address the server calls.
    endpoint text CHECK (length(endpoint) <= 300),
    -- AES-256-GCM: version byte, 12-byte nonce, 16-byte tag, ciphertext. Bound to tenant and provider.
    secret bytea,
    key_hint text CHECK (length(key_hint) <= 4),
    -- The provider the Command Center uses. None active means the platform default.
    active boolean NOT NULL DEFAULT false,
    updated_by uuid NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, provider),
    FOREIGN KEY (tenant_id, updated_by) REFERENCES dashboard.memberships,
    CHECK ((secret IS NULL) = (key_hint IS NULL)),
    CHECK ((provider = 'ollama') = (endpoint IS NOT NULL)),
    CHECK (provider = 'ollama' OR secret IS NOT NULL)
);
CREATE UNIQUE INDEX tenant_integrations_one_active ON dashboard.tenant_integrations (tenant_id) WHERE active;

ALTER TABLE dashboard.tenant_integrations ENABLE ROW LEVEL SECURITY;
CREATE POLICY integration_scope ON dashboard.tenant_integrations TO dashboard_control
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.tenant_integrations TO dashboard_control;
REVOKE ALL ON dashboard.tenant_integrations FROM dashboard_tenant;

COMMIT;
