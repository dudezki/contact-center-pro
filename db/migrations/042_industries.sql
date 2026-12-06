-- Industries: each workspace's own pick-list for a contact's Industry (docs/09-quick-view.md, "Industry").
--
-- Industry used to be free text, so the same industry was spelled several ways. Now a contact's industry must be one
-- of its workspace's industries: the server matches it case-insensitively and stores the list's spelling. Admins and
-- managers (crm_manage) can add to the list; applied enrichment adds an industry the list does not have yet.
-- Every workspace starts with a standard list; this migration also adds each workspace's existing values (the most
-- used spelling of each) and rewrites contacts whose value differs from it only in case or spacing.
--
-- Additive and re-runnable: preview builds migrate the production database while production still runs the old
-- code, which keeps writing free text; running this again adds those values too.
BEGIN;

CREATE TABLE IF NOT EXISTS dashboard.industries (
    -- A workspace's list goes with it: every workspace gets entries it never added, which must not block removing it.
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants ON DELETE CASCADE,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80 AND name = btrim(name)),
    -- Who added it; null for the standard list and for values taken from existing contacts.
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, created_by) REFERENCES dashboard.memberships
);
-- One spelling per industry in a workspace.
CREATE UNIQUE INDEX IF NOT EXISTS industries_name ON dashboard.industries (tenant_id, lower(name));

-- The standard list every workspace starts with.
CREATE OR REPLACE FUNCTION dashboard.standard_industries() RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['Accounting', 'Banking', 'Construction', 'Dentistry', 'Education', 'Financial services', 'Food and beverages',
    'Government', 'Health care', 'Health, wellness and fitness', 'Hospitality', 'Hospitals and health care', 'Insurance',
    'IT services', 'Legal services', 'Logistics and supply chain', 'Manufacturing', 'Marketing and advertising',
    'Real estate', 'Retail', 'Software', 'Telecommunications', 'Transportation', 'Utilities']
$$;

-- A new workspace gets the standard list. Workspaces are created by the control role (platform provisioning,
-- self-serve sign-up) and the seed, none of which may write tenant tables, so this runs as the table owner.
CREATE OR REPLACE FUNCTION dashboard.seed_industries() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
BEGIN
  INSERT INTO dashboard.industries (tenant_id, name)
  SELECT NEW.id, s.name FROM unnest(dashboard.standard_industries()) AS s(name)
  ON CONFLICT (tenant_id, lower(name)) DO NOTHING;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS tenants_seed_industries ON dashboard.tenants;
CREATE TRIGGER tenants_seed_industries AFTER INSERT ON dashboard.tenants
    FOR EACH ROW EXECUTE FUNCTION dashboard.seed_industries();
REVOKE ALL ON FUNCTION dashboard.seed_industries() FROM PUBLIC;

-- Existing workspaces: the standard list, then each value their contacts already use, in its most used spelling.
INSERT INTO dashboard.industries (tenant_id, name)
SELECT t.id, s.name FROM dashboard.tenants t CROSS JOIN unnest(dashboard.standard_industries()) AS s(name)
ON CONFLICT (tenant_id, lower(name)) DO NOTHING;
INSERT INTO dashboard.industries (tenant_id, name)
SELECT DISTINCT ON (tenant_id, lower(value)) tenant_id, value
FROM (SELECT tenant_id, regexp_replace(btrim(industry), '\s+', ' ', 'g') AS value, count(*) AS uses
      FROM dashboard.people WHERE btrim(coalesce(industry, '')) <> ''
      GROUP BY 1, 2) AS used
ORDER BY tenant_id, lower(value), uses DESC, value
ON CONFLICT (tenant_id, lower(name)) DO NOTHING;
-- Contacts take the list's spelling; blank values become empty.
UPDATE dashboard.people p SET industry = i.name
FROM dashboard.industries i
WHERE i.tenant_id = p.tenant_id AND lower(i.name) = lower(regexp_replace(btrim(p.industry), '\s+', ' ', 'g'))
  AND p.industry IS DISTINCT FROM i.name;
UPDATE dashboard.people SET industry = NULL WHERE industry IS NOT NULL AND btrim(industry) = '';

-- Access ---------------------------------------------------------------------------------------------------------------
ALTER TABLE dashboard.industries ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'dashboard' AND tablename = 'industries' AND policyname = 'industries_scope') THEN
    CREATE POLICY industries_scope ON dashboard.industries TO dashboard_tenant
        USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
        WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
  END IF;
END $$;
GRANT SELECT, INSERT ON dashboard.industries TO dashboard_tenant;

COMMIT;
