BEGIN;
CREATE ROLE dashboard_control NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA dashboard TO dashboard_control;
GRANT SELECT, INSERT, UPDATE ON dashboard.users, dashboard.platform_grants,
    dashboard.tenants, dashboard.memberships TO dashboard_control;
CREATE POLICY membership_control ON dashboard.memberships TO dashboard_control USING (true);

CREATE TABLE dashboard.invitations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    invitee_id uuid NOT NULL REFERENCES dashboard.users,
    issuer_id uuid NOT NULL REFERENCES dashboard.users,
    role text NOT NULL CHECK (role IN ('admin','supervisor','agent','viewer')),
    token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','canceled')),
    bootstrap boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX pending_bootstrap ON dashboard.invitations (tenant_id)
    WHERE bootstrap AND status = 'pending';
CREATE TABLE dashboard.plans (
    key text NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    modules text[] NOT NULL CHECK (modules <@ ARRAY['overview','conversations','analytics','voice','exports']),
    seats integer NOT NULL CHECK (seats > 0),
    voice_slots integer NOT NULL CHECK (voice_slots >= 0),
    PRIMARY KEY (key, version),
    CHECK (NOT ('voice' = ANY(modules)) OR 'conversations' = ANY(modules)),
    CHECK (NOT ('exports' = ANY(modules)) OR 'analytics' = ANY(modules))
);
INSERT INTO dashboard.plans VALUES
    ('starter', 1, ARRAY['overview','conversations'], 5, 0),
    ('professional', 1, ARRAY['overview','conversations','analytics','voice'], 20, 2),
    ('enterprise', 1, ARRAY['overview','conversations','analytics','voice','exports'], 50, 5);

CREATE TABLE dashboard.subscriptions (
    tenant_id uuid PRIMARY KEY REFERENCES dashboard.tenants,
    plan_key text NOT NULL,
    plan_version integer NOT NULL,
    status text NOT NULL CHECK (status IN ('active','suspended')),
    revision integer NOT NULL CHECK (revision > 0),
    effective_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (plan_key, plan_version) REFERENCES dashboard.plans
);
CREATE TABLE dashboard.sessions (
    token_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES dashboard.users,
    expires_at timestamptz NOT NULL
);
CREATE TABLE dashboard.provisioning_requests (
    actor_id uuid NOT NULL REFERENCES dashboard.users,
    request_key uuid NOT NULL,
    payload jsonb NOT NULL,
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    PRIMARY KEY (actor_id, request_key)
);
CREATE TABLE dashboard.audit (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_id uuid REFERENCES dashboard.users,
    tenant_id uuid REFERENCES dashboard.tenants,
    action text NOT NULL,
    outcome text NOT NULL,
    correlation_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE dashboard.exports (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    requester_id uuid NOT NULL,
    request_key uuid NOT NULL,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','ready','canceled')),
    artifact text,
    expires_at timestamptz NOT NULL DEFAULT now() + interval '1 day',
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, requester_id, request_key),
    FOREIGN KEY (tenant_id, requester_id) REFERENCES dashboard.memberships,
    CHECK ((status = 'ready') = (artifact IS NOT NULL))
);
ALTER TABLE dashboard.exports ENABLE ROW LEVEL SECURITY;
CREATE POLICY export_scope ON dashboard.exports TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON dashboard.exports TO dashboard_tenant;
GRANT SELECT (tenant_id, id, requester_id, status, expires_at) ON dashboard.exports TO dashboard_control;
CREATE POLICY export_queue ON dashboard.exports FOR SELECT TO dashboard_control USING (status = 'queued');
GRANT SELECT ON dashboard.plans TO dashboard_control;
GRANT SELECT, INSERT, UPDATE ON dashboard.invitations, dashboard.subscriptions TO dashboard_control;
GRANT SELECT, INSERT, DELETE ON dashboard.sessions TO dashboard_control;
GRANT SELECT, INSERT ON dashboard.provisioning_requests TO dashboard_control;
GRANT INSERT ON dashboard.audit TO dashboard_control;
COMMIT;
