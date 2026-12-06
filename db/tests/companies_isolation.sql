\set ON_ERROR_STOP on
-- Companies (migration 043): free-text company names become companies linked as primary; one company per name in a
-- workspace whatever the case; at most one primary company per contact; each workspace sees and writes only its own
-- companies, links and field history; the control role has no access.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES
    ('70000000-0000-0000-0000-000000000043', 'companies-a', 'Companies A'),
    ('80000000-0000-0000-0000-000000000043', 'companies-b', 'Companies B');
INSERT INTO dashboard.people (tenant_id, id, full_name, phone, company, industry) VALUES
    ('70000000-0000-0000-0000-000000000043', '71000000-0000-0000-0000-000000000043', 'Ana A', '+1 555 010 4301', 'Acme  Inc', 'Retail'),
    ('70000000-0000-0000-0000-000000000043', '72000000-0000-0000-0000-000000000043', 'Ben A', '+1 555 010 4302', 'ACME Inc', 'Retail'),
    ('80000000-0000-0000-0000-000000000043', '81000000-0000-0000-0000-000000000043', 'Cy B', '+1 555 010 4303', 'Acme Inc', NULL);

DO $$
DECLARE
  linked integer;
BEGIN
    linked := dashboard.companies_from_contacts();
    IF (SELECT count(*) FROM dashboard.companies WHERE tenant_id = '70000000-0000-0000-0000-000000000043') <> 1 THEN
        RAISE EXCEPTION 'Two spellings of one company name became two companies';
    END IF;
    IF (SELECT industry FROM dashboard.companies WHERE tenant_id = '70000000-0000-0000-0000-000000000043') IS DISTINCT FROM 'Retail' THEN
        RAISE EXCEPTION 'The company did not take its contacts'' industry';
    END IF;
    IF (SELECT count(*) FROM dashboard.company_contacts WHERE tenant_id = '70000000-0000-0000-0000-000000000043' AND is_primary) <> 2 THEN
        RAISE EXCEPTION 'The contacts were not linked to their company as primary';
    END IF;
    IF (SELECT count(*) FROM dashboard.companies WHERE tenant_id = '80000000-0000-0000-0000-000000000043') <> 1 THEN
        RAISE EXCEPTION 'Workspace B did not get its own company of the same name';
    END IF;
    IF dashboard.companies_from_contacts() <> 0 THEN
        RAISE EXCEPTION 'Running the conversion again linked contacts again';
    END IF;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.companies (tenant_id, name) VALUES ('70000000-0000-0000-0000-000000000043', 'acme inc');
    RAISE EXCEPTION 'The same company was added twice in another case';
EXCEPTION WHEN unique_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.companies (tenant_id, name) VALUES ('70000000-0000-0000-0000-000000000043', ' Padded ');
    RAISE EXCEPTION 'A company name with surrounding spaces was accepted';
EXCEPTION WHEN check_violation THEN
    NULL;
END
$$;
INSERT INTO dashboard.companies (tenant_id, id, name) VALUES ('70000000-0000-0000-0000-000000000043', '73000000-0000-0000-0000-000000000043', 'Second Co');
DO $$
BEGIN
    INSERT INTO dashboard.company_contacts (tenant_id, company_id, person_id, is_primary) VALUES
        ('70000000-0000-0000-0000-000000000043', '73000000-0000-0000-0000-000000000043', '71000000-0000-0000-0000-000000000043', true);
    RAISE EXCEPTION 'A contact got two primary companies';
EXCEPTION WHEN unique_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.company_contacts (tenant_id, company_id, person_id) VALUES
        ('80000000-0000-0000-0000-000000000043', '73000000-0000-0000-0000-000000000043', '81000000-0000-0000-0000-000000000043');
    RAISE EXCEPTION 'A contact was linked to another workspace''s company';
EXCEPTION WHEN foreign_key_violation THEN
    NULL;
END
$$;

SET LOCAL ROLE dashboard_tenant;
SELECT set_config('dashboard.tenant_id', '70000000-0000-0000-0000-000000000043', true);
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM dashboard.companies WHERE tenant_id <> '70000000-0000-0000-0000-000000000043')
        OR EXISTS (SELECT 1 FROM dashboard.company_contacts WHERE tenant_id <> '70000000-0000-0000-0000-000000000043') THEN
        RAISE EXCEPTION 'Workspace A sees another workspace''s companies';
    END IF;
    -- Workspace A links, unlinks and edits its own.
    INSERT INTO dashboard.company_contacts (tenant_id, company_id, person_id) VALUES
        ('70000000-0000-0000-0000-000000000043', '73000000-0000-0000-0000-000000000043', '71000000-0000-0000-0000-000000000043');
    DELETE FROM dashboard.company_contacts WHERE company_id = '73000000-0000-0000-0000-000000000043';
    UPDATE dashboard.companies SET location = 'Denver' WHERE id = '73000000-0000-0000-0000-000000000043';
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.companies (tenant_id, name) VALUES ('80000000-0000-0000-0000-000000000043', 'Planted by A');
    RAISE EXCEPTION 'Workspace A wrote a company into another workspace';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
DO $$
BEGIN
    UPDATE dashboard.companies SET name = 'Renamed by A' WHERE tenant_id = '80000000-0000-0000-0000-000000000043';
    IF EXISTS (SELECT 1 FROM dashboard.companies WHERE name = 'Renamed by A') THEN
        RAISE EXCEPTION 'Workspace A renamed another workspace''s company';
    END IF;
END
$$;
DO $$
BEGIN
    DELETE FROM dashboard.companies WHERE id = '73000000-0000-0000-0000-000000000043';
    RAISE EXCEPTION 'The tenant role can delete companies';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
DO $$
BEGIN
    UPDATE dashboard.company_field_changes SET new_value = 'x';
    RAISE EXCEPTION 'The tenant role can rewrite company history';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
RESET ROLE;

SET LOCAL ROLE dashboard_control;
DO $$
BEGIN
    PERFORM 1 FROM dashboard.companies;
    RAISE EXCEPTION 'The control role can read companies';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
DO $$
BEGIN
    PERFORM 1 FROM dashboard.company_contacts;
    RAISE EXCEPTION 'The control role can read company links';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
ROLLBACK;
