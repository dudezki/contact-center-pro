-- Calling campaigns and CRM leads.
-- Inbound campaigns label the calls a queue receives on a published number; nothing is dialed.
-- Outbound campaigns dial the people on a prospect list in bulk, through AI agents, human agents or both.
-- Answered outbound calls generate leads.
BEGIN;

-- Teams group agents so a campaign can be staffed by a whole team at once.
CREATE TABLE dashboard.teams (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX teams_name ON dashboard.teams (tenant_id, lower(name));
CREATE TABLE dashboard.team_members (
    tenant_id uuid NOT NULL,
    team_id uuid NOT NULL,
    user_id uuid NOT NULL,
    PRIMARY KEY (tenant_id, team_id, user_id),
    FOREIGN KEY (tenant_id, team_id) REFERENCES dashboard.teams,
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships
);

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
    -- Outbound only: the prospect list it dials, the AI agent that dials when AI is used, and lines at once.
    prospect_list_id uuid,
    ai_agent_id uuid,
    pacing smallint CHECK (pacing BETWEEN 1 AND 20),
    -- The manager accountable for the campaign. Managers change only the campaigns they manage.
    manager_id uuid NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, manager_id) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, queue_id) REFERENCES dashboard.queues,
    FOREIGN KEY (tenant_id, ai_agent_id) REFERENCES dashboard.ai_agents,
    FOREIGN KEY (tenant_id, prospect_list_id) REFERENCES dashboard.prospect_lists,
    FOREIGN KEY (tenant_id, created_by) REFERENCES dashboard.memberships,
    CHECK ((direction = 'inbound' AND number IS NOT NULL AND pacing IS NULL AND ai_agent_id IS NULL AND prospect_list_id IS NULL)
        OR (direction = 'outbound' AND number IS NULL AND pacing IS NOT NULL AND prospect_list_id IS NOT NULL)),
    CHECK (agent_mode = 'human' OR direction = 'inbound' OR ai_agent_id IS NOT NULL)
);
-- A queue answers for one live inbound campaign at a time.
CREATE UNIQUE INDEX campaigns_one_live_inbound ON dashboard.campaigns (tenant_id, queue_id)
    WHERE direction = 'inbound' AND status = 'active';

-- Who works a campaign: individual agents and whole teams. With nobody assigned, any available agent may.
CREATE TABLE dashboard.campaign_agents (
    tenant_id uuid NOT NULL,
    campaign_id uuid NOT NULL,
    user_id uuid NOT NULL,
    PRIMARY KEY (tenant_id, campaign_id, user_id),
    FOREIGN KEY (tenant_id, campaign_id) REFERENCES dashboard.campaigns,
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships
);
CREATE TABLE dashboard.campaign_teams (
    tenant_id uuid NOT NULL,
    campaign_id uuid NOT NULL,
    team_id uuid NOT NULL,
    PRIMARY KEY (tenant_id, campaign_id, team_id),
    FOREIGN KEY (tenant_id, campaign_id) REFERENCES dashboard.campaigns,
    FOREIGN KEY (tenant_id, team_id) REFERENCES dashboard.teams
);

-- The people an outbound campaign dials, copied from its prospect list when it is created,
-- leaving out anyone marked do not call.
CREATE TABLE dashboard.campaign_contacts (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    campaign_id uuid NOT NULL,
    person_id uuid NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dialing', 'connected', 'no_answer', 'skipped')),
    attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    call_id uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, campaign_id, person_id),
    FOREIGN KEY (tenant_id, campaign_id) REFERENCES dashboard.campaigns,
    FOREIGN KEY (tenant_id, person_id) REFERENCES dashboard.people,
    FOREIGN KEY (tenant_id, call_id) REFERENCES dashboard.calls
);
CREATE INDEX ON dashboard.campaign_contacts (tenant_id, campaign_id, status);

ALTER TABLE dashboard.calls ADD COLUMN campaign_id uuid,
    ADD CONSTRAINT calls_campaign_fkey FOREIGN KEY (tenant_id, campaign_id) REFERENCES dashboard.campaigns;
CREATE INDEX ON dashboard.calls (tenant_id, campaign_id) WHERE campaign_id IS NOT NULL;

-- Leads: people with buying interest, generated by campaigns, inbound calls or prospecting.
CREATE TABLE dashboard.leads (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    person_id uuid NOT NULL,
    status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'qualified', 'converted', 'lost')),
    source text NOT NULL CHECK (source IN ('outbound_campaign', 'inbound_call', 'prospecting', 'manual')),
    campaign_id uuid,
    owner_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, person_id) REFERENCES dashboard.people,
    FOREIGN KEY (tenant_id, campaign_id) REFERENCES dashboard.campaigns,
    FOREIGN KEY (tenant_id, owner_id) REFERENCES dashboard.memberships
);
-- A person has at most one open lead at a time.
CREATE UNIQUE INDEX leads_one_open ON dashboard.leads (tenant_id, person_id) WHERE status IN ('new', 'contacted', 'qualified');
CREATE INDEX ON dashboard.leads (tenant_id, status);

ALTER TABLE dashboard.leads ENABLE ROW LEVEL SECURITY;
CREATE POLICY lead_scope ON dashboard.leads TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON dashboard.leads TO dashboard_tenant;

ALTER TABLE dashboard.teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.campaign_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.campaign_teams ENABLE ROW LEVEL SECURITY;
CREATE POLICY team_scope ON dashboard.teams TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
CREATE POLICY team_member_scope ON dashboard.team_members TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
CREATE POLICY campaign_agent_scope ON dashboard.campaign_agents TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
CREATE POLICY campaign_team_scope ON dashboard.campaign_teams TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT ON dashboard.teams TO dashboard_tenant;
GRANT SELECT, INSERT ON dashboard.team_members TO dashboard_tenant;
-- Reassigning a campaign replaces its agent and team rows.
GRANT SELECT, INSERT, DELETE ON dashboard.campaign_agents TO dashboard_tenant;
GRANT SELECT, INSERT, DELETE ON dashboard.campaign_teams TO dashboard_tenant;

ALTER TABLE dashboard.campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.campaign_contacts ENABLE ROW LEVEL SECURITY;
CREATE POLICY campaign_scope ON dashboard.campaigns TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
CREATE POLICY campaign_contact_scope ON dashboard.campaign_contacts TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON dashboard.campaigns TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE ON dashboard.campaign_contacts TO dashboard_tenant;

COMMIT;
