BEGIN;

ALTER TABLE dashboard.conversations ADD COLUMN call_id uuid;
ALTER TABLE dashboard.conversations ADD CONSTRAINT conversation_call_fk
    FOREIGN KEY (tenant_id, call_id) REFERENCES dashboard.calls (tenant_id, id);
CREATE UNIQUE INDEX conversation_call_unique ON dashboard.conversations (tenant_id, call_id) WHERE call_id IS NOT NULL;

CREATE TABLE dashboard.call_recordings (
    tenant_id uuid NOT NULL,
    call_id uuid NOT NULL,
    asset_key text NOT NULL CHECK (asset_key = 'late_fee_demo'),
    PRIMARY KEY (tenant_id, call_id),
    FOREIGN KEY (tenant_id, call_id) REFERENCES dashboard.calls ON DELETE CASCADE
);
ALTER TABLE dashboard.call_recordings ENABLE ROW LEVEL SECURITY;
CREATE POLICY call_recording_scope ON dashboard.call_recordings TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT ON dashboard.call_recordings TO dashboard_tenant;

-- Link the scripted audio only to the conversation created by the Northstar synthetic seed.
-- Its dedicated synthetic call is distinct from the simulator's independent call history.
CREATE FUNCTION dashboard.link_quality_demo_recording()
RETURNS void LANGUAGE sql SET search_path = pg_catalog, dashboard AS $$
    WITH candidates AS (
        SELECT c.tenant_id, c.id, c.queue_id, c.assigned_user_id, c.opened_at, c.handle_seconds, c.person_id
        FROM dashboard.conversations c
        JOIN dashboard.tenants t ON t.id = c.tenant_id
        JOIN dashboard.queues q ON (q.tenant_id, q.id) = (c.tenant_id, c.queue_id)
        JOIN dashboard.users u ON u.id = c.assigned_user_id
        WHERE t.slug = 'northstar' AND q.name = 'Billing line'
          AND c.subject = 'Dispute a late fee' AND c.channel = 'voice' AND c.status = 'closed'
          AND u.issuer = 'local-synthetic' AND u.subject = 'maya.reyes'
    ), target AS (
        SELECT c.* FROM candidates c WHERE (SELECT count(*) FROM candidates) = 1
    ), linked_call AS (
        INSERT INTO dashboard.calls (
            tenant_id, id, queue_id, direction, status, agent_kind, human_id, customer,
            created_at, answered_at, ended_at, person_id
        )
        SELECT tenant_id, id, queue_id, 'inbound', 'ended', 'human', assigned_user_id, 'Synthetic demo',
            opened_at, opened_at, opened_at + make_interval(secs => coalesce(handle_seconds, 0)), person_id
        FROM target t
        WHERE EXISTS (SELECT 1 FROM dashboard.conversations c
            WHERE (c.tenant_id, c.id) = (t.tenant_id, t.id) AND c.call_id IS NULL)
        ON CONFLICT (tenant_id, id) DO NOTHING
        RETURNING tenant_id, id
    ), recording AS (
        INSERT INTO dashboard.call_recordings (tenant_id, call_id, asset_key)
        SELECT tenant_id, id, 'late_fee_demo' FROM linked_call
        RETURNING tenant_id, call_id
    )
    UPDATE dashboard.conversations c SET call_id = r.call_id
    FROM recording r WHERE (c.tenant_id, c.id) = (r.tenant_id, r.call_id);
$$;
REVOKE ALL ON FUNCTION dashboard.link_quality_demo_recording() FROM PUBLIC;
SELECT dashboard.link_quality_demo_recording();

COMMIT;
