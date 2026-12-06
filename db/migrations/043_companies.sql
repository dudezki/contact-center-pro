-- Companies (docs/24-companies.md): a workspace's organisations, linked to its contacts.
--
-- A contact's company used to be free text on people.company, with the company's industry, size and website on
-- each contact too. Now a company is its own record with those details, and company_contacts links contacts and
-- companies many-to-many; each contact has at most one primary company, which is what lists and leads show as its
-- company. Leads, calls, conversations, campaigns and prospect lists reach a company through its contacts.
--
-- companies_from_contacts() turns the free-text names into companies: one per name in a workspace (matching case
-- and spacing, spelled the most used way), with the industry, size and website its contacts hold most often, and
-- links those contacts to it as their primary company. This migration runs it for every workspace, and the seed
-- runs it after adding the demo contacts (scripts/seed.ts, scripts/vercel-db.ts).
--
-- people.company, industry, company_size and website stay as they were, unused by the new code, so rolling back
-- loses nothing. Additive and re-runnable: preview builds migrate the production database while production still
-- runs the old code; running this again picks up names the old code wrote in the meantime.
BEGIN;

CREATE TABLE IF NOT EXISTS dashboard.companies (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    slug text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120 AND name = btrim(name)),
    -- One of the workspace's industries (migration 042); the server checks it, like a contact's used to be.
    industry text CHECK (length(industry) <= 80),
    company_size text CHECK (company_size IN ('1-10', '11-50', '51-200', '201-1000', '1001+')),
    website text CHECK (length(website) <= 200),
    -- The company's LinkedIn page; a person's own profile stays on people.linkedin_url.
    linkedin_url text CHECK (length(linkedin_url) <= 200),
    location text CHECK (length(location) <= 120),
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    enriched_at timestamptz,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, created_by) REFERENCES dashboard.memberships
);
CREATE UNIQUE INDEX IF NOT EXISTS companies_slug ON dashboard.companies (tenant_id, slug);
-- One company per name in a workspace, whatever the case.
CREATE UNIQUE INDEX IF NOT EXISTS companies_name ON dashboard.companies (tenant_id, lower(name));

CREATE TABLE IF NOT EXISTS dashboard.company_contacts (
    tenant_id uuid NOT NULL,
    company_id uuid NOT NULL,
    person_id uuid NOT NULL,
    -- The company lists and leads show for the contact; at most one per contact.
    is_primary boolean NOT NULL DEFAULT false,
    -- Who linked them; null for links made from existing contacts.
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, company_id, person_id),
    FOREIGN KEY (tenant_id, company_id) REFERENCES dashboard.companies ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, person_id) REFERENCES dashboard.people ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, created_by) REFERENCES dashboard.memberships
);
CREATE UNIQUE INDEX IF NOT EXISTS company_contacts_primary ON dashboard.company_contacts (tenant_id, person_id) WHERE is_primary;
CREATE INDEX IF NOT EXISTS company_contacts_person ON dashboard.company_contacts (tenant_id, person_id);

-- Each edit of a company's details, like contact_field_changes for contacts. Append only.
CREATE TABLE IF NOT EXISTS dashboard.company_field_changes (
    tenant_id uuid NOT NULL,
    id bigint GENERATED ALWAYS AS IDENTITY,
    company_id uuid NOT NULL,
    field text NOT NULL CHECK (field IN ('name', 'industry', 'company_size', 'website', 'linkedin_url', 'location')),
    old_value text CHECK (length(old_value) <= 254),
    new_value text CHECK (length(new_value) <= 254),
    changed_by uuid NOT NULL,
    correlation_id text NOT NULL CHECK (length(correlation_id) <= 100),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, company_id) REFERENCES dashboard.companies ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, changed_by) REFERENCES dashboard.memberships,
    CHECK (old_value IS DISTINCT FROM new_value)
);
CREATE INDEX IF NOT EXISTS company_field_changes_company ON dashboard.company_field_changes (tenant_id, company_id, field, created_at DESC);

-- Company pages open at /companies/:slug. Same function as migration 040, plus companies (named after their name).
CREATE OR REPLACE FUNCTION dashboard.assign_slug() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
DECLARE
  source text;
  base text;
BEGIN
  IF TG_TABLE_NAME = 'people' THEN
    source := NEW.full_name;
  ELSIF TG_TABLE_NAME = 'campaigns' OR TG_TABLE_NAME = 'companies' THEN
    source := NEW.name;
  ELSIF TG_TABLE_NAME = 'leads' THEN
    SELECT full_name INTO source FROM dashboard.people WHERE tenant_id = NEW.tenant_id AND id = NEW.person_id;
  ELSIF TG_TABLE_NAME = 'memberships' THEN
    SELECT CASE WHEN u.issuer = 'local-password' THEN coalesce(nullif(btrim(p.full_name), ''), 'member') ELSE u.subject END
      INTO source FROM dashboard.users u LEFT JOIN dashboard.persons p ON p.id = u.person_id WHERE u.id = NEW.user_id;
  END IF;
  base := dashboard.slugify(source);
  IF TG_TABLE_NAME = 'campaigns' AND base IN ('inbound', 'outbound') THEN base := base || '-campaign'; END IF;
  NEW.slug := dashboard.free_slug(TG_RELID::regclass, NEW.tenant_id, base);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION dashboard.assign_slug() FROM PUBLIC;
DROP TRIGGER IF EXISTS companies_slug ON dashboard.companies;
CREATE TRIGGER companies_slug BEFORE INSERT ON dashboard.companies FOR EACH ROW EXECUTE FUNCTION dashboard.assign_slug();
DROP TRIGGER IF EXISTS companies_keep_slug ON dashboard.companies;
CREATE TRIGGER companies_keep_slug BEFORE UPDATE OF slug ON dashboard.companies FOR EACH ROW EXECUTE FUNCTION dashboard.keep_slug();

-- Free-text company names become companies, and their contacts link to them as primary. Only contacts without a
-- primary company are linked, so running it again never moves anyone. Returns the number of links made.
CREATE OR REPLACE FUNCTION dashboard.companies_from_contacts() RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, dashboard AS $$
DECLARE
  linked integer;
BEGIN
  WITH named AS (
    SELECT tenant_id, left(regexp_replace(btrim(company), '\s+', ' ', 'g'), 120) AS name, industry, company_size, website
    FROM dashboard.people WHERE btrim(coalesce(company, '')) <> ''
  )
  INSERT INTO dashboard.companies (tenant_id, name, industry, company_size, website)
  SELECT tenant_id, mode() WITHIN GROUP (ORDER BY name), mode() WITHIN GROUP (ORDER BY industry),
    mode() WITHIN GROUP (ORDER BY company_size), mode() WITHIN GROUP (ORDER BY website)
  FROM named GROUP BY tenant_id, lower(name)
  ON CONFLICT (tenant_id, lower(name)) DO NOTHING;

  INSERT INTO dashboard.company_contacts (tenant_id, company_id, person_id, is_primary)
  SELECT p.tenant_id, c.id, p.id, true
  FROM dashboard.people p
  JOIN dashboard.companies c ON c.tenant_id = p.tenant_id
    AND lower(c.name) = lower(left(regexp_replace(btrim(p.company), '\s+', ' ', 'g'), 120))
  WHERE btrim(coalesce(p.company, '')) <> ''
    AND NOT EXISTS (SELECT FROM dashboard.company_contacts k WHERE (k.tenant_id, k.person_id) = (p.tenant_id, p.id) AND k.is_primary)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS linked = ROW_COUNT;
  RETURN linked;
END $$;
REVOKE ALL ON FUNCTION dashboard.companies_from_contacts() FROM PUBLIC;

SELECT dashboard.companies_from_contacts();

-- Access ---------------------------------------------------------------------------------------------------------------
ALTER TABLE dashboard.companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.company_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.company_field_changes ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE
  item text;
BEGIN
  FOREACH item IN ARRAY ARRAY['companies', 'company_contacts', 'company_field_changes'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'dashboard' AND tablename = item AND policyname = item || '_scope') THEN
      EXECUTE format('CREATE POLICY %I ON dashboard.%I TO dashboard_tenant
          USING (tenant_id = nullif(current_setting(''dashboard.tenant_id'', true), '''')::uuid)
          WITH CHECK (tenant_id = nullif(current_setting(''dashboard.tenant_id'', true), '''')::uuid)', item || '_scope', item);
    END IF;
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON dashboard.companies TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.company_contacts TO dashboard_tenant;
GRANT SELECT, INSERT ON dashboard.company_field_changes TO dashboard_tenant;
REVOKE ALL ON dashboard.companies, dashboard.company_contacts, dashboard.company_field_changes FROM dashboard_control;

COMMIT;
