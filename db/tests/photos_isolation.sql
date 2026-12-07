\set ON_ERROR_STOP on
-- Company and contact photos (migration 047): only PNG, JPEG or WebP; each workspace sees and changes only its own
-- photos; the control role has no access; deleting the record deletes its photo. Contacts' new web pages are recorded
-- in field history.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES
    ('70000000-0000-0000-0000-000000000046', 'photos-a', 'Photos A'),
    ('80000000-0000-0000-0000-000000000046', 'photos-b', 'Photos B');
INSERT INTO dashboard.users (id, issuer, subject) VALUES ('79000000-0000-0000-0000-000000000046', 'iso', 'photo-admin');
INSERT INTO dashboard.memberships VALUES
    ('70000000-0000-0000-0000-000000000046', '79000000-0000-0000-0000-000000000046', 'admin', true),
    ('80000000-0000-0000-0000-000000000046', '79000000-0000-0000-0000-000000000046', 'admin', true);
INSERT INTO dashboard.companies (tenant_id, id, name) VALUES
    ('70000000-0000-0000-0000-000000000046', '71000000-0000-0000-0000-000000000046', 'Photo Co'),
    ('80000000-0000-0000-0000-000000000046', '81000000-0000-0000-0000-000000000046', 'Photo Co');
INSERT INTO dashboard.people (tenant_id, id, full_name, phone, x_url) VALUES
    ('70000000-0000-0000-0000-000000000046', '72000000-0000-0000-0000-000000000046', 'Ana A', '+1 555 010 4601', 'https://x.com/ana'),
    ('80000000-0000-0000-0000-000000000046', '82000000-0000-0000-0000-000000000046', 'Ben B', '+1 555 010 4602', NULL);
INSERT INTO dashboard.company_photos (tenant_id, company_id, media_type, data, updated_by) VALUES
    ('70000000-0000-0000-0000-000000000046', '71000000-0000-0000-0000-000000000046', 'image/png', '\x89504e47', '79000000-0000-0000-0000-000000000046'),
    ('80000000-0000-0000-0000-000000000046', '81000000-0000-0000-0000-000000000046', 'image/png', '\x89504e47', '79000000-0000-0000-0000-000000000046');
INSERT INTO dashboard.person_photos (tenant_id, person_id, media_type, data, updated_by) VALUES
    ('70000000-0000-0000-0000-000000000046', '72000000-0000-0000-0000-000000000046', 'image/webp', '\x52494646', '79000000-0000-0000-0000-000000000046'),
    ('80000000-0000-0000-0000-000000000046', '82000000-0000-0000-0000-000000000046', 'image/webp', '\x52494646', '79000000-0000-0000-0000-000000000046');

DO $$
BEGIN
    UPDATE dashboard.company_photos SET media_type = 'image/svg+xml' WHERE company_id = '71000000-0000-0000-0000-000000000046';
    RAISE EXCEPTION 'A company photo took an SVG type';
EXCEPTION WHEN check_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.contact_field_changes (tenant_id, person_id, field, old_value, new_value, changed_by, correlation_id) VALUES
        ('70000000-0000-0000-0000-000000000046', '72000000-0000-0000-0000-000000000046', 'x_url', NULL, 'https://x.com/ana', '79000000-0000-0000-0000-000000000046', 'photos-test');
EXCEPTION WHEN check_violation THEN
    RAISE EXCEPTION 'Contact field history does not accept the contact''s web pages';
END
$$;

SET LOCAL ROLE dashboard_tenant;
SELECT set_config('dashboard.tenant_id', '70000000-0000-0000-0000-000000000046', true);
DO $$
BEGIN
    IF (SELECT count(*) FROM dashboard.company_photos) <> 1 OR (SELECT count(*) FROM dashboard.person_photos) <> 1 THEN
        RAISE EXCEPTION 'Workspace A sees another workspace''s photos';
    END IF;
    UPDATE dashboard.company_photos SET media_type = 'image/jpeg' WHERE company_id = '81000000-0000-0000-0000-000000000046';
    DELETE FROM dashboard.person_photos WHERE person_id = '82000000-0000-0000-0000-000000000046';
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.person_photos (tenant_id, person_id, media_type, data, updated_by) VALUES
        ('80000000-0000-0000-0000-000000000046', '82000000-0000-0000-0000-000000000046', 'image/png', '\x00', '79000000-0000-0000-0000-000000000046');
    RAISE EXCEPTION 'Workspace A wrote a photo into another workspace';
EXCEPTION WHEN insufficient_privilege OR unique_violation THEN
    NULL;
END
$$;
RESET ROLE;
DO $$
BEGIN
    IF (SELECT media_type FROM dashboard.company_photos WHERE company_id = '81000000-0000-0000-0000-000000000046') <> 'image/png'
        OR NOT EXISTS (SELECT 1 FROM dashboard.person_photos WHERE person_id = '82000000-0000-0000-0000-000000000046') THEN
        RAISE EXCEPTION 'Workspace A changed or deleted another workspace''s photo';
    END IF;
    DELETE FROM dashboard.companies WHERE id = '71000000-0000-0000-0000-000000000046';
    IF EXISTS (SELECT 1 FROM dashboard.company_photos WHERE company_id = '71000000-0000-0000-0000-000000000046') THEN
        RAISE EXCEPTION 'Deleting a company kept its photo';
    END IF;
END
$$;

SET LOCAL ROLE dashboard_control;
DO $$
BEGIN
    PERFORM 1 FROM dashboard.person_photos;
    RAISE EXCEPTION 'The control role can read contact photos';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
DO $$
BEGIN
    PERFORM 1 FROM dashboard.company_photos;
    RAISE EXCEPTION 'The control role can read company photos';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
ROLLBACK;
