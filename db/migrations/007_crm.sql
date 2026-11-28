-- CRM: the people a tenant calls or hears from, prospect lists built from them, and (in 008) leads.
-- People hold personal data. Rows are tenant-scoped under row-level security, only CRM roles
-- read them, and call records keep a masked number instead of the person's phone.
BEGIN;

CREATE TABLE dashboard.people (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    full_name text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 120),
    phone text NOT NULL CHECK (phone ~ '^\+?[0-9 ().-]{7,30}$'),
    email text CHECK (length(email) <= 254 AND email LIKE '%_@_%'),
    company text CHECK (length(company) <= 120),
    title text CHECK (length(title) <= 120),
    segment text NOT NULL DEFAULT 'consumer' CHECK (segment IN ('consumer', 'small_business', 'enterprise')),
    -- People who asked not to be called are kept out of outbound campaigns.
    do_not_call boolean NOT NULL DEFAULT false,
    source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'import', 'inbound_call', 'referral')),
    owner_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, owner_id) REFERENCES dashboard.memberships
);
-- Phone numbers compare by their digits, so formatting differences do not create duplicates.
CREATE UNIQUE INDEX people_phone_digits ON dashboard.people (tenant_id, regexp_replace(phone, '\D', '', 'g'));
CREATE INDEX ON dashboard.people (tenant_id, full_name);

-- Prospecting: saved lists of people that outbound campaigns dial.
CREATE TABLE dashboard.prospect_lists (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
    created_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, created_by) REFERENCES dashboard.memberships
);
CREATE TABLE dashboard.prospect_list_members (
    tenant_id uuid NOT NULL,
    list_id uuid NOT NULL,
    person_id uuid NOT NULL,
    PRIMARY KEY (tenant_id, list_id, person_id),
    FOREIGN KEY (tenant_id, list_id) REFERENCES dashboard.prospect_lists,
    FOREIGN KEY (tenant_id, person_id) REFERENCES dashboard.people
);

ALTER TABLE dashboard.people ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.prospect_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.prospect_list_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY person_scope ON dashboard.people TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
CREATE POLICY prospect_list_scope ON dashboard.prospect_lists TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
CREATE POLICY prospect_member_scope ON dashboard.prospect_list_members TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON dashboard.people TO dashboard_tenant;
GRANT SELECT, INSERT ON dashboard.prospect_lists TO dashboard_tenant;
GRANT SELECT, INSERT ON dashboard.prospect_list_members TO dashboard_tenant;

COMMIT;
