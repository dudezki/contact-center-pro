-- Profile photos and web pages for companies and contacts (docs/24-companies.md, "Editing a profile").
--
-- 1. An optional picture per company (its logo) and per contact, shown on the record's page and in the companies list;
--    initials when there is none. Like assistant avatars (migration 032): the browser crops and scales the picture to
--    256×256 before upload, and the server accepts only PNG, JPEG or WebP (never SVG) up to 256 KB. The picture's
--    SHA-256 sits on the record so lists name it without reading it, and its URL changes with it.
-- 2. A contact keeps the same Facebook, Instagram, YouTube and X pages a company does (migration 045), and the
--    contact field history accepts them.
--
-- Additive and re-runnable: preview builds migrate the production database while production still runs the old code,
-- which neither reads nor writes the new columns or tables.
BEGIN;

ALTER TABLE dashboard.companies ADD COLUMN IF NOT EXISTS photo_hash text CHECK (photo_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE dashboard.people ADD COLUMN IF NOT EXISTS photo_hash text CHECK (photo_hash ~ '^[0-9a-f]{64}$');

CREATE TABLE IF NOT EXISTS dashboard.company_photos (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    company_id uuid NOT NULL,
    media_type text NOT NULL CHECK (media_type IN ('image/png', 'image/jpeg', 'image/webp')),
    data bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 262144),
    updated_by uuid NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, company_id),
    FOREIGN KEY (tenant_id, company_id) REFERENCES dashboard.companies ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, updated_by) REFERENCES dashboard.memberships
);
CREATE TABLE IF NOT EXISTS dashboard.person_photos (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    person_id uuid NOT NULL,
    media_type text NOT NULL CHECK (media_type IN ('image/png', 'image/jpeg', 'image/webp')),
    data bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 262144),
    updated_by uuid NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, person_id),
    FOREIGN KEY (tenant_id, person_id) REFERENCES dashboard.people ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, updated_by) REFERENCES dashboard.memberships
);

ALTER TABLE dashboard.company_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.person_photos ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'dashboard' AND tablename = 'company_photos' AND policyname = 'company_photos_scope') THEN
    CREATE POLICY company_photos_scope ON dashboard.company_photos TO dashboard_tenant
        USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
        WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'dashboard' AND tablename = 'person_photos' AND policyname = 'person_photos_scope') THEN
    CREATE POLICY person_photos_scope ON dashboard.person_photos TO dashboard_tenant
        USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
        WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
  END IF;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.company_photos, dashboard.person_photos TO dashboard_tenant;
REVOKE ALL ON dashboard.company_photos, dashboard.person_photos FROM dashboard_control;

ALTER TABLE dashboard.people ADD COLUMN IF NOT EXISTS facebook_url text CHECK (length(facebook_url) <= 200);
ALTER TABLE dashboard.people ADD COLUMN IF NOT EXISTS instagram_url text CHECK (length(instagram_url) <= 200);
ALTER TABLE dashboard.people ADD COLUMN IF NOT EXISTS youtube_url text CHECK (length(youtube_url) <= 200);
ALTER TABLE dashboard.people ADD COLUMN IF NOT EXISTS x_url text CHECK (length(x_url) <= 200);

-- The contact history's field list gains the four pages. Dropped and added under its own name, so running this again
-- ends the same.
ALTER TABLE dashboard.contact_field_changes DROP CONSTRAINT IF EXISTS contact_field_changes_field_check;
ALTER TABLE dashboard.contact_field_changes ADD CONSTRAINT contact_field_changes_field_check CHECK (field IN ('full_name', 'phone',
  'email', 'company', 'title', 'segment', 'do_not_call', 'location', 'industry', 'company_size', 'linkedin_url', 'website',
  'facebook_url', 'instagram_url', 'youtube_url', 'x_url'));

COMMIT;
