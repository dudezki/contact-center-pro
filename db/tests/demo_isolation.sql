\set ON_ERROR_STOP on
-- Requested demos (migration 047): requests (names, emails, reasons) and demo accounts are platform-plane, and only
-- the control role may run the copy and clean-up functions. The tenant role must not read or call any of them.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES ('70000000-0000-0000-0000-000000000046', 'demo-iso46', 'Demo Iso');
INSERT INTO dashboard.demo_requests (id, full_name, email, reason, suffix, expires_at, status, tenant_id)
    VALUES ('d0000000-0000-0000-0000-000000000046', 'Visitor', 'visitor@example.test', 'Looking around', 'iso46', now() + interval '2 hours',
            'active', '70000000-0000-0000-0000-000000000046');
-- A request that names a workspace its copy did not create (address not demo-<suffix>).
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES ('70000000-0000-0000-0000-000000000047', 'someone-else', 'Someone Else');
INSERT INTO dashboard.demo_requests (id, full_name, email, reason, suffix, expires_at, status, tenant_id)
    VALUES ('d0000000-0000-0000-0000-000000000047', 'Visitor', 'visitor@example.test', 'Looking around', 'iso47', now() + interval '2 hours',
            'active', '70000000-0000-0000-0000-000000000047');

SELECT set_config('dashboard.tenant_id', '70000000-0000-0000-0000-000000000046', true);
SET LOCAL ROLE dashboard_tenant;
DO $$
DECLARE target text;
BEGIN
    FOREACH target IN ARRAY ARRAY['demo_requests', 'demo_accounts'] LOOP
        BEGIN
            EXECUTE format('SELECT 1 FROM dashboard.%I LIMIT 1', target);
            RAISE EXCEPTION 'The tenant role can read dashboard.%', target;
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;
    END LOOP;
    BEGIN
        PERFORM dashboard.create_demo_tenant('d0000000-0000-0000-0000-000000000046', 'salt', 'hash');
        RAISE EXCEPTION 'The tenant role can copy a workspace';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
        PERFORM dashboard.end_demo('d0000000-0000-0000-0000-000000000046');
        RAISE EXCEPTION 'The tenant role can remove a workspace';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END
$$;
RESET ROLE;

-- The control role keeps the record of each request: it cannot change or delete requests or demo accounts. The
-- clean-up function removes only the workspace a request's copy created: never Northstar, never any other tenant.
SET LOCAL ROLE dashboard_control;
DO $$
BEGIN
    BEGIN
        DELETE FROM dashboard.demo_requests;
        RAISE EXCEPTION 'The control role can delete demo requests';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
        UPDATE dashboard.demo_requests SET tenant_id = NULL;
        RAISE EXCEPTION 'The control role can change demo requests';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
        DELETE FROM dashboard.demo_accounts;
        RAISE EXCEPTION 'The control role can delete demo accounts';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END
$$;
SELECT dashboard.end_demo('d0000000-0000-0000-0000-000000000046');
SELECT dashboard.end_demo('d0000000-0000-0000-0000-000000000047');
RESET ROLE;
DO $$
BEGIN
    IF EXISTS (SELECT FROM dashboard.tenants WHERE slug = 'demo-iso46') THEN RAISE EXCEPTION 'end_demo kept the demo workspace'; END IF;
    IF NOT EXISTS (SELECT FROM dashboard.tenants WHERE slug = 'someone-else') THEN RAISE EXCEPTION 'end_demo removed a workspace it did not create'; END IF;
END
$$;
ROLLBACK;
