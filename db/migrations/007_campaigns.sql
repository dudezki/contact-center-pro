-- Calling campaigns for the Call dashboard module.
-- Inbound campaigns label the calls a queue receives on a published number; nothing is dialed.
-- Outbound campaigns dial a contact list in bulk, through AI agents, human agents or both, at a set pace.
BEGIN;

CREATE TABLE dashboard.campaigns (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
    direction text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'completed')),
    queue_id uuid NOT NULL,
    -- Who answers (inbound) or who dials (outbound).
    agent_mode text NOT NULL CHECK (agent_mode IN ('ai', 'human', 'blended')),
    -- Inbound only: the number callers dial, shown as entered.
    number text CHECK (length(number) <= 30),
    -- Outbound only: the AI agent that dials when AI is used, and how many lines dial at once.
    ai_agent_id uuid,
    pacing smallint CHECK (pacing BETWEEN 1 AND 20),
    created_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, queue_id) REFERENCES dashboard.queues,
    FOREIGN KEY (tenant_id, ai_agent_id) REFERENCES dashboard.ai_agents,
    FOREIGN KEY (tenant_id, created_by) REFERENCES dashboard.memberships,
    CHECK ((direction = 'inbound' AND number IS NOT NULL AND pacing IS NULL AND ai_agent_id IS NULL)
        OR (direction = 'outbound' AND number IS NULL AND pacing IS NOT NULL)),
    CHECK (agent_mode = 'human' OR direction = 'inbound' OR ai_agent_id IS NOT NULL)
);
-- A queue answers for one live inbound campaign at a time.
CREATE UNIQUE INDEX campaigns_one_live_inbound ON dashboard.campaigns (tenant_id, queue_id)
    WHERE direction = 'inbound' AND status = 'active';

-- Outbound contact list. Numbers are stored masked: this demo has no telephony, and real
-- numbers will need an encrypted store when live voice arrives.
CREATE TABLE dashboard.campaign_contacts (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    campaign_id uuid NOT NULL,
    phone text NOT NULL CHECK (length(phone) <= 40),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dialing', 'connected', 'no_answer')),
    attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    call_id uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, campaign_id) REFERENCES dashboard.campaigns,
    FOREIGN KEY (tenant_id, call_id) REFERENCES dashboard.calls
);
CREATE INDEX ON dashboard.campaign_contacts (tenant_id, campaign_id, status);

ALTER TABLE dashboard.calls ADD COLUMN campaign_id uuid,
    ADD CONSTRAINT calls_campaign_fkey FOREIGN KEY (tenant_id, campaign_id) REFERENCES dashboard.campaigns;
CREATE INDEX ON dashboard.calls (tenant_id, campaign_id) WHERE campaign_id IS NOT NULL;

ALTER TABLE dashboard.campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.campaign_contacts ENABLE ROW LEVEL SECURITY;
CREATE POLICY campaign_scope ON dashboard.campaigns TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
CREATE POLICY campaign_contact_scope ON dashboard.campaign_contacts TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON dashboard.campaigns TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE ON dashboard.campaign_contacts TO dashboard_tenant;

COMMIT;
