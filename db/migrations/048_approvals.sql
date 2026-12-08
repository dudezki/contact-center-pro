-- Approval workflow (docs/27-approvals.md). Per workspace, an administrator chooses which changes need approval
-- (approval_rules: an entity, an action and optionally one field) and who approves them (approval_flows: ordered
-- steps, each an approver group or one member, needing any one or all of them; the last step is the final approval).
-- A change that needs approval is held in approval_requests with the proposed payload and a snapshot of the values it
-- was based on, and is applied only when the final step approves it (server/approvals.ts).
--
-- 1. Groups, flows and their steps, rules: configuration, copied into demo workspaces.
-- 2. Requests, their copied steps, frozen approvers and decisions. One pending request per record: the partial
--    unique index is the record lock (any other write to the record is refused while it is pending).
-- 3. The notification bell gains approval_requested and approval_decided.
-- 4. create_demo_tenant copies the approval configuration (requests are not copied: their payloads may hold ids
--    the copy does not rewrite).
--
-- Additive and re-runnable: preview builds migrate the production database while production still runs the old code,
-- which neither reads nor writes the new tables.
BEGIN;

CREATE TABLE IF NOT EXISTS dashboard.approval_groups (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60 AND name = btrim(name)),
    description text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, created_by) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, updated_by) REFERENCES dashboard.memberships
);
CREATE UNIQUE INDEX IF NOT EXISTS approval_groups_name ON dashboard.approval_groups (tenant_id, lower(name));

CREATE TABLE IF NOT EXISTS dashboard.approval_group_members (
    tenant_id uuid NOT NULL,
    group_id uuid NOT NULL,
    user_id uuid NOT NULL,
    PRIMARY KEY (tenant_id, group_id, user_id),
    FOREIGN KEY (tenant_id, group_id) REFERENCES dashboard.approval_groups ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships
);

CREATE TABLE IF NOT EXISTS dashboard.approval_flows (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60 AND name = btrim(name)),
    is_default boolean NOT NULL DEFAULT false,
    -- The profile page (docs/27-approvals.md): what it is for, why it exists, when it applies, and who answers for it.
    description text NOT NULL DEFAULT '' CHECK (length(description) <= 600),
    reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 600),
    context text NOT NULL DEFAULT '' CHECK (length(context) <= 600),
    owner_id uuid,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, owner_id) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, created_by) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, updated_by) REFERENCES dashboard.memberships
);
CREATE UNIQUE INDEX IF NOT EXISTS approval_flows_name ON dashboard.approval_flows (tenant_id, lower(name));
-- At most one default flow per workspace.
CREATE UNIQUE INDEX IF NOT EXISTS approval_flows_default ON dashboard.approval_flows (tenant_id) WHERE is_default;

CREATE TABLE IF NOT EXISTS dashboard.approval_flow_steps (
    tenant_id uuid NOT NULL,
    flow_id uuid NOT NULL,
    position smallint NOT NULL CHECK (position BETWEEN 1 AND 10),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60 AND name = btrim(name)),
    approver_group_id uuid,
    approver_user_id uuid,
    mode text NOT NULL DEFAULT 'any' CHECK (mode IN ('any', 'all')),
    PRIMARY KEY (tenant_id, flow_id, position),
    FOREIGN KEY (tenant_id, flow_id) REFERENCES dashboard.approval_flows ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, approver_group_id) REFERENCES dashboard.approval_groups,
    FOREIGN KEY (tenant_id, approver_user_id) REFERENCES dashboard.memberships,
    CHECK ((approver_group_id IS NULL) <> (approver_user_id IS NULL))
);

-- The profile's own history ("Updates" on its page): one line per change, written by server/approvals.ts.
CREATE TABLE IF NOT EXISTS dashboard.approval_flow_events (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    flow_id uuid NOT NULL,
    actor_id uuid,
    summary text NOT NULL CHECK (length(summary) BETWEEN 1 AND 300),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, flow_id) REFERENCES dashboard.approval_flows ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, actor_id) REFERENCES dashboard.memberships
);
CREATE INDEX IF NOT EXISTS approval_flow_events_flow ON dashboard.approval_flow_events (tenant_id, flow_id, created_at DESC);

CREATE TABLE IF NOT EXISTS dashboard.approval_rules (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    entity text NOT NULL CHECK (entity ~ '^[a-z]+\.[a-z_]+$'),
    action text NOT NULL CHECK (action IN ('create', 'update', 'delete')),
    field text CHECK (field ~ '^[A-Za-z]{1,40}$'),
    -- Empty: the workspace's default flow at the time of the change.
    flow_id uuid,
    active boolean NOT NULL DEFAULT true,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, flow_id) REFERENCES dashboard.approval_flows,
    FOREIGN KEY (tenant_id, created_by) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, updated_by) REFERENCES dashboard.memberships,
    CHECK (field IS NULL OR action = 'update')
);
CREATE UNIQUE INDEX IF NOT EXISTS approval_rules_scope ON dashboard.approval_rules (tenant_id, entity, action, coalesce(field, ''));

CREATE TABLE IF NOT EXISTS dashboard.approval_requests (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    entity text NOT NULL CHECK (entity ~ '^[a-z]+\.[a-z_]+$'),
    action text NOT NULL CHECK (action IN ('create', 'update', 'delete')),
    -- The record a change applies to (none for a create), and the kind of record it locks: two entities can share
    -- one record, such as a campaign and its setup.
    record_kind text CHECK (record_kind ~ '^[a-z_]{1,40}$'),
    record_id uuid,
    record_label text NOT NULL DEFAULT '' CHECK (length(record_label) <= 160),
    fields text[] NOT NULL DEFAULT '{}',
    payload jsonb NOT NULL CHECK (octet_length(payload::text) <= 262144),
    snapshot jsonb NOT NULL DEFAULT '{}' CHECK (octet_length(snapshot::text) <= 262144),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'stale', 'failed')),
    current_step smallint NOT NULL DEFAULT 1,
    step_count smallint NOT NULL CHECK (step_count BETWEEN 1 AND 30),
    requested_by uuid NOT NULL,
    requested_at timestamptz NOT NULL DEFAULT now(),
    decided_by uuid,
    decided_at timestamptz,
    reason text CHECK (length(reason) <= 500),
    result_id uuid,
    error_code text CHECK (length(error_code) <= 60),
    correlation_id uuid,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, requested_by) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, decided_by) REFERENCES dashboard.memberships,
    CHECK ((record_kind IS NULL) = (record_id IS NULL)),
    CHECK ((status = 'pending') = (decided_at IS NULL))
);
-- The record lock: one pending request per record.
CREATE UNIQUE INDEX IF NOT EXISTS approval_requests_lock ON dashboard.approval_requests (tenant_id, record_kind, record_id)
    WHERE status = 'pending' AND record_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS approval_requests_requester ON dashboard.approval_requests (tenant_id, requested_by, requested_at DESC);
CREATE INDEX IF NOT EXISTS approval_requests_status ON dashboard.approval_requests (tenant_id, status, requested_at DESC);

-- The flow's steps as they were when the request was made, so a later edit to the flow changes no open request.
CREATE TABLE IF NOT EXISTS dashboard.approval_request_steps (
    tenant_id uuid NOT NULL,
    request_id uuid NOT NULL,
    position smallint NOT NULL CHECK (position BETWEEN 1 AND 30),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
    mode text NOT NULL CHECK (mode IN ('any', 'all')),
    -- The profile the step came from (none for the built-in admins step), for the profile page's requests and summary.
    flow_id uuid,
    status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'active', 'approved', 'rejected')),
    PRIMARY KEY (tenant_id, request_id, position),
    FOREIGN KEY (tenant_id, request_id) REFERENCES dashboard.approval_requests ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, flow_id) REFERENCES dashboard.approval_flows ON DELETE SET NULL (flow_id)
);
CREATE INDEX IF NOT EXISTS approval_request_steps_flow ON dashboard.approval_request_steps (tenant_id, flow_id) WHERE flow_id IS NOT NULL;

-- Who may decide each step, resolved when the request was made (never the requester).
CREATE TABLE IF NOT EXISTS dashboard.approval_request_approvers (
    tenant_id uuid NOT NULL,
    request_id uuid NOT NULL,
    position smallint NOT NULL,
    user_id uuid NOT NULL,
    PRIMARY KEY (tenant_id, request_id, position, user_id),
    FOREIGN KEY (tenant_id, request_id, position) REFERENCES dashboard.approval_request_steps ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships
);
CREATE INDEX IF NOT EXISTS approval_request_approvers_user ON dashboard.approval_request_approvers (tenant_id, user_id);

CREATE TABLE IF NOT EXISTS dashboard.approval_decisions (
    tenant_id uuid NOT NULL,
    request_id uuid NOT NULL,
    position smallint NOT NULL,
    user_id uuid NOT NULL,
    decision text NOT NULL CHECK (decision IN ('approve', 'reject')),
    reason text CHECK (length(reason) <= 500),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, request_id, position, user_id),
    FOREIGN KEY (tenant_id, request_id, position, user_id) REFERENCES dashboard.approval_request_approvers ON DELETE CASCADE,
    CHECK (decision = 'approve' OR length(btrim(reason)) > 0)
);

DO $$
DECLARE
  item text;
BEGIN
  FOREACH item IN ARRAY ARRAY['approval_groups', 'approval_group_members', 'approval_flows', 'approval_flow_steps', 'approval_flow_events',
                              'approval_rules', 'approval_requests', 'approval_request_steps', 'approval_request_approvers', 'approval_decisions'] LOOP
    EXECUTE format('ALTER TABLE dashboard.%I ENABLE ROW LEVEL SECURITY', item);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'dashboard' AND tablename = item AND policyname = item || '_scope') THEN
      EXECUTE format('CREATE POLICY %I ON dashboard.%I TO dashboard_tenant
        USING (tenant_id = nullif(current_setting(''dashboard.tenant_id'', true), '''')::uuid)
        WITH CHECK (tenant_id = nullif(current_setting(''dashboard.tenant_id'', true), '''')::uuid)', item || '_scope', item);
    END IF;
    EXECUTE format('REVOKE ALL ON dashboard.%I FROM dashboard_control', item);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.approval_groups, dashboard.approval_group_members, dashboard.approval_flows,
  dashboard.approval_flow_steps, dashboard.approval_rules TO dashboard_tenant;
GRANT SELECT, INSERT ON dashboard.approval_flow_events TO dashboard_tenant;
-- Requests are never deleted by the app: they are the record of what was asked and decided.
GRANT SELECT, INSERT, UPDATE ON dashboard.approval_requests, dashboard.approval_request_steps TO dashboard_tenant;
GRANT SELECT, INSERT ON dashboard.approval_request_approvers, dashboard.approval_decisions TO dashboard_tenant;

ALTER TABLE dashboard.notifications DROP CONSTRAINT IF EXISTS notifications_kind_check;
ALTER TABLE dashboard.notifications ADD CONSTRAINT notifications_kind_check
    CHECK (kind IN ('export_ready', 'conversation_assigned', 'scorecard', 'campaign_assigned', 'call_barged', 'direct_message',
                    'approval_requested', 'approval_decided'));

-- The demo copy (migration 047) also copies the approval configuration, after its parents. Same body otherwise.
CREATE OR REPLACE FUNCTION dashboard.create_demo_tenant(p_request uuid, p_salt text, p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
DECLARE
  tables text[] := ARRAY['subscriptions', 'memberships', 'agent_states', 'teams', 'team_members', 'queues', 'ai_agents',
    'people', 'prospect_lists', 'prospect_list_members', 'industries', 'companies', 'company_contacts', 'company_field_changes',
    'ai_layer_agents', 'ai_layer_agent_avatars', 'ai_layer_settings', 'campaigns', 'campaign_agents', 'campaign_teams',
    'campaign_setups', 'campaign_documents', 'calls', 'call_recordings', 'conversations', 'evaluations', 'evaluation_clips',
    'customer_ratings', 'campaign_contacts', 'leads', 'lead_stage_events', 'contact_notes', 'contact_field_changes',
    'hr_employees', 'hr_shifts', 'hr_notes', 'hr_field_changes', 'finance_settings', 'finance_point_rules',
    'incentive_quotes', 'dialer_settings', 'dialer_rates', 'dialer_accounts', 'dialer_calls', 'dialer_ledger',
    'approval_groups', 'approval_group_members', 'approval_flows', 'approval_flow_steps', 'approval_flow_events', 'approval_rules'];
  -- Columns cleared in the copy: links to the owner's Vapi account.
  cleared text[] := ARRAY['ai_layer_agents.vapi_assistant_id', 'ai_layer_agents.vapi_assistant_name'];
  -- Columns that must point at a copied row or be empty: a person record outside the copy holds a real email.
  must_map text[] := ARRAY['hr_employees.person_id'];
  req dashboard.demo_requests%ROWTYPE;
  src uuid;
  dst uuid;
  member record;
  person uuid;
  account uuid;
  logins jsonb := '[]'::jsonb;
  t text;
  cols text;
  exprs text;
BEGIN
  SELECT * INTO req FROM dashboard.demo_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND OR req.status <> 'pending' THEN RAISE EXCEPTION 'demo_request_not_pending'; END IF;
  SELECT id INTO src FROM dashboard.tenants WHERE slug = 'northstar';
  IF src IS NULL THEN RAISE EXCEPTION 'demo_source_missing'; END IF;

  INSERT INTO dashboard.tenants (slug, display_name, status) VALUES ('demo-' || req.suffix, 'Demo Company', 'operational')
    RETURNING id INTO dst;
  -- New tenants get the standard industry list (trigger); the copy brings Northstar's instead.
  DELETE FROM dashboard.industries WHERE tenant_id = dst;

  DROP TABLE IF EXISTS pg_temp.demo_map;
  CREATE TEMP TABLE demo_map (old uuid PRIMARY KEY, new uuid NOT NULL) ON COMMIT DROP;
  INSERT INTO pg_temp.demo_map VALUES (src, dst);

  FOR member IN
    SELECT u.id, u.subject, u.person_id, m.role, p.full_name, p.first_name, p.last_name, p.avatar_url,
           EXISTS (SELECT FROM dashboard.demo_credentials c WHERE c.user_id = u.id) AS signs_in
    FROM dashboard.memberships m JOIN dashboard.users u ON u.id = m.user_id
    LEFT JOIN dashboard.persons p ON p.id = u.person_id
    WHERE m.tenant_id = src AND u.issuer = 'local-synthetic'
    ORDER BY u.subject
  LOOP
    INSERT INTO dashboard.persons (full_name, first_name, last_name, avatar_url)
      VALUES (member.full_name, member.first_name, member.last_name, member.avatar_url) RETURNING id INTO person;
    INSERT INTO dashboard.users (issuer, subject, person_id)
      VALUES ('local-synthetic', left(member.subject, 40) || '-' || req.suffix, person) RETURNING id INTO account;
    INSERT INTO pg_temp.demo_map VALUES (member.id, account);
    IF member.person_id IS NOT NULL THEN INSERT INTO pg_temp.demo_map VALUES (member.person_id, person) ON CONFLICT DO NOTHING; END IF;
    INSERT INTO dashboard.demo_accounts (user_id, request_id, expires_at) VALUES (account, req.id, req.expires_at);
    IF member.signs_in THEN
      INSERT INTO dashboard.demo_credentials VALUES (account, p_salt, p_hash);
      logins := logins || jsonb_build_object('user', left(member.subject, 40) || '-' || req.suffix, 'role', member.role);
    END IF;
  END LOOP;

  -- New ids for every copied row that has one, so links between copied rows can be rewritten.
  FOREACH t IN ARRAY tables LOOP
    IF EXISTS (SELECT FROM pg_attribute WHERE attrelid = format('dashboard.%I', t)::regclass AND attname = 'id'
               AND atttypid = 'uuid'::regtype AND NOT attisdropped) THEN
      EXECUTE format('INSERT INTO pg_temp.demo_map SELECT id, gen_random_uuid() FROM dashboard.%I WHERE tenant_id = $1 ON CONFLICT DO NOTHING', t)
        USING src;
    END IF;
  END LOOP;

  -- Each table in one statement: every uuid goes through the map (tenant, users, rows), everything else as is.
  -- Generated and identity columns are left to their defaults.
  FOREACH t IN ARRAY tables LOOP
    SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum),
           string_agg(CASE
             WHEN t || '.' || a.attname = ANY (cleared) THEN 'NULL'
             WHEN t || '.' || a.attname = ANY (must_map) THEN format('(SELECT m.new FROM pg_temp.demo_map m WHERE m.old = s.%I)', a.attname)
             WHEN a.atttypid = 'uuid'::regtype THEN format('coalesce((SELECT m.new FROM pg_temp.demo_map m WHERE m.old = s.%1$I), s.%1$I)', a.attname)
             ELSE format('s.%I', a.attname) END, ', ' ORDER BY a.attnum)
      INTO cols, exprs
      FROM pg_attribute a
      WHERE a.attrelid = format('dashboard.%I', t)::regclass AND a.attnum > 0 AND NOT a.attisdropped
        AND a.attgenerated = '' AND a.attidentity = '';
    EXECUTE format('INSERT INTO dashboard.%I (%s) SELECT %s FROM dashboard.%I s WHERE s.tenant_id = $1', t, cols, exprs, t) USING src;
  END LOOP;

  UPDATE dashboard.demo_requests SET status = 'active', tenant_id = dst WHERE id = req.id;
  RETURN jsonb_build_object('tenant', dst, 'logins', logins);
END $$;

REVOKE ALL ON FUNCTION dashboard.create_demo_tenant(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dashboard.create_demo_tenant(uuid, text, text) TO dashboard_control;

COMMIT;
