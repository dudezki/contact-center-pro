-- Sample call recordings for Quality review (docs/08-call-center-modules.md). Replaces the synthetic late-fee clip of
-- migration 020 with two recorded order-taking calls, each linked to its own closed, unscored voice conversation on
-- the Northstar Sales line, so both are in the Quality queue. The audio and transcripts ship with the web app
-- (web/callSamples.ts); the database only names which sample a call has.
-- Idempotent: preview builds migrate the same database (HANDOFF.md, "Deploy"), and scripts/seed.ts calls the
-- function again after seeding a fresh database.
BEGIN;

DELETE FROM dashboard.call_recordings WHERE asset_key NOT IN ('order_taking_sales', 'order_taking_support');
ALTER TABLE dashboard.call_recordings DROP CONSTRAINT IF EXISTS call_recordings_asset_key_check;
ALTER TABLE dashboard.call_recordings ADD CONSTRAINT call_recordings_asset_key_check
    CHECK (asset_key IN ('order_taking_sales', 'order_taking_support'));
DROP FUNCTION IF EXISTS dashboard.link_quality_demo_recording();

-- Creates each sample's conversation, call and recording once, in the Northstar demo workspace only. A sample whose
-- conversation already exists is left alone, so a scorecard already saved for it is kept.
CREATE OR REPLACE FUNCTION dashboard.link_call_samples()
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, dashboard AS $$
DECLARE
    sample record;
    workspace uuid;
    queue uuid;
    agent uuid;
    call uuid;
BEGIN
    SELECT id INTO workspace FROM dashboard.tenants WHERE slug = 'northstar';
    IF workspace IS NULL THEN RETURN; END IF;
    SELECT id INTO queue FROM dashboard.queues WHERE tenant_id = workspace AND name = 'Sales line';
    IF queue IS NULL THEN RETURN; END IF;
    FOR sample IN SELECT * FROM (VALUES
        ('order_taking_sales', 'Order spotlights for delivery', 'maya.reyes', 177, '+1 (555) •••-0142', 95),
        ('order_taking_support', 'Order a dozen red roses', 'ana.cruz', 116, '+1 (555) •••-0187', 140)
    ) AS s (asset_key, subject, agent_name, seconds, customer, minutes_ago)
    LOOP
        CONTINUE WHEN EXISTS (SELECT 1 FROM dashboard.conversations WHERE tenant_id = workspace AND subject = sample.subject);
        SELECT m.user_id INTO agent FROM dashboard.memberships m JOIN dashboard.users u ON u.id = m.user_id
            WHERE m.tenant_id = workspace AND m.active AND u.issuer = 'local-synthetic' AND u.subject = sample.agent_name;
        CONTINUE WHEN agent IS NULL;
        INSERT INTO dashboard.calls (tenant_id, queue_id, direction, status, agent_kind, human_id, customer, created_at, answered_at, ended_at)
        VALUES (workspace, queue, 'inbound', 'ended', 'human', agent, sample.customer,
            now() - make_interval(mins => sample.minutes_ago), now() - make_interval(mins => sample.minutes_ago) + interval '6 seconds',
            now() - make_interval(mins => sample.minutes_ago) + make_interval(secs => 6 + sample.seconds))
        RETURNING id INTO call;
        INSERT INTO dashboard.call_recordings (tenant_id, call_id, asset_key) VALUES (workspace, call, sample.asset_key);
        INSERT INTO dashboard.conversations (tenant_id, queue_id, assigned_user_id, status, subject, opened_at, channel, handle_seconds, call_id)
        VALUES (workspace, queue, agent, 'closed', sample.subject, now() - make_interval(mins => sample.minutes_ago), 'voice', sample.seconds, call);
    END LOOP;
END
$$;
REVOKE ALL ON FUNCTION dashboard.link_call_samples() FROM PUBLIC;
SELECT dashboard.link_call_samples();

COMMIT;
