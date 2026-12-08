-- HR attendance, rosters, night differential and pay summaries (docs/28-attendance-payroll.md).
-- Adds the workspace's HR rules, shift templates, overnight shifts, the daily time record (DTR) with corrections,
-- overtime approvals, leave requests, pay rates, locked pay periods and their timesheet snapshots.
-- Re-runnable and additive: preview builds migrate the shared database while production runs older code, which
-- never writes the new columns and still validates ends > starts itself.
BEGIN;

-- One row per workspace; a workspace without one uses the defaults below (Philippine Labor Code values).
CREATE TABLE IF NOT EXISTS dashboard.hr_settings (
    tenant_id uuid PRIMARY KEY REFERENCES dashboard.tenants,
    timezone text NOT NULL DEFAULT 'Asia/Manila' CHECK (length(timezone) BETWEEN 1 AND 64),
    grace_minutes integer NOT NULL DEFAULT 5 CHECK (grace_minutes BETWEEN 0 AND 60),
    ot_minimum_minutes integer NOT NULL DEFAULT 30 CHECK (ot_minimum_minutes BETWEEN 0 AND 240),
    night_start time NOT NULL DEFAULT '22:00',
    night_end time NOT NULL DEFAULT '06:00',
    night_rate numeric(5,4) NOT NULL DEFAULT 0.10 CHECK (night_rate BETWEEN 0 AND 2),
    ot_rate numeric(5,4) NOT NULL DEFAULT 0.25 CHECK (ot_rate BETWEEN 0 AND 3),
    rest_day_rate numeric(5,4) NOT NULL DEFAULT 0.30 CHECK (rest_day_rate BETWEEN 0 AND 3),
    nd_on_ot boolean NOT NULL DEFAULT true,
    ot_requires_approval boolean NOT NULL DEFAULT true,
    pay_frequency text NOT NULL DEFAULT 'semi_monthly' CHECK (pay_frequency IN ('weekly', 'biweekly', 'semi_monthly', 'monthly')),
    -- First day of a weekly or biweekly period; ignored by the other frequencies.
    period_anchor date NOT NULL DEFAULT '2026-01-05',
    pay_mode text NOT NULL DEFAULT 'hours' CHECK (pay_mode IN ('hours', 'amounts')),
    currency text NOT NULL DEFAULT 'PHP' CHECK (currency ~ '^[A-Z]{3}$'),
    -- Paid leave days a year per leave type, e.g. {"vacation": 5, "sick": 5}.
    leave_allowances jsonb NOT NULL DEFAULT '{"vacation": 5, "sick": 5, "emergency": 3}' CHECK (jsonb_typeof(leave_allowances) = 'object'),
    updated_by uuid REFERENCES dashboard.users,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (night_start <> night_end)
);

-- Reusable shifts. ends <= starts means the shift ends the next day (overnight).
CREATE TABLE IF NOT EXISTS dashboard.hr_shift_templates (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 40),
    starts time NOT NULL,
    ends time NOT NULL,
    break_minutes integer NOT NULL DEFAULT 60 CHECK (break_minutes BETWEEN 0 AND 180),
    active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CHECK (ends <> starts)
);
CREATE UNIQUE INDEX IF NOT EXISTS hr_shift_templates_name ON dashboard.hr_shift_templates (tenant_id, lower(name));

-- Leave requests. Approval adds leave blocks to the schedule (hr_shifts.leave_id).
CREATE TABLE IF NOT EXISTS dashboard.hr_leave_requests (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    type text NOT NULL CHECK (type IN ('vacation', 'sick', 'emergency', 'unpaid')),
    starts date NOT NULL,
    ends date NOT NULL,
    days integer NOT NULL CHECK (days BETWEEN 1 AND 60),
    paid boolean NOT NULL,
    reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
    requested_by uuid NOT NULL REFERENCES dashboard.users,
    decided_by uuid REFERENCES dashboard.users,
    decided_at timestamptz,
    decision_note text NOT NULL DEFAULT '' CHECK (length(decision_note) <= 500),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships,
    CHECK (ends >= starts AND ends - starts < 60)
);
CREATE INDEX IF NOT EXISTS hr_leave_requests_user ON dashboard.hr_leave_requests (tenant_id, user_id, starts);

-- Shifts: overnight blocks, the unpaid break they include, and where they came from.
ALTER TABLE dashboard.hr_shifts ADD COLUMN IF NOT EXISTS template_id uuid;
ALTER TABLE dashboard.hr_shifts ADD COLUMN IF NOT EXISTS break_minutes integer NOT NULL DEFAULT 0;
ALTER TABLE dashboard.hr_shifts ADD COLUMN IF NOT EXISTS leave_id uuid;
DO $$
DECLARE item record;
BEGIN
  -- The original CHECK (ends > starts) ruled out shifts that cross midnight.
  FOR item IN SELECT conname FROM pg_constraint WHERE conrelid = 'dashboard.hr_shifts'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) ~ 'ends > starts' LOOP
    EXECUTE format('ALTER TABLE dashboard.hr_shifts DROP CONSTRAINT %I', item.conname);
  END LOOP;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'dashboard.hr_shifts'::regclass AND conname = 'hr_shifts_span') THEN
    ALTER TABLE dashboard.hr_shifts ADD CONSTRAINT hr_shifts_span CHECK (ends <> starts);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'dashboard.hr_shifts'::regclass AND conname = 'hr_shifts_break') THEN
    ALTER TABLE dashboard.hr_shifts ADD CONSTRAINT hr_shifts_break CHECK (break_minutes BETWEEN 0 AND 180);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'dashboard.hr_shifts'::regclass AND conname = 'hr_shifts_template') THEN
    ALTER TABLE dashboard.hr_shifts ADD CONSTRAINT hr_shifts_template FOREIGN KEY (tenant_id, template_id)
      REFERENCES dashboard.hr_shift_templates ON DELETE SET NULL (template_id);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'dashboard.hr_shifts'::regclass AND conname = 'hr_shifts_leave') THEN
    ALTER TABLE dashboard.hr_shifts ADD CONSTRAINT hr_shifts_leave FOREIGN KEY (tenant_id, leave_id)
      REFERENCES dashboard.hr_leave_requests ON DELETE SET NULL (leave_id);
  END IF;
END $$;

-- The daily time record: clocked work and breaks. work_date is the shift date the entry counts toward (an
-- overnight shift's hours after midnight still belong to the day it started).
CREATE TABLE IF NOT EXISTS dashboard.hr_time_entries (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('work', 'break')),
    started_at timestamptz NOT NULL,
    ended_at timestamptz,
    work_date date NOT NULL,
    shift_id uuid,
    source text NOT NULL DEFAULT 'clock' CHECK (source IN ('clock', 'hr', 'correction')),
    created_by uuid NOT NULL REFERENCES dashboard.users,
    edited_by uuid REFERENCES dashboard.users,
    edited_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, shift_id) REFERENCES dashboard.hr_shifts ON DELETE SET NULL (shift_id),
    CHECK (ended_at IS NULL OR ended_at > started_at),
    CHECK (ended_at IS NULL OR ended_at - started_at <= interval '24 hours')
);
CREATE INDEX IF NOT EXISTS hr_time_entries_day ON dashboard.hr_time_entries (tenant_id, work_date, user_id);
-- One open work entry and one open break per person.
CREATE UNIQUE INDEX IF NOT EXISTS hr_time_entries_open ON dashboard.hr_time_entries (tenant_id, user_id, kind) WHERE ended_at IS NULL;

-- Requested changes to a DTR; approving one applies it.
CREATE TABLE IF NOT EXISTS dashboard.hr_dtr_corrections (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    work_date date NOT NULL,
    entry_id uuid,
    action text NOT NULL CHECK (action IN ('add', 'change', 'remove')),
    kind text NOT NULL DEFAULT 'work' CHECK (kind IN ('work', 'break')),
    started_at timestamptz,
    ended_at timestamptz,
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    requested_by uuid NOT NULL REFERENCES dashboard.users,
    decided_by uuid REFERENCES dashboard.users,
    decided_at timestamptz,
    decision_note text NOT NULL DEFAULT '' CHECK (length(decision_note) <= 500),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, entry_id) REFERENCES dashboard.hr_time_entries ON DELETE SET NULL (entry_id),
    CHECK (action = 'remove' OR (started_at IS NOT NULL AND ended_at IS NOT NULL AND ended_at > started_at))
);
CREATE INDEX IF NOT EXISTS hr_dtr_corrections_pending ON dashboard.hr_dtr_corrections (tenant_id, status, work_date);

-- Overtime decisions per person and date (minutes outside their shift, or on a rest day).
CREATE TABLE IF NOT EXISTS dashboard.hr_overtime_approvals (
    tenant_id uuid NOT NULL,
    user_id uuid NOT NULL,
    work_date date NOT NULL,
    minutes integer NOT NULL CHECK (minutes BETWEEN 0 AND 1440),
    status text NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'rejected')),
    decided_by uuid NOT NULL REFERENCES dashboard.users,
    decided_at timestamptz NOT NULL DEFAULT now(),
    note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
    PRIMARY KEY (tenant_id, user_id, work_date),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships
);

-- Hourly rates, effective from a date. Only payroll reads them.
CREATE TABLE IF NOT EXISTS dashboard.hr_pay_rates (
    tenant_id uuid NOT NULL,
    user_id uuid NOT NULL,
    effective_from date NOT NULL,
    hourly_rate numeric(12,2) NOT NULL CHECK (hourly_rate BETWEEN 0 AND 1000000),
    set_by uuid NOT NULL REFERENCES dashboard.users,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, user_id, effective_from),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships
);

-- Locked pay periods. Open periods are not stored: they follow the frequency after the last locked one.
CREATE TABLE IF NOT EXISTS dashboard.hr_pay_periods (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    starts date NOT NULL,
    ends date NOT NULL,
    pay_mode text NOT NULL CHECK (pay_mode IN ('hours', 'amounts')),
    currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    locked_by uuid NOT NULL REFERENCES dashboard.users,
    locked_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    CHECK (ends >= starts AND ends - starts <= 31)
);
CREATE UNIQUE INDEX IF NOT EXISTS hr_pay_periods_start ON dashboard.hr_pay_periods (tenant_id, starts);

-- One employee's totals for a locked period, frozen so later rule or rate changes never change them.
CREATE TABLE IF NOT EXISTS dashboard.hr_timesheets (
    tenant_id uuid NOT NULL,
    period_id uuid NOT NULL,
    user_id uuid NOT NULL,
    totals jsonb NOT NULL,
    amounts jsonb,
    hourly_rate numeric(12,2),
    PRIMARY KEY (tenant_id, period_id, user_id),
    FOREIGN KEY (tenant_id, period_id) REFERENCES dashboard.hr_pay_periods ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships
);

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['hr_settings', 'hr_shift_templates', 'hr_leave_requests', 'hr_time_entries', 'hr_dtr_corrections',
      'hr_overtime_approvals', 'hr_pay_rates', 'hr_pay_periods', 'hr_timesheets'] LOOP
    EXECUTE format('ALTER TABLE dashboard.%I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('DROP POLICY IF EXISTS %I ON dashboard.%I', name || '_scope', name);
    EXECUTE format($p$CREATE POLICY %I ON dashboard.%I TO dashboard_tenant
        USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
        WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)$p$, name || '_scope', name);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON dashboard.hr_settings TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE ON dashboard.hr_shift_templates TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE ON dashboard.hr_leave_requests TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.hr_time_entries TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE ON dashboard.hr_dtr_corrections TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.hr_overtime_approvals TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE ON dashboard.hr_pay_rates TO dashboard_tenant;
GRANT SELECT, INSERT, DELETE ON dashboard.hr_pay_periods TO dashboard_tenant;
GRANT SELECT, INSERT, DELETE ON dashboard.hr_timesheets TO dashboard_tenant;
-- A roster replaces leave blocks and links shifts to their template.
GRANT UPDATE ON dashboard.hr_shifts TO dashboard_tenant;

-- Demo copies (migration 047) now include the HR tables above. Same function, longer allow-list; shift templates
-- and leave requests come before hr_shifts, which points at them.
CREATE OR REPLACE FUNCTION dashboard.create_demo_tenant(p_request uuid, p_salt text, p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
DECLARE
  tables text[] := ARRAY['subscriptions', 'memberships', 'agent_states', 'teams', 'team_members', 'queues', 'ai_agents',
    'people', 'prospect_lists', 'prospect_list_members', 'industries', 'companies', 'company_contacts', 'company_field_changes',
    'ai_layer_agents', 'ai_layer_agent_avatars', 'ai_layer_settings', 'campaigns', 'campaign_agents', 'campaign_teams',
    'campaign_setups', 'campaign_documents', 'calls', 'call_recordings', 'conversations', 'evaluations', 'evaluation_clips',
    'customer_ratings', 'campaign_contacts', 'leads', 'lead_stage_events', 'contact_notes', 'contact_field_changes',
    'hr_employees', 'hr_settings', 'hr_shift_templates', 'hr_leave_requests', 'hr_shifts', 'hr_notes',
    'hr_field_changes', 'hr_time_entries', 'hr_dtr_corrections', 'hr_overtime_approvals', 'hr_pay_rates', 'hr_pay_periods',
    'hr_timesheets', 'finance_settings', 'finance_point_rules',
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
