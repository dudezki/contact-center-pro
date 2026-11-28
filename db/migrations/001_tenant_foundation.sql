BEGIN;

CREATE ROLE dashboard_tenant NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE SCHEMA dashboard;
REVOKE ALL ON SCHEMA dashboard FROM PUBLIC;
GRANT USAGE ON SCHEMA dashboard TO dashboard_tenant;

CREATE TABLE dashboard.users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    issuer text NOT NULL,
    subject text NOT NULL,
    UNIQUE (issuer, subject)
);

CREATE TABLE dashboard.platform_grants (
    user_id uuid NOT NULL REFERENCES dashboard.users,
    role text NOT NULL CHECK (role IN ('provisioner', 'subscription_admin', 'platform_admin')),
    active boolean NOT NULL DEFAULT true,
    PRIMARY KEY (user_id, role)
);

CREATE TABLE dashboard.tenants (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    slug text NOT NULL UNIQUE,
    display_name text NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'operational'))
);

CREATE TABLE dashboard.memberships (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    user_id uuid NOT NULL REFERENCES dashboard.users,
    role text NOT NULL CHECK (role IN ('admin', 'supervisor', 'agent', 'viewer')),
    active boolean NOT NULL DEFAULT true,
    PRIMARY KEY (tenant_id, user_id)
);

CREATE TABLE dashboard.queues (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    name text NOT NULL,
    PRIMARY KEY (tenant_id, id)
);

CREATE TABLE dashboard.conversations (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    queue_id uuid NOT NULL,
    assigned_user_id uuid,
    status text NOT NULL CHECK (status IN ('open', 'pending', 'closed')),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, queue_id) REFERENCES dashboard.queues,
    FOREIGN KEY (tenant_id, assigned_user_id) REFERENCES dashboard.memberships
);

ALTER TABLE dashboard.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.queues ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.conversations ENABLE ROW LEVEL SECURITY;

CREATE POLICY membership_scope ON dashboard.memberships TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
CREATE POLICY queue_scope ON dashboard.queues TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
CREATE POLICY conversation_scope ON dashboard.conversations TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);

GRANT SELECT ON dashboard.memberships, dashboard.queues, dashboard.conversations TO dashboard_tenant;
GRANT UPDATE (status, assigned_user_id) ON dashboard.conversations TO dashboard_tenant;

COMMIT;
