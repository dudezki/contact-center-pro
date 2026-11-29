-- Telephony providers (server/telephony.ts, server/telephony-providers.ts): a workspace's own carrier or voice
-- agent accounts (Twilio, Vapi, Telnyx, Vonage, Azure Communication Services, LiveKit, or the built-in Sandbox),
-- the phone numbers synced from them, and the webhook events they send.
--
-- Tenant isolation: every row carries its workspace. Only the control role reaches these tables, and their
-- row-level security policies show a transaction only the workspace it has named (dashboard.tenant_id), so one
-- workspace never reads, changes or receives another's credentials, numbers or events. The tenant role has no
-- access. Credentials and webhook tokens are sealed by the server (AES-256-GCM, bound to workspace and provider).
-- The one cross-workspace lookup, finding which workspace a webhook URL belongs to, is a definer function that
-- takes the hash of the URL's token and returns only that workspace and provider.
BEGIN;

CREATE TABLE dashboard.telephony_connections (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    -- The provider key from the server's registry. Checked in code, so a new adapter needs no migration.
    provider text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9-]{1,30}$'),
    -- Fields the registry marks as not secret (an account SID, an API key id, a server URL).
    config jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(config) = 'object' AND length(config::text) <= 4000),
    -- The secret fields as one sealed JSON object, and the last four characters of each for display.
    secret bytea,
    key_hints jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(key_hints) = 'object'),
    -- The webhook URL's token: its SHA-256 for lookup, and the token itself sealed so admins can copy the URL again.
    webhook_hash bytea NOT NULL UNIQUE CHECK (length(webhook_hash) = 32),
    webhook_token bytea NOT NULL,
    status text NOT NULL DEFAULT 'untested' CHECK (status IN ('untested', 'connected', 'failed')),
    problem text CHECK (length(problem) <= 40),
    tested_at timestamptz,
    synced_at timestamptz,
    updated_by uuid NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, provider),
    FOREIGN KEY (tenant_id, updated_by) REFERENCES dashboard.memberships
);

CREATE TABLE dashboard.telephony_numbers (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    provider text NOT NULL,
    -- The provider's own id for the number (a Twilio PN SID, a Vapi id, a LiveKit trunk and number).
    provider_ref text NOT NULL CHECK (length(provider_ref) BETWEEN 1 AND 200),
    e164 text NOT NULL CHECK (e164 ~ '^\+[1-9][0-9]{6,14}$'),
    label text CHECK (length(label) <= 120),
    capabilities text[] NOT NULL DEFAULT '{}',
    -- Where calls to the number go: a queue or a campaign of the same workspace, or nowhere yet.
    queue_id uuid,
    campaign_id uuid,
    synced_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, provider, provider_ref),
    FOREIGN KEY (tenant_id, provider) REFERENCES dashboard.telephony_connections ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, queue_id) REFERENCES dashboard.queues,
    FOREIGN KEY (tenant_id, campaign_id) REFERENCES dashboard.campaigns,
    CHECK (queue_id IS NULL OR campaign_id IS NULL)
);

CREATE TABLE dashboard.telephony_events (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    provider text NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    -- Rejected means the signature check failed: nothing from the request body is kept.
    outcome text NOT NULL CHECK (outcome IN ('accepted', 'rejected')),
    reason text CHECK (length(reason) <= 40),
    event_type text CHECK (length(event_type) <= 80),
    call_ref text CHECK (length(call_ref) <= 120),
    direction text CHECK (direction IN ('inbound', 'outbound')),
    from_number text CHECK (length(from_number) <= 60),
    to_number text CHECK (length(to_number) <= 60),
    status text CHECK (length(status) <= 40),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, provider) REFERENCES dashboard.telephony_connections ON DELETE CASCADE,
    CHECK (outcome = 'accepted' OR (event_type IS NULL AND call_ref IS NULL AND from_number IS NULL AND to_number IS NULL))
);
CREATE INDEX telephony_events_recent ON dashboard.telephony_events (tenant_id, provider, received_at DESC);

ALTER TABLE dashboard.telephony_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.telephony_numbers ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.telephony_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY telephony_connection_scope ON dashboard.telephony_connections TO dashboard_control
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
CREATE POLICY telephony_number_scope ON dashboard.telephony_numbers TO dashboard_control
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
CREATE POLICY telephony_event_scope ON dashboard.telephony_events TO dashboard_control
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.telephony_connections, dashboard.telephony_numbers, dashboard.telephony_events TO dashboard_control;
REVOKE ALL ON dashboard.telephony_connections, dashboard.telephony_numbers, dashboard.telephony_events FROM dashboard_tenant;

-- Which workspace and provider a webhook URL belongs to, by the SHA-256 of its token. Nothing else is returned.
CREATE FUNCTION dashboard.telephony_webhook_target(token_hash bytea)
RETURNS TABLE (tenant_id uuid, provider text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
  SELECT c.tenant_id, c.provider FROM dashboard.telephony_connections c WHERE c.webhook_hash = token_hash
$$;
REVOKE ALL ON FUNCTION dashboard.telephony_webhook_target(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dashboard.telephony_webhook_target(bytea) TO dashboard_control;

-- Which workspace a dialed number belongs to, for routing a provider's inbound call (a media server sees only
-- the number). Returns where it is assigned and nothing else. A number held in two workspaces returns both,
-- and the caller must then also match the provider account that delivered the call.
CREATE FUNCTION dashboard.telephony_number_target(number text)
RETURNS TABLE (tenant_id uuid, provider text, queue_id uuid, campaign_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
  SELECT n.tenant_id, n.provider, n.queue_id, n.campaign_id FROM dashboard.telephony_numbers n WHERE n.e164 = number
$$;
REVOKE ALL ON FUNCTION dashboard.telephony_number_target(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dashboard.telephony_number_target(text) TO dashboard_control;

COMMIT;
