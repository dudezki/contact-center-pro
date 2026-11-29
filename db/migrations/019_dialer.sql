-- Global dialer (server/dialer.ts): who may dial out, with which caller IDs and to which countries, per-country
-- rates, and a credit ledger per person. Calls are simulated: they appear on the Call dashboard and are charged.
--
-- Tenant isolation: every row carries its workspace, only the control role reaches these tables, and their
-- row-level security policies show a transaction only the workspace it has named (dashboard.tenant_id). Caller IDs
-- are the same workspace's synced numbers (composite foreign keys). Which person may see which rows is decided in
-- server/dialer.ts: people see only their own account, admins see everyone's in their workspace.
-- Money is numeric(12,4) in the workspace's currency. A balance is the sum of the person's ledger.
BEGIN;

CREATE TABLE IF NOT EXISTS dashboard.dialer_settings (
    tenant_id uuid PRIMARY KEY REFERENCES dashboard.tenants,
    currency text NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
    -- Per minute, for destinations without their own rate.
    default_rate numeric(10,4) NOT NULL DEFAULT 0.0200 CHECK (default_rate >= 0 AND default_rate <= 100),
    -- How many minutes of credit a call must have (and holds) when it starts.
    hold_minutes smallint NOT NULL DEFAULT 5 CHECK (hold_minutes BETWEEN 1 AND 60),
    updated_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dashboard.dialer_rates (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    -- Leading digits of an E.164 number without the +: a country calling code (44) or a narrower prefix (447).
    prefix text NOT NULL CHECK (prefix ~ '^[1-9][0-9]{0,6}$'),
    label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 60),
    rate numeric(10,4) NOT NULL CHECK (rate >= 0 AND rate <= 100),
    PRIMARY KEY (tenant_id, prefix)
);

CREATE TABLE IF NOT EXISTS dashboard.dialer_accounts (
    tenant_id uuid NOT NULL,
    user_id uuid NOT NULL,
    enabled boolean NOT NULL DEFAULT false,
    international boolean NOT NULL DEFAULT false,
    -- With international on: the calling codes allowed. Empty means every country.
    countries text[] NOT NULL DEFAULT '{}' CHECK (cardinality(countries) <= 60),
    -- Each month the balance is topped up to at least this amount (on first use that month).
    monthly_allowance numeric(12,4) NOT NULL DEFAULT 0 CHECK (monthly_allowance >= 0 AND monthly_allowance <= 100000),
    allowance_month date,
    default_number_id uuid,
    updated_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, user_id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships
);

CREATE TABLE IF NOT EXISTS dashboard.dialer_caller_ids (
    tenant_id uuid NOT NULL,
    user_id uuid NOT NULL,
    number_id uuid NOT NULL,
    PRIMARY KEY (tenant_id, user_id, number_id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.dialer_accounts ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, number_id) REFERENCES dashboard.telephony_numbers ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS dashboard.dialer_calls (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    caller_id text NOT NULL CHECK (caller_id ~ '^\+[1-9][0-9]{6,14}$'),
    destination text NOT NULL CHECK (destination ~ '^\+[1-9][0-9]{6,14}$'),
    international boolean NOT NULL,
    rate numeric(10,4) NOT NULL,
    max_seconds integer NOT NULL CHECK (max_seconds > 0),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
    started_at timestamptz NOT NULL DEFAULT now(),
    ended_at timestamptz,
    seconds integer CHECK (seconds >= 0),
    charge numeric(12,4) CHECK (charge >= 0),
    call_id uuid,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.dialer_accounts,
    FOREIGN KEY (tenant_id, call_id) REFERENCES dashboard.calls,
    CHECK ((status = 'active') = (ended_at IS NULL)),
    CHECK ((status = 'ended') = (seconds IS NOT NULL AND charge IS NOT NULL))
);
-- One live call per person.
CREATE UNIQUE INDEX IF NOT EXISTS dialer_calls_one_active ON dashboard.dialer_calls (tenant_id, user_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS dialer_calls_recent ON dashboard.dialer_calls (tenant_id, user_id, started_at DESC);

CREATE TABLE IF NOT EXISTS dashboard.dialer_ledger (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('top_up', 'allowance', 'adjustment', 'hold', 'release', 'charge')),
    amount numeric(12,4) NOT NULL CHECK (amount BETWEEN -100000 AND 100000),
    dialer_call_id uuid,
    note text CHECK (length(note) <= 200),
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.dialer_accounts,
    FOREIGN KEY (tenant_id, dialer_call_id) REFERENCES dashboard.dialer_calls,
    CHECK ((kind IN ('hold', 'release', 'charge')) = (dialer_call_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS dialer_ledger_person ON dashboard.dialer_ledger (tenant_id, user_id, created_at DESC);

-- Dialer calls are placed by a person, so the demo simulator leaves them alone (server/simulator.ts).
ALTER TABLE dashboard.calls ADD COLUMN IF NOT EXISTS dialer boolean NOT NULL DEFAULT false;

ALTER TABLE dashboard.dialer_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.dialer_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.dialer_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.dialer_caller_ids ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.dialer_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.dialer_ledger ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE
    name text;
BEGIN
    FOREACH name IN ARRAY ARRAY['dialer_settings', 'dialer_rates', 'dialer_accounts', 'dialer_caller_ids', 'dialer_calls', 'dialer_ledger'] LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON dashboard.%I', name || '_scope', name);
        EXECUTE format($p$CREATE POLICY %I ON dashboard.%I TO dashboard_control
            USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
            WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)$p$, name || '_scope', name);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.%I TO dashboard_control', name);
        EXECUTE format('REVOKE ALL ON dashboard.%I FROM dashboard_tenant', name);
    END LOOP;
END
$$;
-- The ledger is append-only, even for the server.
REVOKE UPDATE, DELETE ON dashboard.dialer_ledger FROM dashboard_control;

COMMIT;
