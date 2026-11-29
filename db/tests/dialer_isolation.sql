\set ON_ERROR_STOP on
-- Dialer (migration 019): rows are visible only under their workspace, the ledger is append-only, caller IDs
-- must be the same workspace's numbers, and the tenant role has no access.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES
    ('70000000-0000-0000-0000-000000000019', 'dial-a', 'Dialer A'),
    ('80000000-0000-0000-0000-000000000019', 'dial-b', 'Dialer B');
INSERT INTO dashboard.users (id, issuer, subject) VALUES ('c0000000-0000-0000-0000-000000000019', 'iso', 'dial-user');
INSERT INTO dashboard.memberships VALUES
    ('70000000-0000-0000-0000-000000000019', 'c0000000-0000-0000-0000-000000000019', 'agent', true),
    ('80000000-0000-0000-0000-000000000019', 'c0000000-0000-0000-0000-000000000019', 'agent', true);
INSERT INTO dashboard.telephony_connections (tenant_id, provider, webhook_hash, webhook_token, updated_by) VALUES
    ('80000000-0000-0000-0000-000000000019', 'sandbox', sha256('dial-b'), '\x01', 'c0000000-0000-0000-0000-000000000019');
INSERT INTO dashboard.telephony_numbers (tenant_id, id, provider, provider_ref, e164) VALUES
    ('80000000-0000-0000-0000-000000000019', 'b0000000-0000-0000-0000-000000000019', 'sandbox', 'x', '+15550100999');
INSERT INTO dashboard.dialer_accounts (tenant_id, user_id, enabled) VALUES
    ('70000000-0000-0000-0000-000000000019', 'c0000000-0000-0000-0000-000000000019', true),
    ('80000000-0000-0000-0000-000000000019', 'c0000000-0000-0000-0000-000000000019', true);
INSERT INTO dashboard.dialer_ledger (tenant_id, user_id, kind, amount) VALUES
    ('70000000-0000-0000-0000-000000000019', 'c0000000-0000-0000-0000-000000000019', 'top_up', 5),
    ('80000000-0000-0000-0000-000000000019', 'c0000000-0000-0000-0000-000000000019', 'top_up', 7);

DO $$
BEGIN
    INSERT INTO dashboard.dialer_caller_ids (tenant_id, user_id, number_id) VALUES
        ('70000000-0000-0000-0000-000000000019', 'c0000000-0000-0000-0000-000000000019', 'b0000000-0000-0000-0000-000000000019');
    RAISE EXCEPTION 'A caller ID from another workspace was accepted';
EXCEPTION WHEN foreign_key_violation THEN
    NULL;
END
$$;

SET LOCAL ROLE dashboard_control;
SELECT set_config('dashboard.tenant_id', '70000000-0000-0000-0000-000000000019', true);
DO $$
BEGIN
    IF (SELECT sum(amount) FROM dashboard.dialer_ledger) <> 5 THEN
        RAISE EXCEPTION 'Workspace A sees another workspace''s credit';
    END IF;
    IF (SELECT count(*) FROM dashboard.dialer_accounts) <> 1 THEN
        RAISE EXCEPTION 'Workspace A sees another workspace''s dialer accounts';
    END IF;
END
$$;
DO $$
BEGIN
    UPDATE dashboard.dialer_ledger SET amount = 1000;
    RAISE EXCEPTION 'The credit ledger can be rewritten';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.dialer_ledger (tenant_id, user_id, kind, amount) VALUES
        ('80000000-0000-0000-0000-000000000019', 'c0000000-0000-0000-0000-000000000019', 'top_up', 1000);
    RAISE EXCEPTION 'Added credit in another workspace';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
SET LOCAL ROLE dashboard_tenant;
DO $$
BEGIN
    PERFORM 1 FROM dashboard.dialer_ledger;
    RAISE EXCEPTION 'The tenant role can read the credit ledger';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
ROLLBACK;
