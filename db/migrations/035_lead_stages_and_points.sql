-- Qualifying points for inbound and outbound work (docs/19-finance-incentives.md).
--
-- Outbound: leads gain an MQL stage (marketing qualified) before the existing "qualified" status, which is the SQL
-- stage (sales qualified). Each time a lead first reaches MQL, SQL or Won (converted), lead_stage_events records it
-- once, crediting the human agent who last spoke with that person on an answered call in the 30 days before. Those
-- events are the points: moving a lead back and forth cannot earn them twice.
-- Inbound: customer_ratings holds CSAT ratings (1-5) from a survey tool or staff relaying feedback; first-contact
-- resolution is derived from conversations in server/finance.ts.
-- Incentives: per-workspace tiers (name, points, multiplier) on finance_settings; quotes snapshot their tier.
--
-- Additive and re-runnable: preview builds migrate the production database while production still runs the old
-- code. The old code writes only new/contacted/qualified/converted/lost and its ON CONFLICT clause still infers the
-- widened open-lead index.
BEGIN;

-- Lead stages ------------------------------------------------------------------------------------------------------
ALTER TABLE dashboard.leads DROP CONSTRAINT IF EXISTS leads_status_check;
ALTER TABLE dashboard.leads ADD CONSTRAINT leads_status_check
    CHECK (status IN ('new', 'contacted', 'mql', 'qualified', 'converted', 'lost'));
DROP INDEX IF EXISTS dashboard.leads_one_open;
CREATE UNIQUE INDEX leads_one_open ON dashboard.leads (tenant_id, person_id) WHERE status IN ('new', 'contacted', 'mql', 'qualified');

CREATE TABLE IF NOT EXISTS dashboard.lead_stage_events (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    lead_id uuid NOT NULL,
    stage text NOT NULL CHECK (stage IN ('mql', 'sql', 'won')),
    -- The human agent the stage is credited to, or null when no agent spoke with the person.
    credited_to uuid,
    -- Who moved the lead; null for stages recorded from existing data by this migration.
    changed_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, lead_id, stage),
    FOREIGN KEY (tenant_id, lead_id) REFERENCES dashboard.leads ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, credited_to) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, changed_by) REFERENCES dashboard.memberships
);
CREATE INDEX IF NOT EXISTS lead_stage_events_credit ON dashboard.lead_stage_events (tenant_id, credited_to, created_at);

-- The agent credited for a lead stage: the active member with the agent role who handled the person's most recent
-- answered call in the 30 days up to the moment.
CREATE OR REPLACE FUNCTION dashboard.lead_stage_credit(p_tenant uuid, p_person uuid, p_at timestamptz) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT c.human_id FROM dashboard.calls c
  JOIN dashboard.memberships m ON (m.tenant_id, m.user_id) = (c.tenant_id, c.human_id)
  WHERE c.tenant_id = p_tenant AND c.person_id = p_person AND c.agent_kind = 'human' AND c.answered_at IS NOT NULL
    AND c.answered_at <= p_at AND c.answered_at > p_at - interval '30 days' AND m.role = 'agent'
  ORDER BY c.answered_at DESC LIMIT 1
$$;

-- Records the stages a lead reached with a status: mql gives MQL; qualified gives MQL and SQL; converted gives all
-- three. A stage already recorded for the lead is kept as it was.
CREATE OR REPLACE FUNCTION dashboard.record_lead_stages(p_tenant uuid, p_lead uuid, p_status text, p_by uuid, p_at timestamptz) RETURNS integer
LANGUAGE sql AS $$
  WITH added AS (
    INSERT INTO dashboard.lead_stage_events (tenant_id, lead_id, stage, credited_to, changed_by, created_at)
    SELECT l.tenant_id, l.id, s.stage, dashboard.lead_stage_credit(l.tenant_id, l.person_id, p_at), p_by, p_at
    FROM dashboard.leads l
    CROSS JOIN (VALUES ('mql', 1), ('sql', 2), ('won', 3)) AS s(stage, rank)
    WHERE l.tenant_id = p_tenant AND l.id = p_lead
      AND s.rank <= CASE p_status WHEN 'mql' THEN 1 WHEN 'qualified' THEN 2 WHEN 'converted' THEN 3 ELSE 0 END
    ON CONFLICT (tenant_id, lead_id, stage) DO NOTHING
    RETURNING 1)
  SELECT count(*)::int FROM added
$$;

-- Leads already qualified or converted get their stages, dated when they last changed.
SELECT dashboard.record_lead_stages(tenant_id, id, status, NULL, updated_at)
FROM dashboard.leads WHERE status IN ('mql', 'qualified', 'converted');

-- Customer ratings (CSAT) ------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dashboard.customer_ratings (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    -- What was rated: a call or a conversation (at least one), and the agent who handled it.
    call_id uuid,
    conversation_id uuid,
    agent_id uuid NOT NULL,
    score smallint NOT NULL CHECK (score BETWEEN 1 AND 5),
    comment text NOT NULL DEFAULT '' CHECK (length(comment) <= 500),
    source text NOT NULL CHECK (source IN ('survey', 'staff')),
    recorded_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CHECK (call_id IS NOT NULL OR conversation_id IS NOT NULL),
    FOREIGN KEY (tenant_id, call_id) REFERENCES dashboard.calls ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, conversation_id) REFERENCES dashboard.conversations ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, agent_id) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, recorded_by) REFERENCES dashboard.memberships
);
-- One rating per call and per conversation.
CREATE UNIQUE INDEX IF NOT EXISTS customer_ratings_call ON dashboard.customer_ratings (tenant_id, call_id) WHERE call_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS customer_ratings_conversation ON dashboard.customer_ratings (tenant_id, conversation_id) WHERE conversation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS customer_ratings_agent ON dashboard.customer_ratings (tenant_id, agent_id, created_at);

-- Points and incentives ----------------------------------------------------------------------------------------------
ALTER TABLE dashboard.finance_point_rules DROP CONSTRAINT IF EXISTS finance_point_rules_metric_check;
ALTER TABLE dashboard.finance_point_rules ADD CONSTRAINT finance_point_rules_metric_check CHECK (metric IN (
    'calls_answered', 'conversations_resolved', 'quality_high', 'campaign_calls',
    'first_contact_resolved', 'csat_positive', 'leads_mql', 'leads_sql', 'leads_won'));
-- [{ name, minPoints, multiplier }] in ascending minPoints; empty means the built-in tiers (server/finance.ts).
ALTER TABLE dashboard.finance_settings ADD COLUMN IF NOT EXISTS tiers jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(tiers) = 'array' AND jsonb_array_length(tiers) <= 5);
ALTER TABLE dashboard.incentive_quotes ADD COLUMN IF NOT EXISTS tier text CHECK (length(tier) <= 30);
ALTER TABLE dashboard.incentive_quotes ADD COLUMN IF NOT EXISTS multiplier numeric(4,2) NOT NULL DEFAULT 1 CHECK (multiplier BETWEEN 1 AND 5);

-- Access ---------------------------------------------------------------------------------------------------------------
ALTER TABLE dashboard.lead_stage_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.customer_ratings ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE
  item text;
BEGIN
  FOREACH item IN ARRAY ARRAY['lead_stage_events', 'customer_ratings'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'dashboard' AND tablename = item AND policyname = item || '_scope') THEN
      EXECUTE format('CREATE POLICY %I ON dashboard.%I TO dashboard_tenant
          USING (tenant_id = nullif(current_setting(''dashboard.tenant_id'', true), '''')::uuid)
          WITH CHECK (tenant_id = nullif(current_setting(''dashboard.tenant_id'', true), '''')::uuid)', item || '_scope', item);
    END IF;
  END LOOP;
END $$;
GRANT SELECT, INSERT ON dashboard.lead_stage_events TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE ON dashboard.customer_ratings TO dashboard_tenant;
REVOKE ALL ON FUNCTION dashboard.lead_stage_credit(uuid, uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION dashboard.record_lead_stages(uuid, uuid, text, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dashboard.lead_stage_credit(uuid, uuid, timestamptz) TO dashboard_tenant;
GRANT EXECUTE ON FUNCTION dashboard.record_lead_stages(uuid, uuid, text, uuid, timestamptz) TO dashboard_tenant;

COMMIT;
