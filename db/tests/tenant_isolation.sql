\set ON_ERROR_STOP on
BEGIN;

DO $$
BEGIN
    INSERT INTO dashboard.plans VALUES ('invalid', 1, ARRAY['exports'], 5, 0);
    RAISE EXCEPTION 'Plan with missing dependency was accepted';
EXCEPTION WHEN check_violation THEN
    NULL;
END
$$;

INSERT INTO dashboard.tenants (id, slug, display_name) VALUES
    ('10000000-0000-0000-0000-000000000001', 'atlas', 'Atlas Support'),
    ('20000000-0000-0000-0000-000000000002', 'beacon', 'Beacon CX');
INSERT INTO dashboard.queues (tenant_id, id, name) VALUES
    ('10000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000003', 'Atlas queue'),
    ('20000000-0000-0000-0000-000000000002', '40000000-0000-0000-0000-000000000004', 'Beacon queue');
INSERT INTO dashboard.conversations (tenant_id, queue_id, status) VALUES
    ('10000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000003', 'open'),
    ('20000000-0000-0000-0000-000000000002', '40000000-0000-0000-0000-000000000004', 'open');

DO $$
BEGIN
    INSERT INTO dashboard.conversations (tenant_id, queue_id, status)
    VALUES ('10000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000004', 'open');
    RAISE EXCEPTION 'Cross-tenant queue reference was accepted';
EXCEPTION WHEN foreign_key_violation THEN
    NULL;
END
$$;

SET LOCAL ROLE dashboard_tenant;
DO $$
BEGIN
    IF EXISTS (SELECT FROM dashboard.conversations) THEN
        RAISE EXCEPTION 'Missing tenant context exposed rows';
    END IF;
END
$$;

SELECT set_config('dashboard.tenant_id', '10000000-0000-0000-0000-000000000001', true);
DO $$
DECLARE
    updated integer;
BEGIN
    IF (SELECT array_agg(name) FROM dashboard.queues) IS DISTINCT FROM ARRAY['Atlas queue'] THEN
        RAISE EXCEPTION 'Wrong queues visible under Atlas context';
    END IF;
    IF (SELECT count(*) FROM dashboard.conversations JOIN dashboard.queues
        ON (conversations.tenant_id, conversations.queue_id) = (queues.tenant_id, queues.id)) <> 1 THEN
        RAISE EXCEPTION 'Unexpected conversation count under Atlas context';
    END IF;
    UPDATE dashboard.conversations SET status = 'closed';
    GET DIAGNOSTICS updated = ROW_COUNT;
    IF updated <> 1 THEN
        RAISE EXCEPTION 'Expected to update exactly one visible row';
    END IF;
END
$$;

SELECT set_config('dashboard.tenant_id', '20000000-0000-0000-0000-000000000002', true);
DO $$
BEGIN
    IF (SELECT array_agg(status) FROM dashboard.conversations) IS DISTINCT FROM ARRAY['open'] THEN
        RAISE EXCEPTION 'Beacon conversation was hidden or changed by Atlas';
    END IF;
END
$$;
COMMIT;

BEGIN;
SET LOCAL ROLE dashboard_tenant;
DO $$
BEGIN
    IF nullif(current_setting('dashboard.tenant_id', true), '') IS NOT NULL THEN
        RAISE EXCEPTION 'Tenant context persisted on the reused connection';
    END IF;
    IF EXISTS (SELECT FROM dashboard.conversations) THEN
        RAISE EXCEPTION 'Missing context exposed committed rows on the reused connection';
    END IF;
END
$$;
ROLLBACK;

BEGIN;
DELETE FROM dashboard.conversations WHERE tenant_id IN
    ('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000002');
DELETE FROM dashboard.queues WHERE tenant_id IN
    ('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000002');
DELETE FROM dashboard.tenants WHERE id IN
    ('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000002');
COMMIT;
