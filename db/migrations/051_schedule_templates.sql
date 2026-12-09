-- Schedule templates (docs/28-attendance-payroll.md, "Schedule templates"). HR keeps a template once (hours, work
-- days, break and its own late and absent policy), assigns it to a person or a team from a date, and overrides a
-- single day when needed. Nobody's days are written out one by one: dashboard.hr_schedule() works out each person's
-- schedule for each day from, in order, a day override, a block placed on the weekly schedule (hr_shifts), and the
-- template assigned to the person, else to one of their teams. Approved leave stays in hr_shifts as before.
-- Re-runnable and additive: preview builds migrate the shared database while production runs older code, which
-- inserts templates with name and times only; the trigger below fills in the code for those rows.
BEGIN;

-- Template codes: 001-HR080017000-00 = sequence, department code, start, end, next-day flag (0 ends the same day,
-- 1 the next), variant. HR picks the department and the variant; the rest comes from the template.
ALTER TABLE dashboard.hr_shift_templates ADD COLUMN IF NOT EXISTS seq integer;
ALTER TABLE dashboard.hr_shift_templates ADD COLUMN IF NOT EXISTS dept_code text NOT NULL DEFAULT 'GEN';
ALTER TABLE dashboard.hr_shift_templates ADD COLUMN IF NOT EXISTS variant integer NOT NULL DEFAULT 0;
ALTER TABLE dashboard.hr_shift_templates ADD COLUMN IF NOT EXISTS code text;
-- ISO weekdays the template works: 1 = Monday ... 7 = Sunday.
ALTER TABLE dashboard.hr_shift_templates ADD COLUMN IF NOT EXISTS weekdays smallint[] NOT NULL DEFAULT '{1,2,3,4,5}';
-- Late after this many minutes past the start (the grace period); absent with no clock-in this long after the start.
ALTER TABLE dashboard.hr_shift_templates ADD COLUMN IF NOT EXISTS grace_minutes integer NOT NULL DEFAULT 5;
ALTER TABLE dashboard.hr_shift_templates ADD COLUMN IF NOT EXISTS absent_after_minutes integer NOT NULL DEFAULT 240;
ALTER TABLE dashboard.hr_shift_templates ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES dashboard.users;
ALTER TABLE dashboard.hr_shift_templates ADD COLUMN IF NOT EXISTS updated_by uuid REFERENCES dashboard.users;
ALTER TABLE dashboard.hr_shift_templates ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE OR REPLACE FUNCTION dashboard.hr_template_code() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, dashboard AS $$
BEGIN
  IF NEW.seq IS NULL THEN
    SELECT coalesce(max(seq), 0) + 1 INTO NEW.seq FROM dashboard.hr_shift_templates WHERE tenant_id = NEW.tenant_id;
  END IF;
  NEW.code := lpad(NEW.seq::text, 3, '0') || '-' || NEW.dept_code || to_char(NEW.starts, 'HH24MI') || to_char(NEW.ends, 'HH24MI')
    || CASE WHEN NEW.ends <= NEW.starts THEN '1' ELSE '0' END || '-' || lpad(NEW.variant::text, 2, '0');
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS hr_shift_templates_code ON dashboard.hr_shift_templates;
CREATE TRIGGER hr_shift_templates_code BEFORE INSERT OR UPDATE ON dashboard.hr_shift_templates
  FOR EACH ROW EXECUTE FUNCTION dashboard.hr_template_code();

-- Existing templates: numbered in the order they were made, policy from the workspace's grace period.
UPDATE dashboard.hr_shift_templates t SET seq = n.seq,
    grace_minutes = coalesce((SELECT s.grace_minutes FROM dashboard.hr_settings s WHERE s.tenant_id = t.tenant_id), t.grace_minutes)
  FROM (SELECT tenant_id, id, row_number() OVER (PARTITION BY tenant_id ORDER BY created_at, id)::int AS seq
        FROM dashboard.hr_shift_templates) n
  WHERE (n.tenant_id, n.id) = (t.tenant_id, t.id) AND t.seq IS NULL;
UPDATE dashboard.hr_shift_templates SET code = code WHERE code IS NULL;

DO $$
BEGIN
  ALTER TABLE dashboard.hr_shift_templates ALTER COLUMN seq SET NOT NULL;
  ALTER TABLE dashboard.hr_shift_templates ALTER COLUMN code SET NOT NULL;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'dashboard.hr_shift_templates'::regclass AND conname = 'hr_shift_templates_policy') THEN
    ALTER TABLE dashboard.hr_shift_templates ADD CONSTRAINT hr_shift_templates_policy CHECK (
      seq BETWEEN 1 AND 9999 AND dept_code ~ '^[A-Z0-9]{2,5}$' AND variant BETWEEN 0 AND 99
      AND cardinality(weekdays) BETWEEN 1 AND 7 AND weekdays <@ '{1,2,3,4,5,6,7}'::smallint[]
      AND grace_minutes BETWEEN 0 AND 120 AND absent_after_minutes BETWEEN 15 AND 1440);
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS hr_shift_templates_seq ON dashboard.hr_shift_templates (tenant_id, seq);
CREATE UNIQUE INDEX IF NOT EXISTS hr_shift_templates_code_key ON dashboard.hr_shift_templates (tenant_id, lower(code));

-- A template for a person or a team from a date until the next assignment for them. template_id NULL ends it.
CREATE TABLE IF NOT EXISTS dashboard.hr_schedule_assignments (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    template_id uuid,
    user_id uuid,
    team_id uuid,
    starts_on date NOT NULL,
    created_by uuid NOT NULL REFERENCES dashboard.users,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, template_id) REFERENCES dashboard.hr_shift_templates,
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, team_id) REFERENCES dashboard.teams ON DELETE CASCADE,
    CHECK ((user_id IS NULL) <> (team_id IS NULL))
);
-- One assignment per person (or team) and start date: assigning again on the same date replaces it.
CREATE UNIQUE INDEX IF NOT EXISTS hr_schedule_assignments_user ON dashboard.hr_schedule_assignments (tenant_id, user_id, starts_on) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS hr_schedule_assignments_team ON dashboard.hr_schedule_assignments (tenant_id, team_id, starts_on) WHERE team_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS hr_schedule_assignments_template ON dashboard.hr_schedule_assignments (tenant_id, template_id);

-- One person's one day, set apart from their template: another template, custom hours, or a rest day.
CREATE TABLE IF NOT EXISTS dashboard.hr_schedule_overrides (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    day date NOT NULL,
    kind text NOT NULL CHECK (kind IN ('template', 'custom', 'rest')),
    template_id uuid,
    starts time,
    ends time,
    break_minutes integer NOT NULL DEFAULT 0 CHECK (break_minutes BETWEEN 0 AND 180),
    reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
    created_by uuid NOT NULL REFERENCES dashboard.users,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, user_id, day),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, template_id) REFERENCES dashboard.hr_shift_templates,
    CHECK (CASE kind WHEN 'template' THEN template_id IS NOT NULL AND starts IS NULL AND ends IS NULL
                     WHEN 'custom' THEN template_id IS NULL AND starts IS NOT NULL AND ends IS NOT NULL AND starts <> ends
                     ELSE template_id IS NULL AND starts IS NULL AND ends IS NULL END)
);

-- A template's change history for its profile page.
CREATE TABLE IF NOT EXISTS dashboard.hr_schedule_template_events (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    template_id uuid NOT NULL,
    actor_id uuid REFERENCES dashboard.users,
    summary text NOT NULL CHECK (length(summary) BETWEEN 1 AND 300),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, template_id) REFERENCES dashboard.hr_shift_templates ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS hr_schedule_template_events_template ON dashboard.hr_schedule_template_events (tenant_id, template_id, created_at DESC);

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['hr_schedule_assignments', 'hr_schedule_overrides', 'hr_schedule_template_events'] LOOP
    EXECUTE format('ALTER TABLE dashboard.%I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('DROP POLICY IF EXISTS %I ON dashboard.%I', name || '_scope', name);
    EXECUTE format($p$CREATE POLICY %I ON dashboard.%I TO dashboard_tenant
        USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
        WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)$p$, name || '_scope', name);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.hr_schedule_assignments TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.hr_schedule_overrides TO dashboard_tenant;
GRANT SELECT, INSERT ON dashboard.hr_schedule_template_events TO dashboard_tenant;

-- Each person's schedule for each day from p_from to p_to: the blocks the attendance rules read. Runs as the caller
-- (row security applies). For a day, in order:
--   1. a day override: another template, custom hours, or a rest day (no work blocks);
--   2. otherwise, blocks placed on the weekly schedule (hr_shifts, kind shift or training);
--   3. otherwise, the template assigned to the person on that date, else the latest one assigned to any of their
--      teams, when it is active and works that weekday.
-- Leave blocks in hr_shifts are always returned; the rules let leave replace the rest of the day.
-- source says where a block came from ('schedule', 'template', 'override'); only 'schedule' blocks have an id.
-- grace_minutes and absent_after_minutes are the policy of the block's template, or of the person's assigned
-- template for custom hours; NULL means the workspace's grace period and "absent once the shift has ended".
CREATE OR REPLACE FUNCTION dashboard.hr_schedule(p_tenant uuid, p_from date, p_to date, p_users uuid[])
RETURNS TABLE (id uuid, user_id uuid, day date, kind text, starts time, ends time, break_minutes integer, template_id uuid,
  leave_id uuid, source text, grace_minutes integer, absent_after_minutes integer)
LANGUAGE sql STABLE SET search_path = pg_catalog, dashboard AS $$
  WITH grid AS (
    SELECT u AS user_id, d::date AS day FROM unnest(p_users) u CROSS JOIN generate_series(p_from, p_to, interval '1 day') d
  ), assigned AS (
    -- The person's own assignment wins, even one that ends their template (ARRAY[NULL] is not NULL).
    SELECT g.user_id, g.day, (coalesce(
      (SELECT ARRAY[a.template_id] FROM dashboard.hr_schedule_assignments a
        WHERE a.tenant_id = p_tenant AND a.user_id = g.user_id AND a.starts_on <= g.day ORDER BY a.starts_on DESC LIMIT 1),
      (SELECT ARRAY[a.template_id] FROM dashboard.hr_schedule_assignments a
        JOIN dashboard.team_members m ON (m.tenant_id, m.team_id) = (a.tenant_id, a.team_id)
        WHERE a.tenant_id = p_tenant AND m.user_id = g.user_id AND a.starts_on <= g.day ORDER BY a.starts_on DESC, a.created_at DESC LIMIT 1)
    ))[1] AS template_id
    FROM grid g
  ), placed AS (
    SELECT s.* FROM dashboard.hr_shifts s
    WHERE s.tenant_id = p_tenant AND s.day BETWEEN p_from AND p_to AND s.user_id = ANY (p_users)
  ), overrides AS (
    SELECT o.* FROM dashboard.hr_schedule_overrides o
    WHERE o.tenant_id = p_tenant AND o.day BETWEEN p_from AND p_to AND o.user_id = ANY (p_users)
  )
  -- Leave, always.
  SELECT s.id, s.user_id, s.day, s.kind, s.starts, s.ends, s.break_minutes, s.template_id, s.leave_id, 'schedule', NULL::integer, NULL::integer
  FROM placed s WHERE s.kind = 'leave'
  UNION ALL
  -- 1. Day overrides.
  SELECT NULL, o.user_id, o.day, 'shift', coalesce(o.starts, t.starts), coalesce(o.ends, t.ends),
    CASE WHEN o.kind = 'template' THEN t.break_minutes ELSE o.break_minutes END, o.template_id, NULL, 'override',
    coalesce(t.grace_minutes, p.grace_minutes), coalesce(t.absent_after_minutes, p.absent_after_minutes)
  FROM overrides o
  LEFT JOIN dashboard.hr_shift_templates t ON (t.tenant_id, t.id) = (o.tenant_id, o.template_id)
  LEFT JOIN assigned a ON (a.user_id, a.day) = (o.user_id, o.day)
  LEFT JOIN dashboard.hr_shift_templates p ON (p.tenant_id, p.id) = (p_tenant, a.template_id)
  WHERE o.kind <> 'rest'
  UNION ALL
  -- 2. Blocks on the weekly schedule.
  SELECT s.id, s.user_id, s.day, s.kind, s.starts, s.ends, s.break_minutes, s.template_id, NULL, 'schedule', t.grace_minutes, t.absent_after_minutes
  FROM placed s LEFT JOIN dashboard.hr_shift_templates t ON (t.tenant_id, t.id) = (s.tenant_id, s.template_id)
  WHERE s.kind <> 'leave' AND NOT EXISTS (SELECT FROM overrides o WHERE (o.user_id, o.day) = (s.user_id, s.day))
  UNION ALL
  -- 3. The assigned template.
  SELECT NULL, a.user_id, a.day, 'shift', t.starts, t.ends, t.break_minutes, t.id, NULL, 'template', t.grace_minutes, t.absent_after_minutes
  FROM assigned a JOIN dashboard.hr_shift_templates t ON (t.tenant_id, t.id) = (p_tenant, a.template_id)
  WHERE t.active AND extract(isodow FROM a.day)::smallint = ANY (t.weekdays)
    AND NOT EXISTS (SELECT FROM overrides o WHERE (o.user_id, o.day) = (a.user_id, a.day))
    AND NOT EXISTS (SELECT FROM placed s WHERE (s.user_id, s.day) = (a.user_id, a.day) AND s.kind <> 'leave')
$$;
REVOKE ALL ON FUNCTION dashboard.hr_schedule(uuid, date, date, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dashboard.hr_schedule(uuid, date, date, uuid[]) TO dashboard_tenant;

-- Demo copies (migration 047) now include the schedule tables. Same function as 049_hr_attendance with a longer
-- allow-list; assignments, overrides and events come after the templates they point at.
CREATE OR REPLACE FUNCTION dashboard.create_demo_tenant(p_request uuid, p_salt text, p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
DECLARE
  tables text[] := ARRAY['subscriptions', 'memberships', 'agent_states', 'teams', 'team_members', 'queues', 'ai_agents',
    'people', 'prospect_lists', 'prospect_list_members', 'industries', 'companies', 'company_contacts', 'company_field_changes',
    'ai_layer_agents', 'ai_layer_agent_avatars', 'ai_layer_settings', 'campaigns', 'campaign_agents', 'campaign_teams',
    'campaign_setups', 'campaign_documents', 'calls', 'call_recordings', 'conversations', 'evaluations', 'evaluation_clips',
    'customer_ratings', 'campaign_contacts', 'leads', 'lead_stage_events', 'contact_notes', 'contact_field_changes',
    'hr_employees', 'hr_settings', 'hr_shift_templates', 'hr_schedule_assignments', 'hr_schedule_overrides',
    'hr_schedule_template_events', 'hr_leave_requests', 'hr_shifts', 'hr_notes',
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
  ot record;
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

  -- Approval requests are not copied: the copy's waiting HR requests are opened afresh, so its approvers see them.
  -- Overtime has no row of its own, so Northstar's waiting overtime requests are re-opened for the copied people.
  PERFORM dashboard.open_hr_requests(dst);
  FOR ot IN
    SELECT (SELECT m.new FROM pg_temp.demo_map m WHERE m.old = r.requested_by) AS requested_by,
      (SELECT m.new FROM pg_temp.demo_map m WHERE m.old = (r.payload->'body'->>'userId')::uuid) AS user_id,
      r.payload->'body'->>'workDate' AS work_date, r.record_label, r.payload->'proposed' AS proposed
    FROM dashboard.approval_requests r WHERE r.tenant_id = src AND r.entity = 'hr.overtime' AND r.status = 'pending'
  LOOP
    CONTINUE WHEN ot.requested_by IS NULL OR ot.user_id IS NULL;
    -- The record key server/attendance.ts (overtimeKey) uses: one waiting request per person and work date.
    PERFORM dashboard.open_hr_request(dst, 'hr.overtime', 'hr_overtime',
      md5('hr_overtime:' || dst || ':' || ot.user_id || ':' || ot.work_date)::uuid, ot.record_label, ot.requested_by, ot.user_id,
      jsonb_build_object('userId', ot.user_id, 'workDate', ot.work_date), ot.proposed);
  END LOOP;

  UPDATE dashboard.demo_requests SET status = 'active', tenant_id = dst WHERE id = req.id;
  RETURN jsonb_build_object('tenant', dst, 'logins', logins);
END $$;

REVOKE ALL ON FUNCTION dashboard.create_demo_tenant(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dashboard.create_demo_tenant(uuid, text, text) TO dashboard_control;

COMMIT;
