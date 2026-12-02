\set ON_ERROR_STOP on
-- Lead stages and customer ratings (migration 035): stages are recorded once per lead and credited to the agent who
-- last spoke with the person; both tables are visible only under their workspace, cannot point at another
-- workspace's records, and the control role has no access to them.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES
    ('70000000-0000-0000-0000-000000000035', 'points-a', 'Points A'),
    ('80000000-0000-0000-0000-000000000035', 'points-b', 'Points B');
INSERT INTO dashboard.users (id, issuer, subject) VALUES ('c0000000-0000-0000-0000-000000000035', 'iso', 'points-agent');
INSERT INTO dashboard.memberships (tenant_id, user_id, role, active) VALUES
    ('70000000-0000-0000-0000-000000000035', 'c0000000-0000-0000-0000-000000000035', 'agent', true),
    ('80000000-0000-0000-0000-000000000035', 'c0000000-0000-0000-0000-000000000035', 'agent', true);
INSERT INTO dashboard.queues (tenant_id, id, name) VALUES
    ('80000000-0000-0000-0000-000000000035', 'd0000000-0000-0000-0000-000000000035', 'Sales B');
INSERT INTO dashboard.people (tenant_id, id, full_name, phone) VALUES
    ('80000000-0000-0000-0000-000000000035', 'e0000000-0000-0000-0000-000000000035', 'Person B', '+15550100035');
INSERT INTO dashboard.leads (tenant_id, id, person_id, source, status) VALUES
    ('80000000-0000-0000-0000-000000000035', 'f0000000-0000-0000-0000-000000000035', 'e0000000-0000-0000-0000-000000000035', 'manual', 'qualified');
INSERT INTO dashboard.calls (tenant_id, id, queue_id, direction, status, agent_kind, human_id, customer, answered_at, ended_at, person_id) VALUES
    ('80000000-0000-0000-0000-000000000035', 'a1000000-0000-0000-0000-000000000035', 'd0000000-0000-0000-0000-000000000035', 'outbound', 'ended',
     'human', 'c0000000-0000-0000-0000-000000000035', '+15550100035', now() - interval '1 hour', now() - interval '50 minutes',
     'e0000000-0000-0000-0000-000000000035');
INSERT INTO dashboard.customer_ratings (tenant_id, call_id, agent_id, score, source) VALUES
    ('80000000-0000-0000-0000-000000000035', 'a1000000-0000-0000-0000-000000000035', 'c0000000-0000-0000-0000-000000000035', 5, 'staff');

-- An SQL lead records MQL and SQL once, credited to the agent who answered the call; recording again adds nothing.
DO $$
BEGIN
    IF dashboard.record_lead_stages('80000000-0000-0000-0000-000000000035', 'f0000000-0000-0000-0000-000000000035', 'qualified', NULL, now()) <> 2 THEN
        RAISE EXCEPTION 'An SQL lead did not record MQL and SQL';
    END IF;
    IF dashboard.record_lead_stages('80000000-0000-0000-0000-000000000035', 'f0000000-0000-0000-0000-000000000035', 'converted', NULL, now()) <> 1 THEN
        RAISE EXCEPTION 'Converting the lead did not add exactly the Won stage';
    END IF;
    IF (SELECT count(*) FROM dashboard.lead_stage_events WHERE lead_id = 'f0000000-0000-0000-0000-000000000035'
        AND credited_to = 'c0000000-0000-0000-0000-000000000035') <> 3 THEN
        RAISE EXCEPTION 'Lead stages were not credited to the agent on the call';
    END IF;
END
$$;

DO $$
BEGIN
    INSERT INTO dashboard.customer_ratings (tenant_id, call_id, agent_id, score, source) VALUES
        ('70000000-0000-0000-0000-000000000035', 'a1000000-0000-0000-0000-000000000035', 'c0000000-0000-0000-0000-000000000035', 1, 'staff');
    RAISE EXCEPTION 'A rating of another workspace''s call was accepted';
EXCEPTION WHEN foreign_key_violation THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.lead_stage_events (tenant_id, lead_id, stage) VALUES
        ('70000000-0000-0000-0000-000000000035', 'f0000000-0000-0000-0000-000000000035', 'won');
    RAISE EXCEPTION 'A stage for another workspace''s lead was accepted';
EXCEPTION WHEN foreign_key_violation THEN
    NULL;
END
$$;

SET LOCAL ROLE dashboard_tenant;
SELECT set_config('dashboard.tenant_id', '70000000-0000-0000-0000-000000000035', true);
DO $$
BEGIN
    IF (SELECT count(*) FROM dashboard.lead_stage_events) <> 0 THEN
        RAISE EXCEPTION 'Workspace A sees another workspace''s lead stages';
    END IF;
    IF (SELECT count(*) FROM dashboard.customer_ratings) <> 0 THEN
        RAISE EXCEPTION 'Workspace A sees another workspace''s ratings';
    END IF;
    -- The lead is outside workspace A, so recording its stages from A finds nothing.
    IF dashboard.record_lead_stages('80000000-0000-0000-0000-000000000035', 'f0000000-0000-0000-0000-000000000035', 'converted', NULL, now()) <> 0 THEN
        RAISE EXCEPTION 'Workspace A recorded stages for another workspace''s lead';
    END IF;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.customer_ratings (tenant_id, call_id, agent_id, score, source) VALUES
        ('80000000-0000-0000-0000-000000000035', 'a1000000-0000-0000-0000-000000000035', 'c0000000-0000-0000-0000-000000000035', 1, 'staff');
    RAISE EXCEPTION 'Workspace A wrote a rating into another workspace';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
RESET ROLE;

SET LOCAL ROLE dashboard_control;
DO $$
BEGIN
    PERFORM 1 FROM dashboard.customer_ratings;
    RAISE EXCEPTION 'The control role can read customer ratings';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
DO $$
BEGIN
    PERFORM 1 FROM dashboard.lead_stage_events;
    RAISE EXCEPTION 'The control role can read lead stages';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
ROLLBACK;
