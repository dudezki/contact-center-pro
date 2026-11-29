\set ON_ERROR_STOP on
-- Voice agents (migration 021): voice settings are visible only under their workspace, a workspace cannot point
-- its Gatekeeper or a campaign at another workspace's agent, and the control role has no access to the settings.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES
    ('70000000-0000-0000-0000-000000000021', 'voice-a', 'Voice A'),
    ('80000000-0000-0000-0000-000000000021', 'voice-b', 'Voice B');
INSERT INTO dashboard.users (id, issuer, subject) VALUES ('c0000000-0000-0000-0000-000000000021', 'iso', 'voice-user');
INSERT INTO dashboard.memberships VALUES
    ('70000000-0000-0000-0000-000000000021', 'c0000000-0000-0000-0000-000000000021', 'admin', true),
    ('80000000-0000-0000-0000-000000000021', 'c0000000-0000-0000-0000-000000000021', 'admin', true);
INSERT INTO dashboard.ai_layer_agents (tenant_id, id, name, purpose, voice_direction, voice_profile, created_by, updated_by) VALUES
    ('80000000-0000-0000-0000-000000000021', 'b0000000-0000-0000-0000-000000000021', 'Gatekeeper B', 'Answers', 'inbound', '{}',
     'c0000000-0000-0000-0000-000000000021', 'c0000000-0000-0000-0000-000000000021');
INSERT INTO dashboard.voice_settings (tenant_id, inbound_agent_id, updated_by) VALUES
    ('80000000-0000-0000-0000-000000000021', 'b0000000-0000-0000-0000-000000000021', 'c0000000-0000-0000-0000-000000000021');

DO $$
BEGIN
    INSERT INTO dashboard.voice_settings (tenant_id, inbound_agent_id, updated_by) VALUES
        ('70000000-0000-0000-0000-000000000021', 'b0000000-0000-0000-0000-000000000021', 'c0000000-0000-0000-0000-000000000021');
    RAISE EXCEPTION 'A Gatekeeper from another workspace was accepted';
EXCEPTION WHEN foreign_key_violation THEN
    NULL;
END
$$;

SET LOCAL ROLE dashboard_tenant;
SELECT set_config('dashboard.tenant_id', '70000000-0000-0000-0000-000000000021', true);
DO $$
BEGIN
    IF (SELECT count(*) FROM dashboard.voice_settings) <> 0 THEN
        RAISE EXCEPTION 'Workspace A sees another workspace''s voice settings';
    END IF;
    IF (SELECT count(*) FROM dashboard.ai_layer_agents WHERE voice_profile IS NOT NULL) <> 0 THEN
        RAISE EXCEPTION 'Workspace A sees another workspace''s voice agents';
    END IF;
END
$$;
RESET ROLE;

SET LOCAL ROLE dashboard_control;
DO $$
BEGIN
    PERFORM 1 FROM dashboard.voice_settings;
    RAISE EXCEPTION 'The control role can read voice settings';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
ROLLBACK;
