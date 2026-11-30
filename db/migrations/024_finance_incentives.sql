-- Finance: incentive quotes for human agents, priced from qualifying points (docs/19-finance-incentives.md).
-- Points are derived from existing work (answered calls, resolved conversations, high quality scorecards,
-- campaign calls) with per-workspace rules. A quote is a snapshot of one agent's points for a period.
-- Re-runnable: preview builds run migrations against the shared database.
BEGIN;

-- Finance and HR roles. HR's own tables come in a later migration; the role is added here so the
-- constraint is defined in one place.
ALTER TABLE dashboard.memberships DROP CONSTRAINT IF EXISTS memberships_role_check;
ALTER TABLE dashboard.memberships ADD CONSTRAINT memberships_role_check
    CHECK (role IN ('admin', 'manager', 'supervisor', 'quality', 'agent', 'viewer', 'finance', 'hr'));
ALTER TABLE dashboard.invitations DROP CONSTRAINT IF EXISTS invitations_role_check;
ALTER TABLE dashboard.invitations ADD CONSTRAINT invitations_role_check
    CHECK (role IN ('admin', 'manager', 'supervisor', 'quality', 'agent', 'viewer', 'finance', 'hr'));

-- How points turn into money, and how many points an agent needs before a quote qualifies.
CREATE TABLE IF NOT EXISTS dashboard.finance_settings (
    tenant_id uuid PRIMARY KEY REFERENCES dashboard.tenants,
    currency text NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
    amount_per_point numeric(10,2) NOT NULL DEFAULT 0.75 CHECK (amount_per_point >= 0 AND amount_per_point <= 10000),
    min_points integer NOT NULL DEFAULT 25 CHECK (min_points BETWEEN 0 AND 100000),
    updated_by uuid REFERENCES dashboard.users,
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- Points per unit of each qualifying metric. The metric list is fixed in server/finance.ts.
CREATE TABLE IF NOT EXISTS dashboard.finance_point_rules (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    metric text NOT NULL CHECK (metric IN ('calls_answered', 'conversations_resolved', 'quality_high', 'campaign_calls')),
    points numeric(8,2) NOT NULL CHECK (points >= 0 AND points <= 1000),
    active boolean NOT NULL DEFAULT true,
    PRIMARY KEY (tenant_id, metric)
);

CREATE TABLE IF NOT EXISTS dashboard.incentive_quotes (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    number integer NOT NULL CHECK (number > 0),
    agent_id uuid NOT NULL,
    period_start date NOT NULL,
    period_end date NOT NULL,
    -- [{ metric, count, points, total }], written by the server from the rules in force.
    lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND octet_length(lines::text) <= 4000),
    total_points numeric(12,2) NOT NULL CHECK (total_points >= 0),
    amount_per_point numeric(10,2) NOT NULL CHECK (amount_per_point >= 0),
    amount numeric(12,2) NOT NULL CHECK (amount >= 0),
    currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
    note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
    created_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    approved_by uuid,
    approved_at timestamptz,
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, number),
    UNIQUE (tenant_id, agent_id, period_start, period_end),
    FOREIGN KEY (tenant_id, agent_id) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, created_by) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, approved_by) REFERENCES dashboard.memberships,
    CHECK (period_end >= period_start AND period_end - period_start <= 366),
    CHECK ((status = 'approved') = (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS incentive_quotes_agent ON dashboard.incentive_quotes (tenant_id, agent_id, period_end DESC);

ALTER TABLE dashboard.finance_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.finance_point_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.incentive_quotes ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE
  item text;
BEGIN
  FOREACH item IN ARRAY ARRAY['finance_settings', 'finance_point_rules', 'incentive_quotes'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'dashboard' AND tablename = item AND policyname = item || '_scope') THEN
      EXECUTE format('CREATE POLICY %I ON dashboard.%I TO dashboard_tenant
          USING (tenant_id = nullif(current_setting(''dashboard.tenant_id'', true), '''')::uuid)
          WITH CHECK (tenant_id = nullif(current_setting(''dashboard.tenant_id'', true), '''')::uuid)', item || '_scope', item);
    END IF;
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON dashboard.finance_settings TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE ON dashboard.finance_point_rules TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.incentive_quotes TO dashboard_tenant;

COMMIT;
