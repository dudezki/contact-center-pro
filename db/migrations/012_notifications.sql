-- Notifications: short, personal messages such as "your report is ready" or "a conversation was assigned to you".
-- They are tenant-scoped under row-level security like every workspace table. The API also filters by recipient,
-- because one person's notifications are never shown to another member of the same workspace.
-- When live updates are configured (server/realtime.ts), each new row is also pushed to its recipient's channel.
BEGIN;

CREATE TABLE dashboard.notifications (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('export_ready', 'conversation_assigned', 'scorecard', 'campaign_assigned', 'call_barged')),
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    body text NOT NULL DEFAULT '' CHECK (length(body) <= 300),
    -- An in-app path under /workspaces/:tenant/, never an external address.
    link text CHECK (link ~ '^/workspaces/[0-9a-f-]{36}(/[a-z0-9-]+){0,2}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    read_at timestamptz,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships
);
CREATE INDEX ON dashboard.notifications (tenant_id, user_id, created_at DESC);
CREATE INDEX ON dashboard.notifications (tenant_id, user_id) WHERE read_at IS NULL;

ALTER TABLE dashboard.notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY notification_scope ON dashboard.notifications TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE (read_at), DELETE ON dashboard.notifications TO dashboard_tenant;

COMMIT;
