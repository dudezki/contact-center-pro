-- Call center modules: CRM, Call dashboard, Campaigns, Quality and Team performance, with Manager and Quality analyst roles.
-- Plan versions are immutable, so the modules arrive as Enterprise version 2. Existing subscriptions keep version 1.
BEGIN;

ALTER TABLE dashboard.memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE dashboard.memberships ADD CONSTRAINT memberships_role_check
    CHECK (role IN ('admin', 'manager', 'supervisor', 'quality', 'agent', 'viewer'));
ALTER TABLE dashboard.invitations DROP CONSTRAINT invitations_role_check;
ALTER TABLE dashboard.invitations ADD CONSTRAINT invitations_role_check
    CHECK (role IN ('admin', 'manager', 'supervisor', 'quality', 'agent', 'viewer'));

ALTER TABLE dashboard.plans DROP CONSTRAINT plans_modules_check;
ALTER TABLE dashboard.plans ADD CONSTRAINT plans_modules_check
    CHECK (modules <@ ARRAY['overview','conversations','analytics','voice','exports','calls','campaigns','crm','quality','performance']);
ALTER TABLE dashboard.plans ADD CONSTRAINT plans_calls_dependency
    CHECK (NOT ('calls' = ANY(modules)) OR 'conversations' = ANY(modules));
ALTER TABLE dashboard.plans ADD CONSTRAINT plans_campaigns_dependency
    CHECK (NOT ('campaigns' = ANY(modules)) OR ('calls' = ANY(modules) AND 'crm' = ANY(modules)));
ALTER TABLE dashboard.plans ADD CONSTRAINT plans_quality_dependency
    CHECK (NOT ('quality' = ANY(modules)) OR 'conversations' = ANY(modules));
ALTER TABLE dashboard.plans ADD CONSTRAINT plans_performance_dependency
    CHECK (NOT ('performance' = ANY(modules)) OR ('analytics' = ANY(modules) AND 'quality' = ANY(modules)));
INSERT INTO dashboard.plans VALUES
    ('enterprise', 2, ARRAY['overview','conversations','analytics','voice','exports','crm','calls','campaigns','quality','performance'], 50, 5);

-- Reporting line: the manager a member reports to, within the same tenant. Barge rights follow it.
ALTER TABLE dashboard.memberships ADD COLUMN reports_to uuid,
    ADD CONSTRAINT memberships_reports_to_fkey FOREIGN KEY (tenant_id, reports_to) REFERENCES dashboard.memberships,
    ADD CONSTRAINT memberships_reports_to_self CHECK (reports_to <> user_id);

ALTER TABLE dashboard.conversations
    ADD COLUMN channel text NOT NULL DEFAULT 'chat' CHECK (channel IN ('voice', 'chat', 'email')),
    ADD COLUMN handle_seconds integer CHECK (handle_seconds >= 0);

-- Availability a human agent sets for themselves. On a call and wrap-up are derived from calls, not stored.
CREATE TABLE dashboard.agent_states (
    tenant_id uuid NOT NULL,
    user_id uuid NOT NULL,
    state text NOT NULL CHECK (state IN ('available', 'break', 'training', 'offline')),
    changed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, user_id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships
);

-- Quality scorecards. One evaluation per conversation; each criterion is scored 1 to 5.
CREATE TABLE dashboard.evaluations (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    conversation_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    reviewer_id uuid NOT NULL,
    greeting smallint NOT NULL CHECK (greeting BETWEEN 1 AND 5),
    accuracy smallint NOT NULL CHECK (accuracy BETWEEN 1 AND 5),
    compliance smallint NOT NULL CHECK (compliance BETWEEN 1 AND 5),
    empathy smallint NOT NULL CHECK (empathy BETWEEN 1 AND 5),
    resolution smallint NOT NULL CHECK (resolution BETWEEN 1 AND 5),
    notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, conversation_id),
    FOREIGN KEY (tenant_id, conversation_id) REFERENCES dashboard.conversations,
    FOREIGN KEY (tenant_id, agent_id) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, reviewer_id) REFERENCES dashboard.memberships,
    CHECK (agent_id <> reviewer_id)
);
CREATE INDEX ON dashboard.evaluations (tenant_id, agent_id);

-- AI voice agents that take calls alongside human members.
CREATE TABLE dashboard.ai_agents (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    name text NOT NULL,
    purpose text NOT NULL,
    active boolean NOT NULL DEFAULT true,
    owner_id uuid,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, owner_id) REFERENCES dashboard.memberships
);

-- Synthetic call activity for the Call dashboard. Customer numbers are stored pre-masked.
CREATE TABLE dashboard.calls (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    queue_id uuid NOT NULL,
    direction text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
    status text NOT NULL CHECK (status IN ('queued', 'ringing', 'active', 'hold', 'wrap_up', 'ended', 'abandoned')),
    agent_kind text CHECK (agent_kind IN ('human', 'ai')),
    human_id uuid,
    ai_agent_id uuid,
    customer text NOT NULL CHECK (length(customer) <= 40),
    created_at timestamptz NOT NULL DEFAULT now(),
    answered_at timestamptz,
    ended_at timestamptz,
    barged_by uuid,
    barged_at timestamptz,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, queue_id) REFERENCES dashboard.queues,
    FOREIGN KEY (tenant_id, barged_by) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, human_id) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, ai_agent_id) REFERENCES dashboard.ai_agents,
    CHECK ((agent_kind IS NULL AND human_id IS NULL AND ai_agent_id IS NULL)
        OR (agent_kind = 'human' AND human_id IS NOT NULL AND ai_agent_id IS NULL)
        OR (agent_kind = 'ai' AND ai_agent_id IS NOT NULL AND human_id IS NULL)),
    CHECK (status IN ('queued', 'abandoned') OR agent_kind IS NOT NULL)
);
CREATE INDEX ON dashboard.calls (tenant_id, status);
CREATE INDEX ON dashboard.calls (tenant_id, created_at);

ALTER TABLE dashboard.agent_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.ai_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.calls ENABLE ROW LEVEL SECURITY;
CREATE POLICY ai_agent_scope ON dashboard.ai_agents TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
CREATE POLICY call_scope ON dashboard.calls TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
CREATE POLICY agent_state_scope ON dashboard.agent_states TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
CREATE POLICY evaluation_scope ON dashboard.evaluations TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON dashboard.agent_states TO dashboard_tenant;
GRANT SELECT, INSERT ON dashboard.evaluations TO dashboard_tenant;
GRANT SELECT ON dashboard.ai_agents TO dashboard_tenant;
-- Insert and update serve the local demo simulator, which runs under the same tenant-scoped role.
GRANT SELECT, INSERT, UPDATE ON dashboard.calls TO dashboard_tenant;

COMMIT;
