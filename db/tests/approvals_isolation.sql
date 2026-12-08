\set ON_ERROR_STOP on
-- Approvals (migration 048): each workspace sees and changes only its own groups, flows, rules and requests; one
-- pending request per record (the record lock); a step names exactly one approver; a rejection carries a reason;
-- requests and decisions cannot be deleted by the tenant role; the control role has no access.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES
    ('70000000-0000-0000-0000-000000000048', 'approvals-a', 'Approvals A'),
    ('80000000-0000-0000-0000-000000000048', 'approvals-b', 'Approvals B');
INSERT INTO dashboard.users (id, issuer, subject) VALUES
    ('d1000000-0000-0000-0000-000000000048', 'iso', 'approvals-requester'),
    ('d2000000-0000-0000-0000-000000000048', 'iso', 'approvals-approver');
INSERT INTO dashboard.memberships VALUES
    ('70000000-0000-0000-0000-000000000048', 'd1000000-0000-0000-0000-000000000048', 'manager', true),
    ('70000000-0000-0000-0000-000000000048', 'd2000000-0000-0000-0000-000000000048', 'admin', true),
    ('80000000-0000-0000-0000-000000000048', 'd1000000-0000-0000-0000-000000000048', 'manager', true),
    ('80000000-0000-0000-0000-000000000048', 'd2000000-0000-0000-0000-000000000048', 'admin', true);
INSERT INTO dashboard.approval_groups (tenant_id, id, name) VALUES
    ('70000000-0000-0000-0000-000000000048', '71000000-0000-0000-0000-000000000048', 'Approvers'),
    ('80000000-0000-0000-0000-000000000048', '81000000-0000-0000-0000-000000000048', 'Approvers');
INSERT INTO dashboard.approval_group_members VALUES
    ('70000000-0000-0000-0000-000000000048', '71000000-0000-0000-0000-000000000048', 'd2000000-0000-0000-0000-000000000048'),
    ('80000000-0000-0000-0000-000000000048', '81000000-0000-0000-0000-000000000048', 'd2000000-0000-0000-0000-000000000048');
INSERT INTO dashboard.approval_flows (tenant_id, id, name, is_default) VALUES
    ('70000000-0000-0000-0000-000000000048', '72000000-0000-0000-0000-000000000048', 'Default', true),
    ('80000000-0000-0000-0000-000000000048', '82000000-0000-0000-0000-000000000048', 'Default', true);
INSERT INTO dashboard.approval_flow_steps (tenant_id, flow_id, position, name, approver_group_id) VALUES
    ('70000000-0000-0000-0000-000000000048', '72000000-0000-0000-0000-000000000048', 1, 'Final approval', '71000000-0000-0000-0000-000000000048'),
    ('80000000-0000-0000-0000-000000000048', '82000000-0000-0000-0000-000000000048', 1, 'Final approval', '81000000-0000-0000-0000-000000000048');
INSERT INTO dashboard.approval_flow_events (tenant_id, flow_id, actor_id, summary) VALUES
    ('70000000-0000-0000-0000-000000000048', '72000000-0000-0000-0000-000000000048', 'd2000000-0000-0000-0000-000000000048', 'Created'),
    ('80000000-0000-0000-0000-000000000048', '82000000-0000-0000-0000-000000000048', 'd2000000-0000-0000-0000-000000000048', 'Created');
INSERT INTO dashboard.approval_rules (tenant_id, id, entity, action, field) VALUES
    ('70000000-0000-0000-0000-000000000048', '73000000-0000-0000-0000-000000000048', 'crm.contact', 'update', 'phone'),
    ('80000000-0000-0000-0000-000000000048', '83000000-0000-0000-0000-000000000048', 'crm.contact', 'update', 'phone');
INSERT INTO dashboard.approval_requests (tenant_id, id, entity, action, record_kind, record_id, payload, step_count, requested_by) VALUES
    ('70000000-0000-0000-0000-000000000048', '74000000-0000-0000-0000-000000000048', 'crm.contact', 'update', 'contact',
     '75000000-0000-0000-0000-000000000048', '{}', 1, 'd1000000-0000-0000-0000-000000000048'),
    ('80000000-0000-0000-0000-000000000048', '84000000-0000-0000-0000-000000000048', 'crm.contact', 'update', 'contact',
     '85000000-0000-0000-0000-000000000048', '{}', 1, 'd1000000-0000-0000-0000-000000000048');
INSERT INTO dashboard.approval_request_steps (tenant_id, request_id, position, name, mode, status, flow_id) VALUES
    ('70000000-0000-0000-0000-000000000048', '74000000-0000-0000-0000-000000000048', 1, 'Final approval', 'any', 'active', '72000000-0000-0000-0000-000000000048'),
    ('80000000-0000-0000-0000-000000000048', '84000000-0000-0000-0000-000000000048', 1, 'Final approval', 'any', 'active', '82000000-0000-0000-0000-000000000048');
INSERT INTO dashboard.approval_request_approvers VALUES
    ('70000000-0000-0000-0000-000000000048', '74000000-0000-0000-0000-000000000048', 1, 'd2000000-0000-0000-0000-000000000048'),
    ('80000000-0000-0000-0000-000000000048', '84000000-0000-0000-0000-000000000048', 1, 'd2000000-0000-0000-0000-000000000048');

DO $$
BEGIN
    INSERT INTO dashboard.approval_requests (tenant_id, entity, action, record_kind, record_id, payload, step_count, requested_by) VALUES
        ('70000000-0000-0000-0000-000000000048', 'crm.contact', 'update', 'contact', '75000000-0000-0000-0000-000000000048', '{}', 1,
         'd1000000-0000-0000-0000-000000000048');
    RAISE EXCEPTION 'A second pending request was held for a locked record';
EXCEPTION WHEN unique_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.approval_flow_steps (tenant_id, flow_id, position, name, approver_group_id, approver_user_id) VALUES
        ('70000000-0000-0000-0000-000000000048', '72000000-0000-0000-0000-000000000048', 2, 'Both', '71000000-0000-0000-0000-000000000048',
         'd2000000-0000-0000-0000-000000000048');
    RAISE EXCEPTION 'A step named two approvers';
EXCEPTION WHEN check_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.approval_flows (tenant_id, name, is_default) VALUES ('70000000-0000-0000-0000-000000000048', 'Second', true);
    RAISE EXCEPTION 'A workspace got two default flows';
EXCEPTION WHEN unique_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.approval_rules (tenant_id, entity, action, field) VALUES ('70000000-0000-0000-0000-000000000048', 'crm.contact', 'create', 'phone');
    RAISE EXCEPTION 'A create rule took a field';
EXCEPTION WHEN check_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.approval_decisions (tenant_id, request_id, position, user_id, decision, reason) VALUES
        ('70000000-0000-0000-0000-000000000048', '74000000-0000-0000-0000-000000000048', 1, 'd2000000-0000-0000-0000-000000000048', 'reject', ' ');
    RAISE EXCEPTION 'A rejection was recorded without a reason';
EXCEPTION WHEN check_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.approval_decisions (tenant_id, request_id, position, user_id, decision) VALUES
        ('70000000-0000-0000-0000-000000000048', '74000000-0000-0000-0000-000000000048', 1, 'd1000000-0000-0000-0000-000000000048', 'approve');
    RAISE EXCEPTION 'Someone outside the step decided it';
EXCEPTION WHEN foreign_key_violation THEN
    NULL;
END
$$;

SET LOCAL ROLE dashboard_tenant;
SELECT set_config('dashboard.tenant_id', '70000000-0000-0000-0000-000000000048', true);
DO $$
DECLARE
    item text;
    seen int;
BEGIN
    FOREACH item IN ARRAY ARRAY['approval_groups', 'approval_group_members', 'approval_flows', 'approval_flow_steps', 'approval_flow_events',
                                'approval_rules', 'approval_requests', 'approval_request_steps', 'approval_request_approvers'] LOOP
        EXECUTE format('SELECT count(*) FROM dashboard.%I', item) INTO seen;
        IF seen <> 1 THEN RAISE EXCEPTION '% shows % rows to one workspace', item, seen; END IF;
    END LOOP;
    UPDATE dashboard.approval_rules SET active = false WHERE id = '83000000-0000-0000-0000-000000000048';
    UPDATE dashboard.approval_requests SET status = 'cancelled', decided_at = now() WHERE id = '84000000-0000-0000-0000-000000000048';
    DELETE FROM dashboard.approval_groups WHERE id = '81000000-0000-0000-0000-000000000048';
    BEGIN
        INSERT INTO dashboard.approval_rules (tenant_id, entity, action) VALUES ('80000000-0000-0000-0000-000000000048', 'crm.contact', 'delete');
        RAISE EXCEPTION 'A rule was added to another workspace';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
    BEGIN
        DELETE FROM dashboard.approval_requests WHERE id = '74000000-0000-0000-0000-000000000048';
        RAISE EXCEPTION 'The tenant role deleted a request';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
    BEGIN
        DELETE FROM dashboard.approval_flow_events;
        RAISE EXCEPTION 'The tenant role deleted a profile''s history';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
    BEGIN
        DELETE FROM dashboard.approval_decisions;
        RAISE EXCEPTION 'The tenant role deleted decisions';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
END
$$;
RESET ROLE;
DO $$
BEGIN
    IF NOT (SELECT active FROM dashboard.approval_rules WHERE id = '83000000-0000-0000-0000-000000000048') THEN
        RAISE EXCEPTION 'Another workspace''s rule was changed';
    END IF;
    IF (SELECT status FROM dashboard.approval_requests WHERE id = '84000000-0000-0000-0000-000000000048') <> 'pending' THEN
        RAISE EXCEPTION 'Another workspace''s request was changed';
    END IF;
    IF NOT EXISTS (SELECT FROM dashboard.approval_groups WHERE id = '81000000-0000-0000-0000-000000000048') THEN
        RAISE EXCEPTION 'Another workspace''s group was deleted';
    END IF;
END
$$;

SET LOCAL ROLE dashboard_control;
DO $$
DECLARE
    item text;
BEGIN
    FOREACH item IN ARRAY ARRAY['approval_groups', 'approval_group_members', 'approval_flows', 'approval_flow_steps', 'approval_flow_events',
                                'approval_rules', 'approval_requests', 'approval_request_steps', 'approval_request_approvers', 'approval_decisions'] LOOP
        BEGIN
            EXECUTE format('SELECT 1 FROM dashboard.%I', item);
            RAISE EXCEPTION 'The control role read %', item;
        EXCEPTION WHEN insufficient_privilege THEN
            NULL;
        END;
    END LOOP;
END
$$;
ROLLBACK;
