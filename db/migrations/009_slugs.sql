-- Readable page addresses. Contacts, leads, campaigns and members open at /workspaces/:workspace/:section/:slug,
-- for example /contacts/ana-cruz, instead of a raw id. A slug is unique within its tenant and table, comes only
-- from a name (never a phone number or email), and never changes after it is assigned, so links keep working
-- when the same name appears again: the second Ana Cruz becomes ana-cruz-2. A slug is not an access check;
-- every detail endpoint still authorizes the caller by role and workspace.
BEGIN;

-- Lowercase ASCII words joined by hyphens, at most 60 characters. Common accented letters fold to ASCII.
CREATE FUNCTION dashboard.slugify(value text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(nullif(rtrim(left(trim(BOTH '-' FROM regexp_replace(lower(translate(coalesce(value, ''),
    'ÀÁÂÃÄÅàáâãäåÇçÈÉÊËèéêëÌÍÎÏìíîïÑñÒÓÔÕÖØòóôõöøÙÚÛÜùúûüÝýÿ',
    'AAAAAAaaaaaaCcEEEEeeeeIIIIiiiiNnOOOOOOooooooUUUUuuuuYyy')), '[^a-z0-9]+', '-', 'g')), 60), '-'), ''), 'item')
$$;

-- The first free slug for a base within a tenant: base, then base-2, base-3 and so on. It runs as the table
-- owner so it sees every row of the tenant whichever role inserts, and a transaction lock on the base keeps
-- two inserts of the same name from picking the same slug.
CREATE FUNCTION dashboard.free_slug(target regclass, tenant uuid, base text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
DECLARE
  candidate text := base;
  n integer := 1;
  taken boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(target::text), hashtext(tenant::text || '/' || base));
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE tenant_id = $1 AND slug = $2)', target)
      INTO taken USING tenant, candidate;
    EXIT WHEN NOT taken;
    n := n + 1;
    candidate := base || '-' || n;
  END LOOP;
  RETURN candidate;
END $$;
REVOKE ALL ON FUNCTION dashboard.free_slug(regclass, uuid, text) FROM PUBLIC;

-- Assigns the slug on insert from the row's name. Whatever slug an insert supplies is replaced.
CREATE FUNCTION dashboard.assign_slug() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
DECLARE
  source text;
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
  NEW.slug := dashboard.free_slug(TG_RELID::regclass, NEW.tenant_id, dashboard.slugify(source));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION dashboard.assign_slug() FROM PUBLIC;

ALTER TABLE dashboard.people ADD COLUMN slug text CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
ALTER TABLE dashboard.leads ADD COLUMN slug text CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
ALTER TABLE dashboard.campaigns ADD COLUMN slug text CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
ALTER TABLE dashboard.memberships ADD COLUMN slug text CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
CREATE UNIQUE INDEX people_slug ON dashboard.people (tenant_id, slug);
CREATE UNIQUE INDEX leads_slug ON dashboard.leads (tenant_id, slug);
CREATE UNIQUE INDEX campaigns_slug ON dashboard.campaigns (tenant_id, slug);
CREATE UNIQUE INDEX memberships_slug ON dashboard.memberships (tenant_id, slug);

-- Existing rows, oldest first, so the earliest of two people with one name keeps the plain slug.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tenant_id, id, full_name FROM dashboard.people ORDER BY tenant_id, created_at, id LOOP
    UPDATE dashboard.people SET slug = dashboard.free_slug('dashboard.people', r.tenant_id, dashboard.slugify(r.full_name))
      WHERE tenant_id = r.tenant_id AND id = r.id;
  END LOOP;
  FOR r IN SELECT l.tenant_id, l.id, p.full_name FROM dashboard.leads l
      JOIN dashboard.people p ON (p.tenant_id, p.id) = (l.tenant_id, l.person_id) ORDER BY l.tenant_id, l.created_at, l.id LOOP
    UPDATE dashboard.leads SET slug = dashboard.free_slug('dashboard.leads', r.tenant_id, dashboard.slugify(r.full_name))
      WHERE tenant_id = r.tenant_id AND id = r.id;
  END LOOP;
  FOR r IN SELECT tenant_id, id, name FROM dashboard.campaigns ORDER BY tenant_id, created_at, id LOOP
    UPDATE dashboard.campaigns SET slug = dashboard.free_slug('dashboard.campaigns', r.tenant_id, dashboard.slugify(r.name))
      WHERE tenant_id = r.tenant_id AND id = r.id;
  END LOOP;
  FOR r IN SELECT m.tenant_id, m.user_id, u.subject FROM dashboard.memberships m
      JOIN dashboard.users u ON u.id = m.user_id ORDER BY m.tenant_id, u.subject LOOP
    UPDATE dashboard.memberships SET slug = dashboard.free_slug('dashboard.memberships', r.tenant_id, dashboard.slugify(r.subject))
      WHERE tenant_id = r.tenant_id AND user_id = r.user_id;
  END LOOP;
END $$;

ALTER TABLE dashboard.people ALTER COLUMN slug SET NOT NULL;
ALTER TABLE dashboard.leads ALTER COLUMN slug SET NOT NULL;
ALTER TABLE dashboard.campaigns ALTER COLUMN slug SET NOT NULL;
ALTER TABLE dashboard.memberships ALTER COLUMN slug SET NOT NULL;

CREATE TRIGGER people_slug BEFORE INSERT ON dashboard.people FOR EACH ROW EXECUTE FUNCTION dashboard.assign_slug();
CREATE TRIGGER leads_slug BEFORE INSERT ON dashboard.leads FOR EACH ROW EXECUTE FUNCTION dashboard.assign_slug();
CREATE TRIGGER campaigns_slug BEFORE INSERT ON dashboard.campaigns FOR EACH ROW EXECUTE FUNCTION dashboard.assign_slug();
CREATE TRIGGER memberships_slug BEFORE INSERT ON dashboard.memberships FOR EACH ROW EXECUTE FUNCTION dashboard.assign_slug();

-- Slugs never change once assigned, so links stay valid.
CREATE FUNCTION dashboard.keep_slug() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.slug IS DISTINCT FROM OLD.slug THEN RAISE EXCEPTION 'slug is immutable' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER people_keep_slug BEFORE UPDATE OF slug ON dashboard.people FOR EACH ROW EXECUTE FUNCTION dashboard.keep_slug();
CREATE TRIGGER leads_keep_slug BEFORE UPDATE OF slug ON dashboard.leads FOR EACH ROW EXECUTE FUNCTION dashboard.keep_slug();
CREATE TRIGGER campaigns_keep_slug BEFORE UPDATE OF slug ON dashboard.campaigns FOR EACH ROW EXECUTE FUNCTION dashboard.keep_slug();
CREATE TRIGGER memberships_keep_slug BEFORE UPDATE OF slug ON dashboard.memberships FOR EACH ROW EXECUTE FUNCTION dashboard.keep_slug();

COMMIT;
