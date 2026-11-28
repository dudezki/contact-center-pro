-- Direct messages between members of one workspace. Tenant-scoped under row-level security like every workspace
-- table; the API also limits each person to messages they sent or received. Messages are never edited.
-- When live updates are configured (server/realtime.ts), each new message is pushed to both people's channels.
BEGIN;

CREATE TABLE dashboard.direct_messages (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    sender_id uuid NOT NULL,
    recipient_id uuid NOT NULL,
    body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
    created_at timestamptz NOT NULL DEFAULT now(),
    read_at timestamptz,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, sender_id) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, recipient_id) REFERENCES dashboard.memberships,
    CHECK (sender_id <> recipient_id)
);
-- One index serves a pair's history in either direction: (least, greatest) of the two people.
CREATE INDEX direct_messages_pair ON dashboard.direct_messages
    (tenant_id, least(sender_id, recipient_id), greatest(sender_id, recipient_id), created_at DESC);
CREATE INDEX direct_messages_unread ON dashboard.direct_messages (tenant_id, recipient_id) WHERE read_at IS NULL;

ALTER TABLE dashboard.direct_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY direct_message_scope ON dashboard.direct_messages TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE (read_at) ON dashboard.direct_messages TO dashboard_tenant;

COMMIT;
