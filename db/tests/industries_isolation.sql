\set ON_ERROR_STOP on
-- Industries (migration 042): a new workspace starts with the standard list; each workspace sees and adds only its
-- own industries; one spelling per industry; the control role has no access.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES
    ('70000000-0000-0000-0000-000000000042', 'industries-a', 'Industries A'),
    ('80000000-0000-0000-0000-000000000042', 'industries-b', 'Industries B');

DO $$
BEGIN
    IF (SELECT count(*) FROM dashboard.industries WHERE tenant_id = '70000000-0000-0000-0000-000000000042')
        <> cardinality(dashboard.standard_industries()) THEN
        RAISE EXCEPTION 'A new workspace did not get the standard industries';
    END IF;
END
$$;
INSERT INTO dashboard.industries (tenant_id, name) VALUES ('80000000-0000-0000-0000-000000000042', 'Kite surfing schools');
DO $$
BEGIN
    INSERT INTO dashboard.industries (tenant_id, name) VALUES ('80000000-0000-0000-0000-000000000042', 'KITE SURFING SCHOOLS');
    RAISE EXCEPTION 'The same industry was added twice in another case';
EXCEPTION WHEN unique_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.industries (tenant_id, name) VALUES ('80000000-0000-0000-0000-000000000042', ' Padded ');
    RAISE EXCEPTION 'An industry with surrounding spaces was accepted';
EXCEPTION WHEN check_violation THEN
    NULL;
END
$$;

SET LOCAL ROLE dashboard_tenant;
SELECT set_config('dashboard.tenant_id', '70000000-0000-0000-0000-000000000042', true);
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM dashboard.industries WHERE tenant_id <> '70000000-0000-0000-0000-000000000042') THEN
        RAISE EXCEPTION 'Workspace A sees another workspace''s industries';
    END IF;
    IF EXISTS (SELECT 1 FROM dashboard.industries WHERE name = 'Kite surfing schools') THEN
        RAISE EXCEPTION 'Workspace A sees an industry only workspace B added';
    END IF;
    -- Workspace A can add the same name to its own list.
    INSERT INTO dashboard.industries (tenant_id, name) VALUES ('70000000-0000-0000-0000-000000000042', 'Kite surfing schools');
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.industries (tenant_id, name) VALUES ('80000000-0000-0000-0000-000000000042', 'Planted by A');
    RAISE EXCEPTION 'Workspace A wrote an industry into another workspace';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
DO $$
BEGIN
    UPDATE dashboard.industries SET name = 'Renamed' WHERE tenant_id = '70000000-0000-0000-0000-000000000042';
    RAISE EXCEPTION 'The tenant role can rename industries';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
RESET ROLE;

SET LOCAL ROLE dashboard_control;
DO $$
BEGIN
    PERFORM 1 FROM dashboard.industries;
    RAISE EXCEPTION 'The control role can read industries';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
ROLLBACK;
