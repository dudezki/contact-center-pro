-- Command Center chats: each person's saved conversations with the assistant, per workspace.
-- A chat belongs to one member of one tenant. Row-level security keeps it inside the tenant, and the
-- API reads and writes only the caller's own chats. Answers can quote workspace data, so the rows
-- never leave the tenant and are removed with the membership's chats when the person deletes them.
BEGIN;

CREATE TABLE dashboard.assistant_chats (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 80),
    -- [{ "role": "user" | "assistant", "content": text, "sources"?: text[] }, ...] in order.
    messages jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(messages) = 'array' AND jsonb_array_length(messages) <= 400),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships
);
CREATE INDEX ON dashboard.assistant_chats (tenant_id, user_id, updated_at DESC);

ALTER TABLE dashboard.assistant_chats ENABLE ROW LEVEL SECURITY;
CREATE POLICY assistant_chat_scope ON dashboard.assistant_chats TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.assistant_chats TO dashboard_tenant;

COMMIT;
