BEGIN;
ALTER TABLE dashboard.audit ADD COLUMN target_id uuid;
CREATE TABLE dashboard.policy_changes (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    user_id uuid REFERENCES dashboard.users,
    kind text NOT NULL CHECK (kind IN ('subscription','membership')),
    created_at timestamptz NOT NULL DEFAULT now()
);
GRANT INSERT ON dashboard.policy_changes TO dashboard_control;
CREATE INDEX ON dashboard.policy_changes (tenant_id, created_at);
CREATE INDEX ON dashboard.conversations (tenant_id, assigned_user_id) WHERE assigned_user_id IS NOT NULL;
CREATE INDEX ON dashboard.exports (expires_at) WHERE status = 'queued';
COMMIT;
