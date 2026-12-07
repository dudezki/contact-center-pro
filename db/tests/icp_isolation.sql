\set ON_ERROR_STOP on
-- Ideal customer profiles (migration 045): one profile per name in a workspace whatever the case; sizes only from the
-- company size bands; each workspace sees and changes only its own profiles; the control role has no access. The new
-- company page columns are recorded in field history.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES
    ('70000000-0000-0000-0000-000000000045', 'icp-a', 'ICP A'),
    ('80000000-0000-0000-0000-000000000045', 'icp-b', 'ICP B');
INSERT INTO dashboard.icp_profiles (tenant_id, id, name, industries, company_sizes) VALUES
    ('70000000-0000-0000-0000-000000000045', '71000000-0000-0000-0000-000000000045', 'Clinics', '{Healthcare}', '{51-200}'),
    ('80000000-0000-0000-0000-000000000045', '81000000-0000-0000-0000-000000000045', 'Clinics', '{Retail}', '{}');

DO $$
BEGIN
    INSERT INTO dashboard.icp_profiles (tenant_id, name) VALUES ('70000000-0000-0000-0000-000000000045', 'CLINICS');
    RAISE EXCEPTION 'The same profile was added twice in another case';
EXCEPTION WHEN unique_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.icp_profiles (tenant_id, name, company_sizes) VALUES ('70000000-0000-0000-0000-000000000045', 'Odd size', '{huge}');
    RAISE EXCEPTION 'A profile took a size outside the company size bands';
EXCEPTION WHEN check_violation THEN
    NULL;
END
$$;
INSERT INTO dashboard.companies (tenant_id, id, name, facebook_url) VALUES
    ('70000000-0000-0000-0000-000000000045', '72000000-0000-0000-0000-000000000045', 'Web Co', 'https://www.facebook.com/webco');

SET LOCAL ROLE dashboard_tenant;
SELECT set_config('dashboard.tenant_id', '70000000-0000-0000-0000-000000000045', true);
DO $$
BEGIN
    IF (SELECT count(*) FROM dashboard.icp_profiles) <> 1 THEN
        RAISE EXCEPTION 'Workspace A sees another workspace''s profiles';
    END IF;
    UPDATE dashboard.icp_profiles SET description = 'changed' WHERE id = '81000000-0000-0000-0000-000000000045';
    DELETE FROM dashboard.icp_profiles WHERE id = '81000000-0000-0000-0000-000000000045';
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.icp_profiles (tenant_id, name) VALUES ('80000000-0000-0000-0000-000000000045', 'Planted');
    RAISE EXCEPTION 'Workspace A wrote a profile into another workspace';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
RESET ROLE;
DO $$
BEGIN
    IF (SELECT description FROM dashboard.icp_profiles WHERE id = '81000000-0000-0000-0000-000000000045') IS DISTINCT FROM '' THEN
        RAISE EXCEPTION 'Workspace A changed or deleted another workspace''s profile';
    END IF;
END
$$;
DO $$
BEGIN
    IF pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'company_field_changes_field_check')) NOT LIKE '%youtube_url%' THEN
        RAISE EXCEPTION 'Field history does not accept the company''s social pages';
    END IF;
END
$$;

SET LOCAL ROLE dashboard_control;
DO $$
BEGIN
    PERFORM 1 FROM dashboard.icp_profiles;
    RAISE EXCEPTION 'The control role can read profiles';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
ROLLBACK;
