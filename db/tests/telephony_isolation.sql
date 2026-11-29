\set ON_ERROR_STOP on
-- Telephony (migration 017): the control role sees only the workspace a transaction names, cannot write rows for
-- another workspace or assign a number to another workspace's queue, the tenant role cannot read the tables, and
-- the webhook lookup returns only the workspace a token hash belongs to.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES
    ('70000000-0000-0000-0000-000000000017', 'tel-a', 'Telephony A'),
    ('80000000-0000-0000-0000-000000000018', 'tel-b', 'Telephony B');
INSERT INTO dashboard.users (id, issuer, subject) VALUES ('c0000000-0000-0000-0000-000000000017', 'iso', 'tel-admin');
INSERT INTO dashboard.memberships VALUES
    ('70000000-0000-0000-0000-000000000017', 'c0000000-0000-0000-0000-000000000017', 'admin', true),
    ('80000000-0000-0000-0000-000000000018', 'c0000000-0000-0000-0000-000000000017', 'admin', true);
INSERT INTO dashboard.queues (tenant_id, id, name) VALUES
    ('80000000-0000-0000-0000-000000000018', 'b0000000-0000-0000-0000-000000000018', 'B queue');
INSERT INTO dashboard.telephony_connections (tenant_id, provider, webhook_hash, webhook_token, updated_by) VALUES
    ('70000000-0000-0000-0000-000000000017', 'twilio', sha256('token-a'), '\x01', 'c0000000-0000-0000-0000-000000000017'),
    ('80000000-0000-0000-0000-000000000018', 'twilio', sha256('token-b'), '\x01', 'c0000000-0000-0000-0000-000000000017');
INSERT INTO dashboard.telephony_numbers (tenant_id, provider, provider_ref, e164) VALUES
    ('70000000-0000-0000-0000-000000000017', 'twilio', 'PNA', '+15550100701'),
    ('80000000-0000-0000-0000-000000000018', 'twilio', 'PNB', '+15550100801');
INSERT INTO dashboard.telephony_events (tenant_id, provider, outcome, event_type) VALUES
    ('80000000-0000-0000-0000-000000000018', 'twilio', 'accepted', 'call.ringing');

-- A number cannot point at another workspace's queue, even written by the owner.
DO $$
BEGIN
    UPDATE dashboard.telephony_numbers SET queue_id = 'b0000000-0000-0000-0000-000000000018' WHERE provider_ref = 'PNA';
    RAISE EXCEPTION 'A number was assigned to another workspace''s queue';
EXCEPTION WHEN foreign_key_violation THEN
    NULL;
END
$$;

SET LOCAL ROLE dashboard_control;
DO $$
BEGIN
    IF EXISTS (SELECT FROM dashboard.telephony_connections) OR EXISTS (SELECT FROM dashboard.telephony_numbers) OR EXISTS (SELECT FROM dashboard.telephony_events) THEN
        RAISE EXCEPTION 'Missing tenant context exposed telephony rows';
    END IF;
    IF (SELECT tenant_id FROM dashboard.telephony_webhook_target(sha256('token-b'))) <> '80000000-0000-0000-0000-000000000018' THEN
        RAISE EXCEPTION 'Webhook lookup returned the wrong workspace';
    END IF;
    IF EXISTS (SELECT FROM dashboard.telephony_webhook_target(sha256('token-c'))) THEN
        RAISE EXCEPTION 'Webhook lookup matched an unknown token';
    END IF;
END
$$;
SELECT set_config('dashboard.tenant_id', '70000000-0000-0000-0000-000000000017', true);
DO $$
DECLARE
    changed integer;
BEGIN
    IF (SELECT array_agg(e164) FROM dashboard.telephony_numbers) IS DISTINCT FROM ARRAY['+15550100701'] THEN
        RAISE EXCEPTION 'Wrong numbers visible under workspace A';
    END IF;
    IF EXISTS (SELECT FROM dashboard.telephony_events) THEN
        RAISE EXCEPTION 'Workspace A sees workspace B''s webhook events';
    END IF;
    DELETE FROM dashboard.telephony_connections WHERE tenant_id = '80000000-0000-0000-0000-000000000018';
    GET DIAGNOSTICS changed = ROW_COUNT;
    IF changed <> 0 THEN
        RAISE EXCEPTION 'Deleted another workspace''s telephony connection';
    END IF;
    UPDATE dashboard.telephony_numbers SET label = 'x' WHERE tenant_id = '80000000-0000-0000-0000-000000000018';
    GET DIAGNOSTICS changed = ROW_COUNT;
    IF changed <> 0 THEN
        RAISE EXCEPTION 'Changed another workspace''s number';
    END IF;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.telephony_events (tenant_id, provider, outcome) VALUES ('80000000-0000-0000-0000-000000000018', 'twilio', 'rejected');
    RAISE EXCEPTION 'Wrote a webhook event into another workspace';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
SET LOCAL ROLE dashboard_tenant;
DO $$
BEGIN
    PERFORM 1 FROM dashboard.telephony_connections;
    RAISE EXCEPTION 'The tenant role can read telephony credentials';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
ROLLBACK;
