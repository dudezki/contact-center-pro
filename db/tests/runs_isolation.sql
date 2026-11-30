\set ON_ERROR_STOP on
-- The unified log (migration 030): runs are visible only under their workspace, append-only for the application,
-- closed to the control role, fed by the audit, agent-event and voice-session triggers, and pruned after 90 days.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES
    ('70000000-0000-0000-0000-000000000030', 'runs-a', 'Runs A'),
    ('80000000-0000-0000-0000-000000000030', 'runs-b', 'Runs B');
INSERT INTO dashboard.users (id, issuer, subject) VALUES ('c0000000-0000-0000-0000-000000000030', 'iso', 'runs-user');
INSERT INTO dashboard.memberships VALUES
    ('70000000-0000-0000-0000-000000000030', 'c0000000-0000-0000-0000-000000000030', 'admin', true),
    ('80000000-0000-0000-0000-000000000030', 'c0000000-0000-0000-0000-000000000030', 'admin', true);

-- Audit entries with a workspace become event runs in their correlation's trace; skipped actions and entries
-- without a workspace do not.
INSERT INTO dashboard.audit (actor_id, tenant_id, action, outcome, correlation_id) VALUES
    ('c0000000-0000-0000-0000-000000000030', '70000000-0000-0000-0000-000000000030', 'campaign.create', 'success', 'd0000000-0000-0000-0000-000000000030'),
    ('c0000000-0000-0000-0000-000000000030', '70000000-0000-0000-0000-000000000030', 'assistant.ask', 'success', 'd0000000-0000-0000-0000-000000000030'),
    ('c0000000-0000-0000-0000-000000000030', '80000000-0000-0000-0000-000000000030', 'campaign.create', 'success', 'e0000000-0000-0000-0000-000000000030'),
    ('c0000000-0000-0000-0000-000000000030', NULL, 'forbidden', 'denied', 'e0000000-0000-0000-0000-000000000030');
-- An old run, for the 90-day prune.
INSERT INTO dashboard.runs (tenant_id, id, trace_id, type, name, status, started_at, ended_at) VALUES
    ('70000000-0000-0000-0000-000000000030', 'f0000000-0000-0000-0000-000000000030', 'f0000000-0000-0000-0000-000000000030', 'event', 'old', 'success',
     now() - interval '120 days', now() - interval '120 days'),
    ('80000000-0000-0000-0000-000000000030', 'f1000000-0000-0000-0000-000000000030', 'f1000000-0000-0000-0000-000000000030', 'event', 'old', 'success',
     now() - interval '120 days', now() - interval '120 days');

DO $$
BEGIN
    IF (SELECT count(*) FROM dashboard.runs WHERE tenant_id = '70000000-0000-0000-0000-000000000030' AND source = 'audit') <> 1
       OR NOT EXISTS (SELECT 1 FROM dashboard.runs WHERE tenant_id = '70000000-0000-0000-0000-000000000030' AND name = 'campaign.create'
         AND trace_id = 'd0000000-0000-0000-0000-000000000030' AND type = 'event' AND status = 'success') THEN
        RAISE EXCEPTION 'The audit trigger did not mirror exactly the workspace action into its trace';
    END IF;
END
$$;

SET LOCAL ROLE dashboard_tenant;
SELECT set_config('dashboard.tenant_id', '70000000-0000-0000-0000-000000000030', true);
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM dashboard.runs WHERE tenant_id <> '70000000-0000-0000-0000-000000000030') THEN
        RAISE EXCEPTION 'Another workspace''s runs are visible';
    END IF;
    BEGIN
        INSERT INTO dashboard.runs (tenant_id, id, trace_id, type, name, status, ended_at) VALUES
            ('80000000-0000-0000-0000-000000000030', gen_random_uuid(), gen_random_uuid(), 'event', 'x', 'success', now());
        RAISE EXCEPTION 'A run was written into another workspace';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
        UPDATE dashboard.runs SET name = 'changed';
        RAISE EXCEPTION 'Runs could be changed';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
        DELETE FROM dashboard.runs;
        RAISE EXCEPTION 'Runs could be deleted';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    -- The prune removes this workspace's old runs only.
    PERFORM dashboard.prune_runs();
    IF EXISTS (SELECT 1 FROM dashboard.runs WHERE id = 'f0000000-0000-0000-0000-000000000030') THEN
        RAISE EXCEPTION 'The prune kept a run older than 90 days';
    END IF;
END
$$;
RESET ROLE;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM dashboard.runs WHERE id = 'f1000000-0000-0000-0000-000000000030') THEN
        RAISE EXCEPTION 'The prune removed another workspace''s runs';
    END IF;
END
$$;

SET LOCAL ROLE dashboard_control;
DO $$
BEGIN
    PERFORM 1 FROM dashboard.runs;
    RAISE EXCEPTION 'The control role can read runs';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END
$$;
ROLLBACK;
