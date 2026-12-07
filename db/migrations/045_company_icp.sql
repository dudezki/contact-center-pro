-- Companies' web presence and ideal customer profiles (docs/24-companies.md, "Web presence" and "Ideal customers").
--
-- 1. A company keeps its Facebook, Instagram, YouTube and X pages beside its website and LinkedIn page, and its field
--    history accepts them.
-- 2. icp_profiles: a workspace's own ideal customer profiles, the clients the workspace itself wants. They have the
--    same shape as a campaign's ideal customer profile (campaign_setups, migration 010), which describes the customers
--    of the client a campaign works for, so one scoring function (server/icp.ts) reads both.
--
-- Additive and re-runnable: preview builds migrate the production database while production still runs the old code,
-- which neither reads nor writes the new columns or table.
BEGIN;

ALTER TABLE dashboard.companies ADD COLUMN IF NOT EXISTS facebook_url text CHECK (length(facebook_url) <= 200);
ALTER TABLE dashboard.companies ADD COLUMN IF NOT EXISTS instagram_url text CHECK (length(instagram_url) <= 200);
ALTER TABLE dashboard.companies ADD COLUMN IF NOT EXISTS youtube_url text CHECK (length(youtube_url) <= 200);
ALTER TABLE dashboard.companies ADD COLUMN IF NOT EXISTS x_url text CHECK (length(x_url) <= 200);

-- The history's field list gains the four pages. Dropped and added under its own name, so running this again ends the same.
ALTER TABLE dashboard.company_field_changes DROP CONSTRAINT IF EXISTS company_field_changes_field_check;
ALTER TABLE dashboard.company_field_changes ADD CONSTRAINT company_field_changes_field_check CHECK (field IN ('name', 'industry',
  'company_size', 'website', 'linkedin_url', 'location', 'facebook_url', 'instagram_url', 'youtube_url', 'x_url'));

CREATE TABLE IF NOT EXISTS dashboard.icp_profiles (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80 AND name = btrim(name)),
    description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
    -- What a good-fit company looks like. Sizes use the company size bands (migration 043).
    industries text[] NOT NULL DEFAULT '{}' CHECK (cardinality(industries) <= 20),
    company_sizes text[] NOT NULL DEFAULT '{}' CHECK (company_sizes <@ ARRAY['1-10', '11-50', '51-200', '201-1000', '1001+']),
    regions text[] NOT NULL DEFAULT '{}' CHECK (cardinality(regions) <= 20),
    -- Who to talk to there: matched against the job titles of the company's contacts.
    job_titles text[] NOT NULL DEFAULT '{}' CHECK (cardinality(job_titles) <= 20),
    -- How to talk to them: read by people on the contact page and by assistants.
    pain_points text NOT NULL DEFAULT '' CHECK (length(pain_points) <= 2000),
    value_proposition text NOT NULL DEFAULT '' CHECK (length(value_proposition) <= 2000),
    talk_track text NOT NULL DEFAULT '' CHECK (length(talk_track) <= 4000),
    disqualifiers text NOT NULL DEFAULT '' CHECK (length(disqualifiers) <= 1000),
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, created_by) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, updated_by) REFERENCES dashboard.memberships
);
-- One profile per name in a workspace, whatever the case.
CREATE UNIQUE INDEX IF NOT EXISTS icp_profiles_name ON dashboard.icp_profiles (tenant_id, lower(name));

ALTER TABLE dashboard.icp_profiles ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'dashboard' AND tablename = 'icp_profiles' AND policyname = 'icp_profiles_scope') THEN
    CREATE POLICY icp_profiles_scope ON dashboard.icp_profiles TO dashboard_tenant
      USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
  END IF;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.icp_profiles TO dashboard_tenant;
REVOKE ALL ON dashboard.icp_profiles FROM dashboard_control;

COMMIT;
