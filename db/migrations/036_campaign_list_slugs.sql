-- Campaigns split into an Inbound and an Outbound list at /workspaces/:workspace/campaigns/inbound and
-- /campaigns/outbound, beside the campaign pages at /campaigns/:slug. A campaign whose slug were exactly "inbound" or
-- "outbound" would be hidden behind a list page, so those two words are reserved: a campaign named "Inbound" gets
-- the slug inbound-campaign (then inbound-campaign-2 and so on). A check constraint backs the trigger.
--
-- Re-runnable: the function is replaced with the same result, a row is renamed only while it still holds a reserved
-- slug, and the constraint is added only when missing.
BEGIN;

-- The same function as migration 009, plus the reserved campaign words.
CREATE OR REPLACE FUNCTION dashboard.assign_slug() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
DECLARE
  source text;
  base text;
BEGIN
  IF TG_TABLE_NAME = 'people' THEN
    source := NEW.full_name;
  ELSIF TG_TABLE_NAME = 'campaigns' THEN
    source := NEW.name;
  ELSIF TG_TABLE_NAME = 'leads' THEN
    SELECT full_name INTO source FROM dashboard.people WHERE tenant_id = NEW.tenant_id AND id = NEW.person_id;
  ELSIF TG_TABLE_NAME = 'memberships' THEN
    SELECT subject INTO source FROM dashboard.users WHERE id = NEW.user_id;
  END IF;
  base := dashboard.slugify(source);
  IF TG_TABLE_NAME = 'campaigns' AND base IN ('inbound', 'outbound') THEN base := base || '-campaign'; END IF;
  NEW.slug := dashboard.free_slug(TG_RELID::regclass, NEW.tenant_id, base);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION dashboard.assign_slug() FROM PUBLIC;

-- Slugs never change, except here: a campaign on a reserved word moves once, and its old address now opens the
-- list of its direction, where it is listed.
DO $$
DECLARE r record;
BEGIN
  IF EXISTS (SELECT FROM dashboard.campaigns WHERE slug IN ('inbound', 'outbound')) THEN
    ALTER TABLE dashboard.campaigns DISABLE TRIGGER campaigns_keep_slug;
    FOR r IN SELECT tenant_id, id, slug FROM dashboard.campaigns WHERE slug IN ('inbound', 'outbound') ORDER BY tenant_id, created_at, id LOOP
      UPDATE dashboard.campaigns SET slug = dashboard.free_slug('dashboard.campaigns', r.tenant_id, r.slug || '-campaign')
        WHERE tenant_id = r.tenant_id AND id = r.id;
    END LOOP;
    ALTER TABLE dashboard.campaigns ENABLE TRIGGER campaigns_keep_slug;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'campaigns_slug_not_list' AND conrelid = 'dashboard.campaigns'::regclass) THEN
    ALTER TABLE dashboard.campaigns ADD CONSTRAINT campaigns_slug_not_list CHECK (slug NOT IN ('inbound', 'outbound'));
  END IF;
END $$;

COMMIT;
