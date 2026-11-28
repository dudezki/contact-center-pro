\set ON_ERROR_STOP on
-- Notifications (migration 012): the tenant role sees only the workspace a transaction names, cannot write a row
-- for another workspace, and can change only read_at.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES
    ('90000000-0000-0000-0000-000000000009', 'note-a', 'Notes A'),
    ('a1000000-0000-0000-0000-00000000000a', 'note-b', 'Notes B');
INSERT INTO dashboard.users (id, issuer, subject) VALUES ('d0000000-0000-0000-0000-00000000000d', 'iso', 'note-member');
INSERT INTO dashboard.memberships VALUES
    ('90000000-0000-0000-0000-000000000009', 'd0000000-0000-0000-0000-00000000000d', 'agent', true),
    ('a1000000-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-00000000000d', 'agent', true);
INSERT INTO dashboard.notifications (tenant_id, user_id, kind, title) VALUES
    ('90000000-0000-0000-0000-000000000009', 'd0000000-0000-0000-0000-00000000000d', 'scorecard', 'A'),
    ('a1000000-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-00000000000d', 'scorecard', 'B');

DO $$
BEGIN
    INSERT INTO dashboard.notifications (tenant_id, user_id, kind, title, link) VALUES
        ('90000000-0000-0000-0000-000000000009', 'd0000000-0000-0000-0000-00000000000d', 'scorecard', 'Bad link', 'https://example.com/');
    RAISE EXCEPTION 'An external link was accepted';
EXCEPTION WHEN check_violation THEN
    NULL;
END
$$;

SET LOCAL ROLE dashboard_tenant;
DO $$
BEGIN
    IF EXISTS (SELECT FROM dashboard.notifications) THEN
        RAISE EXCEPTION 'Missing tenant context exposed notifications';
    END IF;
    PERFORM set_config('dashboard.tenant_id', '90000000-0000-0000-0000-000000000009', true);
    IF (SELECT array_agg(title) FROM dashboard.notifications) IS DISTINCT FROM ARRAY['A'] THEN
        RAISE EXCEPTION 'Tenant context did not isolate notifications';
    END IF;
    BEGIN
        INSERT INTO dashboard.notifications (tenant_id, user_id, kind, title) VALUES
            ('a1000000-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-00000000000d', 'scorecard', 'Cross');
        RAISE EXCEPTION 'A notification was written for another workspace';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
    BEGIN
        UPDATE dashboard.notifications SET title = 'Changed';
        RAISE EXCEPTION 'A notification title was changed';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
END
$$;
ROLLBACK;
