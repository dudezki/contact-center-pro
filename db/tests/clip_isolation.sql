\set ON_ERROR_STOP on
-- Scorecard audio clips (migration 024): the tenant role sees only the workspace a transaction names, cannot attach
-- a clip in another workspace or to another workspace's scorecard, and cannot change or delete a clip.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES
    ('b2000000-0000-0000-0000-00000000000b', 'clip-a', 'Clips A'),
    ('c3000000-0000-0000-0000-00000000000c', 'clip-b', 'Clips B');
INSERT INTO dashboard.users (id, issuer, subject) VALUES
    ('e4000000-0000-0000-0000-00000000000e', 'iso', 'clip-agent'),
    ('f5000000-0000-0000-0000-00000000000f', 'iso', 'clip-reviewer');
INSERT INTO dashboard.memberships VALUES
    ('b2000000-0000-0000-0000-00000000000b', 'e4000000-0000-0000-0000-00000000000e', 'agent', true),
    ('b2000000-0000-0000-0000-00000000000b', 'f5000000-0000-0000-0000-00000000000f', 'quality', true),
    ('c3000000-0000-0000-0000-00000000000c', 'e4000000-0000-0000-0000-00000000000e', 'agent', true),
    ('c3000000-0000-0000-0000-00000000000c', 'f5000000-0000-0000-0000-00000000000f', 'quality', true);
INSERT INTO dashboard.queues (tenant_id, id, name) VALUES
    ('b2000000-0000-0000-0000-00000000000b', 'b2000000-0000-0000-0000-0000000000a1', 'Queue A'),
    ('c3000000-0000-0000-0000-00000000000c', 'c3000000-0000-0000-0000-0000000000b1', 'Queue B');
INSERT INTO dashboard.conversations (tenant_id, id, queue_id, assigned_user_id, status) VALUES
    ('b2000000-0000-0000-0000-00000000000b', 'b2000000-0000-0000-0000-0000000000a2', 'b2000000-0000-0000-0000-0000000000a1', 'e4000000-0000-0000-0000-00000000000e', 'closed'),
    ('c3000000-0000-0000-0000-00000000000c', 'c3000000-0000-0000-0000-0000000000b2', 'c3000000-0000-0000-0000-0000000000b1', 'e4000000-0000-0000-0000-00000000000e', 'closed');
INSERT INTO dashboard.evaluations (tenant_id, id, conversation_id, agent_id, reviewer_id, greeting, accuracy, compliance, empathy, resolution) VALUES
    ('b2000000-0000-0000-0000-00000000000b', 'b2000000-0000-0000-0000-0000000000a3', 'b2000000-0000-0000-0000-0000000000a2', 'e4000000-0000-0000-0000-00000000000e', 'f5000000-0000-0000-0000-00000000000f', 4, 4, 4, 4, 4),
    ('c3000000-0000-0000-0000-00000000000c', 'c3000000-0000-0000-0000-0000000000b3', 'c3000000-0000-0000-0000-0000000000b2', 'e4000000-0000-0000-0000-00000000000e', 'f5000000-0000-0000-0000-00000000000f', 3, 3, 3, 3, 3);
INSERT INTO dashboard.evaluation_clips (tenant_id, evaluation_id, position, label, start_ms, end_ms, media_type, byte_size, data) VALUES
    ('b2000000-0000-0000-0000-00000000000b', 'b2000000-0000-0000-0000-0000000000a3', 1, 'A', 0, 1000, 'audio/wav', 45, decode(repeat('00', 45), 'hex')),
    ('c3000000-0000-0000-0000-00000000000c', 'c3000000-0000-0000-0000-0000000000b3', 1, 'B', 0, 1000, 'audio/wav', 45, decode(repeat('00', 45), 'hex'));

DO $$
BEGIN
    INSERT INTO dashboard.evaluation_clips (tenant_id, evaluation_id, position, start_ms, end_ms, media_type, byte_size, data) VALUES
        ('b2000000-0000-0000-0000-00000000000b', 'b2000000-0000-0000-0000-0000000000a3', 2, 0, 61000, 'audio/wav', 45, decode(repeat('00', 45), 'hex'));
    RAISE EXCEPTION 'A clip longer than a minute was accepted';
EXCEPTION WHEN check_violation THEN
    NULL;
END
$$;

SET LOCAL ROLE dashboard_tenant;
DO $$
BEGIN
    IF EXISTS (SELECT FROM dashboard.evaluation_clips) THEN
        RAISE EXCEPTION 'Missing tenant context exposed clips';
    END IF;
    PERFORM set_config('dashboard.tenant_id', 'b2000000-0000-0000-0000-00000000000b', true);
    IF (SELECT array_agg(label) FROM dashboard.evaluation_clips) IS DISTINCT FROM ARRAY['A'] THEN
        RAISE EXCEPTION 'Tenant context did not isolate clips';
    END IF;
    BEGIN
        INSERT INTO dashboard.evaluation_clips (tenant_id, evaluation_id, position, start_ms, end_ms, media_type, byte_size, data) VALUES
            ('c3000000-0000-0000-0000-00000000000c', 'c3000000-0000-0000-0000-0000000000b3', 2, 0, 1000, 'audio/wav', 45, decode(repeat('00', 45), 'hex'));
        RAISE EXCEPTION 'A clip was written for another workspace';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
    BEGIN
        INSERT INTO dashboard.evaluation_clips (tenant_id, evaluation_id, position, start_ms, end_ms, media_type, byte_size, data) VALUES
            ('b2000000-0000-0000-0000-00000000000b', 'c3000000-0000-0000-0000-0000000000b3', 2, 0, 1000, 'audio/wav', 45, decode(repeat('00', 45), 'hex'));
        RAISE EXCEPTION 'A clip was attached to another workspace''s scorecard';
    EXCEPTION WHEN foreign_key_violation THEN
        NULL;
    END;
    BEGIN
        UPDATE dashboard.evaluation_clips SET label = 'Changed';
        RAISE EXCEPTION 'A clip was changed';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
    BEGIN
        DELETE FROM dashboard.evaluation_clips;
        RAISE EXCEPTION 'A clip was deleted';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
END
$$;
ROLLBACK;
