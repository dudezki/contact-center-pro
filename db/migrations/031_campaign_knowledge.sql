-- Campaign knowledge (docs/10-campaign-setup.md, "Knowledge"): what an AI agent knows about the client account a
-- campaign works. It replaces the campaign persona: AI calls are always taken by an AI Layer agent, which speaks from
-- its own profile with the campaign's script, customer profile and this knowledge as context. The persona columns
-- of campaign_setups stay (no data is dropped) but the app no longer writes or uses them.
--
-- Additive and re-runnable: preview builds migrate the production database while production still runs the old code.
BEGIN;

-- Company details, products and pricing, policies, FAQs and rules, as one validated document (server/campaigns.ts).
ALTER TABLE dashboard.campaign_setups ADD COLUMN IF NOT EXISTS knowledge jsonb NOT NULL DEFAULT '{}'
    CHECK (jsonb_typeof(knowledge) = 'object' AND octet_length(knowledge::text) <= 60000);

-- Uploaded knowledge documents: the file as uploaded and its text, extracted once on upload. Agents get the text as
-- context on calls and simulations; at most 10 files of 4 MB each per campaign (checked by the app).
CREATE TABLE IF NOT EXISTS dashboard.campaign_documents (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    campaign_id uuid NOT NULL,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    media_type text NOT NULL CHECK (media_type IN ('application/pdf', 'text/plain', 'text/markdown', 'text/csv')),
    size integer NOT NULL CHECK (size BETWEEN 1 AND 4194304),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    data bytea NOT NULL,
    content text NOT NULL CHECK (length(content) <= 200000),
    pages integer CHECK (pages >= 0),
    uploaded_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, campaign_id) REFERENCES dashboard.campaigns ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, uploaded_by) REFERENCES dashboard.memberships
);
CREATE INDEX IF NOT EXISTS campaign_documents_campaign ON dashboard.campaign_documents (tenant_id, campaign_id, created_at);

ALTER TABLE dashboard.campaign_documents ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'dashboard' AND tablename = 'campaign_documents' AND policyname = 'campaign_documents_scope') THEN
    CREATE POLICY campaign_documents_scope ON dashboard.campaign_documents TO dashboard_tenant
        USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
        WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
  END IF;
END $$;
GRANT SELECT, INSERT, DELETE ON dashboard.campaign_documents TO dashboard_tenant;
REVOKE ALL ON dashboard.campaign_documents FROM dashboard_control;

COMMIT;
