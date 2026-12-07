-- Requested demos on the hosted site (DEMO_SITE_MODE=demo, docs/26-demo-requests.md).
--
-- A visitor asks for a demo with their name, email and reason. The server copies the Northstar workspace into a
-- private "Demo Company" workspace with a login for every Northstar role, emails the logins, and removes the
-- workspace and its logins two hours later.
--
-- Additive and re-runnable: preview builds migrate the shared production database while production still runs
-- the previous code, so nothing here is dropped, renamed or made NOT NULL on an existing table.
--
-- The tables are platform-plane, like users and sessions: no tenant_id, granted only to dashboard_control, never
-- to dashboard_tenant (db/tests/demo_isolation.sql checks this). The copy and the clean-up need to read one tenant
-- and write another, which row security forbids the runtime roles, so they are SECURITY DEFINER functions with a
-- fixed source (the 'northstar' workspace), a fixed list of tables and a fixed search path. The runtime can call
-- them; it cannot choose what they copy or delete.
BEGIN;

CREATE TABLE IF NOT EXISTS dashboard.demo_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    full_name text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 80),
    email text NOT NULL CHECK (length(email) BETWEEN 3 AND 254 AND email = lower(email)),
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
    -- Short random text that makes this demo's sign-in names unique: ns-admin-k7q2.
    suffix text NOT NULL UNIQUE CHECK (suffix ~ '^[a-z0-9]{4,8}$'),
    -- No foreign key: the workspace is deleted when the demo ends, and the request stays as the record of it.
    tenant_id uuid,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'ended', 'failed')),
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    ended_at timestamptz
);
CREATE INDEX IF NOT EXISTS demo_requests_live ON dashboard.demo_requests (expires_at) WHERE status IN ('pending', 'active');

-- The users a demo created. Sign-in in demo mode accepts a synthetic user only while it has a row here that has
-- not expired (server/auth.ts), so the seeded accounts and their shared password stop working on the public site.
CREATE TABLE IF NOT EXISTS dashboard.demo_accounts (
    user_id uuid PRIMARY KEY REFERENCES dashboard.users ON DELETE CASCADE,
    request_id uuid NOT NULL REFERENCES dashboard.demo_requests,
    expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS demo_accounts_request ON dashboard.demo_accounts (request_id);

-- Copies Northstar into a new workspace for one pending request, creates its users (one per Northstar member,
-- named <subject>-<suffix>), gives the ones that sign in on Northstar the given password, and returns
-- { tenant, logins: [{ user, role }] }.
--
-- What is copied is an allow-list, in foreign-key order. Left out on purpose: integration and telephony secrets
-- and numbers, voice settings (worker secret, Vapi bridge), enrichment keys, assistant chats and files, direct
-- messages, notifications, exports, audit and run history. People's emails and phone numbers are not copied to
-- the new users' person records. A table added later is not copied until it is added here.
CREATE OR REPLACE FUNCTION dashboard.create_demo_tenant(p_request uuid, p_salt text, p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
DECLARE
  tables text[] := ARRAY['subscriptions', 'memberships', 'agent_states', 'teams', 'team_members', 'queues', 'ai_agents',
    'people', 'prospect_lists', 'prospect_list_members', 'industries', 'companies', 'company_contacts', 'company_field_changes',
    'ai_layer_agents', 'ai_layer_agent_avatars', 'ai_layer_settings', 'campaigns', 'campaign_agents', 'campaign_teams',
    'campaign_setups', 'campaign_documents', 'calls', 'call_recordings', 'conversations', 'evaluations', 'evaluation_clips',
    'customer_ratings', 'campaign_contacts', 'leads', 'lead_stage_events', 'contact_notes', 'contact_field_changes',
    'hr_employees', 'hr_shifts', 'hr_notes', 'hr_field_changes', 'finance_settings', 'finance_point_rules',
    'incentive_quotes', 'dialer_settings', 'dialer_rates', 'dialer_accounts', 'dialer_calls', 'dialer_ledger'];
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

-- Removes a demo: every row of its workspace, its users and their sessions, then the workspace.
-- Rows are deleted table by table in as many passes as the foreign keys need, so tables added later (and rows the
-- visitors created) go too. Only a workspace recorded on a demo request can be removed this way.
CREATE OR REPLACE FUNCTION dashboard.end_demo(p_request uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
DECLARE
  req dashboard.demo_requests%ROWTYPE;
  demo_users uuid[];
  demo_people uuid[];
  remaining int;
  pass int := 0;
  t text;
BEGIN
  SELECT * INTO req FROM dashboard.demo_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND OR req.status = 'ended' THEN RETURN; END IF;
  SELECT coalesce(array_agg(d.user_id), '{}'), coalesce(array_agg(u.person_id) FILTER (WHERE u.person_id IS NOT NULL), '{}')
    INTO demo_users, demo_people FROM dashboard.demo_accounts d JOIN dashboard.users u ON u.id = d.user_id WHERE d.request_id = req.id;
  DELETE FROM dashboard.sessions WHERE user_id = ANY (demo_users);
  DELETE FROM dashboard.demo_credentials WHERE user_id = ANY (demo_users);
  DELETE FROM dashboard.audit WHERE actor_id = ANY (demo_users);
  DELETE FROM dashboard.policy_changes WHERE user_id = ANY (demo_users);
  -- Only the workspace this request's copy created: its address is demo-<suffix>, which no other workspace has.
  IF req.tenant_id IS NOT NULL AND EXISTS (SELECT FROM dashboard.tenants WHERE id = req.tenant_id AND slug = 'demo-' || req.suffix) THEN
    LOOP
      remaining := 0;
      pass := pass + 1;
      FOR t IN SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id'
               WHERE c.relnamespace = 'dashboard'::regnamespace AND c.relkind = 'r' AND c.relname NOT IN ('tenants', 'demo_requests') LOOP
        BEGIN
          EXECUTE format('DELETE FROM dashboard.%I WHERE tenant_id = $1', t) USING req.tenant_id;
        EXCEPTION WHEN foreign_key_violation THEN
          remaining := remaining + 1;
        END;
      END LOOP;
      EXIT WHEN remaining = 0;
      IF pass >= 20 THEN RAISE EXCEPTION 'demo_cleanup_stuck'; END IF;
    END LOOP;
    DELETE FROM dashboard.tenants WHERE id = req.tenant_id;
  END IF;
  DELETE FROM dashboard.demo_accounts WHERE request_id = req.id;
  DELETE FROM dashboard.users WHERE id = ANY (demo_users);
  DELETE FROM dashboard.persons WHERE id = ANY (demo_people);
  UPDATE dashboard.demo_requests SET status = 'ended', ended_at = now() WHERE id = req.id;
END $$;

REVOKE ALL ON FUNCTION dashboard.create_demo_tenant(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION dashboard.end_demo(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dashboard.create_demo_tenant(uuid, text, text), dashboard.end_demo(uuid) TO dashboard_control;
-- No UPDATE or DELETE: only the functions change a request, so the runtime cannot point one at another workspace.
GRANT SELECT, INSERT ON dashboard.demo_requests TO dashboard_control;
GRANT SELECT ON dashboard.demo_accounts TO dashboard_control;

COMMIT;
