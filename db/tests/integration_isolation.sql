\set ON_ERROR_STOP on
-- Tenant integrations (migration 011): the control role sees only the workspace a transaction names,
-- cannot write a row for another workspace, and the tenant role cannot read the table at all.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES
    ('70000000-0000-0000-0000-000000000007', 'int-a', 'Integrations A'),
    ('80000000-0000-0000-0000-000000000008', 'int-b', 'Integrations B');
INSERT INTO dashboard.users (id, issuer, subject) VALUES ('c0000000-0000-0000-0000-00000000000c', 'iso', 'int-admin');
INSERT INTO dashboard.memberships VALUES
    ('70000000-0000-0000-0000-000000000007', 'c0000000-0000-0000-0000-00000000000c', 'admin', true),
    ('80000000-0000-0000-0000-000000000008', 'c0000000-0000-0000-0000-00000000000c', 'admin', true);
INSERT INTO dashboard.tenant_integrations (tenant_id, provider, model, secret, key_hint, active, updated_by) VALUES
    ('70000000-0000-0000-0000-000000000007', 'openai', 'model-a', '\x01'::bytea, 'aaaa', true, 'c0000000-0000-0000-0000-00000000000c'),
    ('80000000-0000-0000-0000-000000000008', 'openai', 'model-b', '\x01'::bytea, 'bbbb', true, 'c0000000-0000-0000-0000-00000000000c');

DO $$
BEGIN
    INSERT INTO dashboard.tenant_integrations (tenant_id, provider, model, secret, key_hint, active, updated_by) VALUES
        ('70000000-0000-0000-0000-000000000007', 'google', 'second', '\x01'::bytea, 'cccc', true, 'c0000000-0000-0000-0000-00000000000c');
    RAISE EXCEPTION 'Two active providers were accepted for one workspace';
EXCEPTION WHEN unique_violation THEN
    NULL;
END
$$;

SET LOCAL ROLE dashboard_control;
DO $$
BEGIN
    IF EXISTS (SELECT FROM dashboard.tenant_integrations) THEN
        RAISE EXCEPTION 'Missing tenant context exposed integrations';
    END IF;
END
$$;
SELECT set_config('dashboard.tenant_id', '70000000-0000-0000-0000-000000000007', true);
DO $$
DECLARE
    changed integer;
BEGIN
    IF (SELECT array_agg(model) FROM dashboard.tenant_integrations) IS DISTINCT FROM ARRAY['model-a'] THEN
        RAISE EXCEPTION 'Wrong integrations visible under workspace A';
    END IF;
    UPDATE dashboard.tenant_integrations SET model = 'changed';
    GET DIAGNOSTICS changed = ROW_COUNT;
    IF changed <> 1 THEN
        RAISE EXCEPTION 'Expected to update exactly one visible integration';
    END IF;
    DELETE FROM dashboard.tenant_integrations WHERE tenant_id = '80000000-0000-0000-0000-000000000008';
    GET DIAGNOSTICS changed = ROW_COUNT;
    IF changed <> 0 THEN
        RAISE EXCEPTION 'Deleted another workspace''s integration';
    END IF;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.tenant_integrations (tenant_id, provider, model, secret, key_hint, updated_by) VALUES
        ('80000000-0000-0000-0000-000000000008', 'anthropic', 'x', '\x01'::bytea, 'dddd', 'c0000000-0000-0000-0000-00000000000c');
    RAISE EXCEPTION 'Wrote an integration for another workspace';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
SET LOCAL ROLE dashboard_tenant;
DO $$
BEGIN
    PERFORM 1 FROM dashboard.tenant_integrations;
    RAISE EXCEPTION 'The tenant role can read integrations';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
ROLLBACK;
