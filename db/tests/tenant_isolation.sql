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

-- Call center tables follow the same tenant scope.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES
    ('50000000-0000-0000-0000-000000000005', 'iso-a', 'Isolation A'),
    ('60000000-0000-0000-0000-000000000006', 'iso-b', 'Isolation B');
INSERT INTO dashboard.queues (tenant_id, id, name) VALUES
    ('50000000-0000-0000-0000-000000000005', '70000000-0000-0000-0000-000000000007', 'A line'),
    ('60000000-0000-0000-0000-000000000006', '80000000-0000-0000-0000-000000000008', 'B line');
INSERT INTO dashboard.ai_agents (tenant_id, id, name, purpose) VALUES
    ('50000000-0000-0000-0000-000000000005', '90000000-0000-0000-0000-000000000009', 'A bot', 'Test'),
    ('60000000-0000-0000-0000-000000000006', 'a0000000-0000-0000-0000-00000000000a', 'B bot', 'Test');
INSERT INTO dashboard.calls (tenant_id, queue_id, direction, status, agent_kind, ai_agent_id, customer) VALUES
    ('50000000-0000-0000-0000-000000000005', '70000000-0000-0000-0000-000000000007', 'inbound', 'active', 'ai', '90000000-0000-0000-0000-000000000009', 'A'),
    ('60000000-0000-0000-0000-000000000006', '80000000-0000-0000-0000-000000000008', 'inbound', 'queued', NULL, NULL, 'B');
DO $$
BEGIN
    INSERT INTO dashboard.calls (tenant_id, queue_id, direction, status, agent_kind, ai_agent_id, customer) VALUES
        ('50000000-0000-0000-0000-000000000005', '70000000-0000-0000-0000-000000000007', 'inbound', 'active', 'ai', 'a0000000-0000-0000-0000-00000000000a', 'X');
    RAISE EXCEPTION 'Cross-tenant AI agent reference was accepted';
EXCEPTION WHEN foreign_key_violation THEN
    NULL;
END
$$;
INSERT INTO dashboard.users (id, issuer, subject) VALUES ('b0000000-0000-0000-0000-00000000000b', 'iso', 'iso-lead');
INSERT INTO dashboard.memberships VALUES
    ('50000000-0000-0000-0000-000000000005', 'b0000000-0000-0000-0000-00000000000b', 'manager', true),
    ('60000000-0000-0000-0000-000000000006', 'b0000000-0000-0000-0000-00000000000b', 'manager', true);
INSERT INTO dashboard.campaigns (tenant_id, id, name, direction, queue_id, agent_mode, number, created_by, manager_id) VALUES
    ('50000000-0000-0000-0000-000000000005', 'c0000000-0000-0000-0000-00000000000c', 'A hotline', 'inbound', '70000000-0000-0000-0000-000000000007', 'human', '555 0100', 'b0000000-0000-0000-0000-00000000000b', 'b0000000-0000-0000-0000-00000000000b'),
    ('60000000-0000-0000-0000-000000000006', 'd0000000-0000-0000-0000-00000000000d', 'B hotline', 'inbound', '80000000-0000-0000-0000-000000000008', 'human', '555 0200', 'b0000000-0000-0000-0000-00000000000b', 'b0000000-0000-0000-0000-00000000000b');
INSERT INTO dashboard.campaign_setups (tenant_id, campaign_id, objective, updated_by) VALUES
    ('50000000-0000-0000-0000-000000000005', 'c0000000-0000-0000-0000-00000000000c', 'A goal', 'b0000000-0000-0000-0000-00000000000b'),
    ('60000000-0000-0000-0000-000000000006', 'd0000000-0000-0000-0000-00000000000d', 'B goal', 'b0000000-0000-0000-0000-00000000000b');
INSERT INTO dashboard.people (tenant_id, id, full_name, phone) VALUES
    ('50000000-0000-0000-0000-000000000005', 'e0000000-0000-0000-0000-00000000000e', 'A person', '555 0101'),
    ('60000000-0000-0000-0000-000000000006', 'f0000000-0000-0000-0000-00000000000f', 'B person', '555 0101');
INSERT INTO dashboard.prospect_lists (tenant_id, id, name, created_by) VALUES
    ('50000000-0000-0000-0000-000000000005', 'e1000000-0000-0000-0000-00000000000e', 'A list', 'b0000000-0000-0000-0000-00000000000b');
INSERT INTO dashboard.leads (tenant_id, person_id, source) VALUES
    ('50000000-0000-0000-0000-000000000005', 'e0000000-0000-0000-0000-00000000000e', 'manual'),
    ('60000000-0000-0000-0000-000000000006', 'f0000000-0000-0000-0000-00000000000f', 'manual');
INSERT INTO dashboard.teams (tenant_id, id, name) VALUES ('60000000-0000-0000-0000-000000000006', 'e2000000-0000-0000-0000-00000000000e', 'B team');
DO $$
BEGIN
    INSERT INTO dashboard.campaign_teams (tenant_id, campaign_id, team_id) VALUES
        ('50000000-0000-0000-0000-000000000005', 'c0000000-0000-0000-0000-00000000000c', 'e2000000-0000-0000-0000-00000000000e');
    RAISE EXCEPTION 'Cross-tenant team assignment was accepted';
EXCEPTION WHEN foreign_key_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.prospect_list_members (tenant_id, list_id, person_id) VALUES
        ('50000000-0000-0000-0000-000000000005', 'e1000000-0000-0000-0000-00000000000e', 'f0000000-0000-0000-0000-00000000000f');
    RAISE EXCEPTION 'Cross-tenant prospect list member was accepted';
EXCEPTION WHEN foreign_key_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.leads (tenant_id, person_id, source) VALUES
        ('50000000-0000-0000-0000-000000000005', 'e0000000-0000-0000-0000-00000000000e', 'manual');
    RAISE EXCEPTION 'A second open lead for one person was accepted';
EXCEPTION WHEN unique_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.campaigns (tenant_id, name, direction, queue_id, agent_mode, pacing, ai_agent_id, prospect_list_id, created_by, manager_id) VALUES
        ('50000000-0000-0000-0000-000000000005', 'X', 'outbound', '70000000-0000-0000-0000-000000000007', 'ai', 2, 'a0000000-0000-0000-0000-00000000000a', 'e1000000-0000-0000-0000-00000000000e', 'b0000000-0000-0000-0000-00000000000b', 'b0000000-0000-0000-0000-00000000000b');
    RAISE EXCEPTION 'Cross-tenant AI dialer reference was accepted';
EXCEPTION WHEN foreign_key_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.campaign_contacts (tenant_id, campaign_id, person_id) VALUES
        ('50000000-0000-0000-0000-000000000005', 'd0000000-0000-0000-0000-00000000000d', 'e0000000-0000-0000-0000-00000000000e');
    RAISE EXCEPTION 'Cross-tenant campaign contact was accepted';
EXCEPTION WHEN foreign_key_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.campaign_setups (tenant_id, campaign_id, updated_by) VALUES
        ('50000000-0000-0000-0000-000000000005', 'd0000000-0000-0000-0000-00000000000d', 'b0000000-0000-0000-0000-00000000000b');
    RAISE EXCEPTION 'Cross-tenant campaign setup was accepted';
EXCEPTION WHEN foreign_key_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.campaign_setups (tenant_id, campaign_id, updated_by, company_sizes) VALUES
        ('50000000-0000-0000-0000-000000000005', 'c0000000-0000-0000-0000-00000000000c', 'b0000000-0000-0000-0000-00000000000b', ARRAY['huge']);
    RAISE EXCEPTION 'Unknown company size was accepted';
EXCEPTION WHEN check_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.plans VALUES ('invalid', 2, ARRAY['overview','conversations','performance'], 5, 0);
    RAISE EXCEPTION 'Performance without quality and analytics was accepted';
EXCEPTION WHEN check_violation THEN
    NULL;
END
$$;
-- Enrichment: sources and keys per tenant, runs and proposals that cannot cross tenants.
INSERT INTO dashboard.enrichment_sources (tenant_id, provider, enabled, mode, secret) VALUES
    ('50000000-0000-0000-0000-000000000005', 'apollo', true, 'live', '\x0a'),
    ('60000000-0000-0000-0000-000000000006', 'apollo', true, 'live', '\x0b');
INSERT INTO dashboard.enrichment_runs (tenant_id, id, provider, mode, requested_by, people, matched) VALUES
    ('60000000-0000-0000-0000-000000000006', 'e3000000-0000-0000-0000-00000000000e', 'data_hub', 'native', 'b0000000-0000-0000-0000-00000000000b', 1, 1);
DO $$
BEGIN
    INSERT INTO dashboard.enrichment_proposals (tenant_id, run_id, person_id, field, proposed_value, confidence) VALUES
        ('60000000-0000-0000-0000-000000000006', 'e3000000-0000-0000-0000-00000000000e', 'e0000000-0000-0000-0000-00000000000e', 'title', 'Owner', 0.9);
    RAISE EXCEPTION 'Cross-tenant enrichment proposal was accepted';
EXCEPTION WHEN foreign_key_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.enrichment_sources (tenant_id, provider, enabled, mode) VALUES ('10000000-0000-0000-0000-000000000001', 'apollo', true, 'live');
    RAISE EXCEPTION 'Live enrichment without a key was accepted';
EXCEPTION WHEN check_violation THEN
    NULL;
END
$$;
SET LOCAL ROLE dashboard_tenant;
DO $$
BEGIN
    IF EXISTS (SELECT FROM dashboard.calls) OR EXISTS (SELECT FROM dashboard.ai_agents) OR EXISTS (SELECT FROM dashboard.campaigns) OR EXISTS (SELECT FROM dashboard.campaign_setups)
       OR EXISTS (SELECT FROM dashboard.people) OR EXISTS (SELECT FROM dashboard.leads) THEN
        RAISE EXCEPTION 'Missing tenant context exposed call rows';
    END IF;
END
$$;
SELECT set_config('dashboard.tenant_id', '50000000-0000-0000-0000-000000000005', true);
DO $$
BEGIN
    IF (SELECT array_agg(customer) FROM dashboard.calls) IS DISTINCT FROM ARRAY['A']
       OR (SELECT array_agg(name) FROM dashboard.ai_agents) IS DISTINCT FROM ARRAY['A bot']
       OR (SELECT array_agg(name) FROM dashboard.campaigns) IS DISTINCT FROM ARRAY['A hotline']
       OR (SELECT array_agg(objective) FROM dashboard.campaign_setups) IS DISTINCT FROM ARRAY['A goal']
       OR (SELECT array_agg(full_name) FROM dashboard.people) IS DISTINCT FROM ARRAY['A person']
       OR (SELECT count(*) FROM dashboard.leads) <> 1 OR (SELECT count(*) FROM dashboard.prospect_lists) <> 1
       OR EXISTS (SELECT FROM dashboard.teams) THEN
        RAISE EXCEPTION 'Wrong call rows visible under tenant A context';
    END IF;
    UPDATE dashboard.calls SET status = 'ended';
    IF (SELECT count(*) FROM dashboard.calls WHERE status = 'ended') <> 1 THEN
        RAISE EXCEPTION 'Expected to update exactly one visible call';
    END IF;
    IF (SELECT count(*) FROM dashboard.enrichment_sources) <> 1 OR EXISTS (SELECT FROM dashboard.enrichment_runs)
       OR dashboard.enrichment_secret('apollo') IS DISTINCT FROM '\x0a'::bytea THEN
        RAISE EXCEPTION 'Wrong enrichment rows or key visible under tenant A context';
    END IF;
    BEGIN
        PERFORM secret FROM dashboard.enrichment_sources;
        RAISE EXCEPTION 'The tenant role read a sealed enrichment key';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
    PERFORM count(*) FROM dashboard.data_hub_people;
END
$$;
SELECT set_config('dashboard.tenant_id', '', true);
DO $$
BEGIN
    IF dashboard.enrichment_secret('apollo') IS NOT NULL OR EXISTS (SELECT FROM dashboard.enrichment_sources) THEN
        RAISE EXCEPTION 'Missing tenant context exposed an enrichment key';
    END IF;
END
$$;
ROLLBACK;
