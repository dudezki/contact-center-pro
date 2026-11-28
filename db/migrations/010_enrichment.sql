-- Contact enrichment (docs/10-enrichment.md). A manager picks contacts and a data provider, reviews what the
-- provider found field by field, and applies only what they accept. Every proposal is stored with the value it
-- would replace, so applying is checked against the contact as it is now, and the applied rows are the
-- contact's enrichment history.
--
-- Isolation:
--   * Data Hub is the platform's own reference data. It has no tenant column and is never built from any
--     tenant's contacts, so enriching from it cannot reveal another tenant's people.
--   * External sources (Apollo) are configured per tenant under row-level security. Their API keys are
--     encrypted by the server (server/secrets.ts), kept in their own table apart from other tenant
--     integrations, and the tenant role cannot read the key column at all: only the definer function below
--     returns it, and only for the tenant in the current transaction's context.
BEGIN;

-- Fields enrichment may fill. Name, phone, segment, calling preference and owner are never enriched.
ALTER TABLE dashboard.people
    ADD COLUMN location text CHECK (length(location) <= 120),
    ADD COLUMN industry text CHECK (length(industry) <= 80),
    ADD COLUMN company_size text CHECK (company_size IN ('1-10', '11-50', '51-200', '201-1000', '1001+')),
    ADD COLUMN linkedin_url text CHECK (length(linkedin_url) <= 200 AND linkedin_url ~ '^https://([a-z]+\.)?linkedin\.com/in/[A-Za-z0-9_%-]+/?$'),
    ADD COLUMN website text CHECK (length(website) <= 200 AND website ~ '^https?://[A-Za-z0-9.-]+\.[A-Za-z]{2,}(/\S*)?$'),
    ADD COLUMN enriched_at timestamptz;

-- Data Hub: platform reference records, matched by email or by name and company.
CREATE TABLE dashboard.data_hub_people (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text CHECK (length(email) <= 254 AND email LIKE '%_@_%'),
    full_name text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 120),
    company text CHECK (length(company) <= 120),
    title text CHECK (length(title) <= 120),
    location text CHECK (length(location) <= 120),
    industry text CHECK (length(industry) <= 80),
    company_size text CHECK (company_size IN ('1-10', '11-50', '51-200', '201-1000', '1001+')),
    linkedin_url text CHECK (length(linkedin_url) <= 200),
    website text CHECK (length(website) <= 200),
    verified_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX data_hub_email ON dashboard.data_hub_people (lower(email)) WHERE email IS NOT NULL;
CREATE INDEX data_hub_name_company ON dashboard.data_hub_people (lower(full_name), lower(company));
GRANT SELECT ON dashboard.data_hub_people TO dashboard_tenant;

-- External sources a tenant turned on. Data Hub needs no row: it is always available.
CREATE TABLE dashboard.enrichment_sources (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    provider text NOT NULL CHECK (provider IN ('apollo')),
    enabled boolean NOT NULL DEFAULT false,
    -- Sandbox returns sample data without calling the provider; live calls it with the tenant's key.
    mode text NOT NULL DEFAULT 'sandbox' CHECK (mode IN ('sandbox', 'live')),
    -- AES-256-GCM: 12-byte nonce, 16-byte tag, ciphertext. Never granted to the tenant role.
    secret bytea,
    has_key boolean GENERATED ALWAYS AS (secret IS NOT NULL) STORED,
    key_hint text CHECK (key_hint ~ '^[A-Za-z0-9_-]{1,4}$'),
    updated_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, provider),
    FOREIGN KEY (tenant_id, updated_by) REFERENCES dashboard.memberships,
    CHECK (mode = 'sandbox' OR secret IS NOT NULL)
);
ALTER TABLE dashboard.enrichment_sources ENABLE ROW LEVEL SECURITY;
CREATE POLICY enrichment_source_scope ON dashboard.enrichment_sources TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT (tenant_id, provider, enabled, mode, has_key, key_hint, updated_by, updated_at) ON dashboard.enrichment_sources TO dashboard_tenant;
GRANT INSERT (tenant_id, provider, enabled, mode, updated_by, updated_at) ON dashboard.enrichment_sources TO dashboard_tenant;
GRANT UPDATE (enabled, mode, secret, key_hint, updated_by, updated_at) ON dashboard.enrichment_sources TO dashboard_tenant;

-- The sealed key of one provider for the tenant in context. A missing context returns nothing.
CREATE FUNCTION dashboard.enrichment_secret(source text) RETURNS bytea
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
  SELECT secret FROM dashboard.enrichment_sources
  WHERE tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid AND provider = source AND enabled
$$;
REVOKE ALL ON FUNCTION dashboard.enrichment_secret(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dashboard.enrichment_secret(text) TO dashboard_tenant;

-- One lookup: who asked, which source, and for how many contacts. A preview expires after 30 minutes.
CREATE TABLE dashboard.enrichment_runs (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    provider text NOT NULL CHECK (provider IN ('data_hub', 'apollo')),
    mode text NOT NULL CHECK (mode IN ('native', 'sandbox', 'live')),
    status text NOT NULL DEFAULT 'previewed' CHECK (status IN ('previewed', 'applied')),
    requested_by uuid NOT NULL,
    people integer NOT NULL CHECK (people BETWEEN 1 AND 100),
    matched integer NOT NULL CHECK (matched BETWEEN 0 AND people),
    applied integer CHECK (applied >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    applied_at timestamptz,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, requested_by) REFERENCES dashboard.memberships
);

-- What a provider found for one field of one contact, and what happened to it. The current value is the
-- contact's value when the preview ran; applying writes only where the contact still holds it.
CREATE TABLE dashboard.enrichment_proposals (
    tenant_id uuid NOT NULL,
    run_id uuid NOT NULL,
    person_id uuid NOT NULL,
    field text NOT NULL CHECK (field IN ('email', 'company', 'title', 'location', 'industry', 'company_size', 'linkedin_url', 'website')),
    current_value text,
    proposed_value text NOT NULL CHECK (length(proposed_value) BETWEEN 1 AND 254),
    confidence numeric(3, 2) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
    decision text NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending', 'applied', 'kept', 'stale')),
    PRIMARY KEY (tenant_id, run_id, person_id, field),
    FOREIGN KEY (tenant_id, run_id) REFERENCES dashboard.enrichment_runs,
    FOREIGN KEY (tenant_id, person_id) REFERENCES dashboard.people,
    CHECK (proposed_value IS DISTINCT FROM current_value)
);
CREATE INDEX ON dashboard.enrichment_proposals (tenant_id, person_id) WHERE decision = 'applied';

ALTER TABLE dashboard.enrichment_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.enrichment_proposals ENABLE ROW LEVEL SECURITY;
CREATE POLICY enrichment_run_scope ON dashboard.enrichment_runs TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
CREATE POLICY enrichment_proposal_scope ON dashboard.enrichment_proposals TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT ON dashboard.enrichment_runs, dashboard.enrichment_proposals TO dashboard_tenant;
GRANT UPDATE (status, applied, applied_at) ON dashboard.enrichment_runs TO dashboard_tenant;
GRANT UPDATE (decision) ON dashboard.enrichment_proposals TO dashboard_tenant;

COMMIT;
