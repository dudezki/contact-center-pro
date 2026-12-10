-- The organisation chart (docs/29-org-hierarchy.md, docs/30-approval-resolvers.md "PR A"): one chart per workspace,
-- built from a layout of ordered levels, units in a tree with a dated head each, and each person's dated home unit.
--
-- Nothing reads the chart yet apart from its own setup screen, so this migration changes no behaviour: approvals,
-- attendance visibility and the call floor still follow memberships.reports_to. Once a workspace confirms its chart,
-- dashboard.org_sync_reports_to keeps reports_to equal to "the head above me on the chart", so every existing reader
-- follows the chart without being converted (docs/30, "Fixes for the gaps", 1).
--
-- Re-runnable and additive: preview builds migrate the production database while production runs older code, which
-- never touches these tables. Every workspace gets the default Contact center layout here, built from its current
-- reporting links; a workspace that already has a chart is left alone.
BEGIN;

-- ---------- Tables ----------

-- The layout a workspace picked, and when it was confirmed. Before confirmation anything may change; afterwards
-- only the safe changes of docs/29 decision 14 (server/org.ts enforces them).
CREATE TABLE IF NOT EXISTS dashboard.org_settings (
    tenant_id uuid PRIMARY KEY REFERENCES dashboard.tenants,
    layout text NOT NULL DEFAULT 'contact_center' CHECK (layout IN ('contact_center', 'corporate', 'small_team')),
    confirmed_at timestamptz,
    confirmed_by uuid REFERENCES dashboard.users,
    updated_by uuid REFERENCES dashboard.users,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((confirmed_at IS NULL) = (confirmed_by IS NULL))
);

-- The workspace's levels, top first (position 0 is the top, such as CEO). A level that nests may hold units of its
-- own level (Team under Team). The unique position is deferred so a level can be inserted in the middle.
CREATE TABLE IF NOT EXISTS dashboard.org_levels (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    position smallint NOT NULL CHECK (position BETWEEN 0 AND 9),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
    nests boolean NOT NULL DEFAULT false,
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT org_levels_position UNIQUE (tenant_id, position) DEFERRABLE INITIALLY DEFERRED
);

-- The units. Exactly one root (no parent) per workspace, at the top level. One unit may carry the executive flag
-- (the Main office, shown first), and one is the default home (General): people with no placement sit there.
CREATE TABLE IF NOT EXISTS dashboard.org_units (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    slug text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 80),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60 AND name = btrim(name)),
    code text CHECK (code ~ '^[A-Z0-9]{1,5}$'),
    level_id uuid NOT NULL,
    parent_id uuid,
    executive boolean NOT NULL DEFAULT false,
    default_home boolean NOT NULL DEFAULT false,
    -- Seats planned or placed here, for the subscription estimate (docs/29 decision 25); NULL means "as placed".
    expected_people integer CHECK (expected_people BETWEEN 0 AND 100000),
    about text NOT NULL DEFAULT '' CHECK (length(about) <= 600),
    created_by uuid REFERENCES dashboard.users,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid REFERENCES dashboard.users,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, slug),
    FOREIGN KEY (tenant_id, level_id) REFERENCES dashboard.org_levels,
    FOREIGN KEY (tenant_id, parent_id) REFERENCES dashboard.org_units,
    CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE UNIQUE INDEX IF NOT EXISTS org_units_code ON dashboard.org_units (tenant_id, code) WHERE code IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS org_units_root ON dashboard.org_units (tenant_id) WHERE parent_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS org_units_executive ON dashboard.org_units (tenant_id) WHERE executive;
CREATE UNIQUE INDEX IF NOT EXISTS org_units_default_home ON dashboard.org_units (tenant_id) WHERE default_home;
CREATE INDEX IF NOT EXISTS org_units_parent ON dashboard.org_units (tenant_id, parent_id);

-- Who heads a unit from a date until the next row for it. user_id NULL from a date means the post is vacant, and the
-- head above stands in (decision 4). One person may head several units.
CREATE TABLE IF NOT EXISTS dashboard.org_unit_heads (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    unit_id uuid NOT NULL,
    user_id uuid,
    starts_on date NOT NULL,
    created_by uuid REFERENCES dashboard.users,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, unit_id, starts_on),
    FOREIGN KEY (tenant_id, unit_id) REFERENCES dashboard.org_units ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships
);

-- Each person's home unit from a date until their next row (decision 5: exactly one home unit at a time).
CREATE TABLE IF NOT EXISTS dashboard.org_placements (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    unit_id uuid NOT NULL,
    starts_on date NOT NULL,
    created_by uuid REFERENCES dashboard.users,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, user_id, starts_on),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, unit_id) REFERENCES dashboard.org_units ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS org_placements_unit ON dashboard.org_placements (tenant_id, unit_id);

-- A unit's change history for its profile page ("Updates").
CREATE TABLE IF NOT EXISTS dashboard.org_unit_events (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    unit_id uuid NOT NULL,
    actor_id uuid REFERENCES dashboard.users,
    summary text NOT NULL CHECK (length(summary) BETWEEN 1 AND 300),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, unit_id) REFERENCES dashboard.org_units ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS org_unit_events_unit ON dashboard.org_unit_events (tenant_id, unit_id, created_at DESC);

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['org_settings', 'org_levels', 'org_units', 'org_unit_heads', 'org_placements', 'org_unit_events'] LOOP
    EXECUTE format('ALTER TABLE dashboard.%I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('DROP POLICY IF EXISTS %I ON dashboard.%I', name || '_scope', name);
    EXECUTE format($p$CREATE POLICY %I ON dashboard.%I TO dashboard_tenant
        USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
        WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)$p$, name || '_scope', name);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON dashboard.org_settings TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.org_levels TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.org_units TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.org_unit_heads TO dashboard_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.org_placements TO dashboard_tenant;
GRANT SELECT, INSERT ON dashboard.org_unit_events TO dashboard_tenant;

-- ---------- Guards ----------

-- A unit's shape: the root sits at the top level and nothing else does; every other unit sits deeper than its parent
-- (or on the same level when that level nests); no unit is its own ancestor; children stay deeper than a unit whose
-- level changes. A deferred-capable constraint trigger runs after the statement, so a demo copy can insert parents
-- and children in one statement.
CREATE OR REPLACE FUNCTION dashboard.org_units_shape() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, dashboard AS $$
DECLARE
  own_pos smallint;
  own_nests boolean;
  above_pos smallint;
  cursor_id uuid := NEW.parent_id;
  steps int := 0;
BEGIN
  SELECT l.position, l.nests INTO own_pos, own_nests FROM dashboard.org_levels l WHERE (l.tenant_id, l.id) = (NEW.tenant_id, NEW.level_id);
  IF NEW.parent_id IS NULL THEN
    IF own_pos <> 0 THEN RAISE EXCEPTION 'org_root_level' USING ERRCODE = 'check_violation'; END IF;
  ELSE
    SELECT l.position INTO above_pos FROM dashboard.org_units u JOIN dashboard.org_levels l ON (l.tenant_id, l.id) = (u.tenant_id, u.level_id)
      WHERE (u.tenant_id, u.id) = (NEW.tenant_id, NEW.parent_id);
    IF own_pos = 0 OR own_pos < above_pos OR (own_pos = above_pos AND NOT own_nests) THEN
      RAISE EXCEPTION 'org_level_order' USING ERRCODE = 'check_violation';
    END IF;
    WHILE cursor_id IS NOT NULL LOOP
      IF cursor_id = NEW.id THEN RAISE EXCEPTION 'org_cycle' USING ERRCODE = 'check_violation'; END IF;
      steps := steps + 1;
      IF steps > 50 THEN RAISE EXCEPTION 'org_too_deep' USING ERRCODE = 'check_violation'; END IF;
      SELECT u.parent_id INTO cursor_id FROM dashboard.org_units u WHERE (u.tenant_id, u.id) = (NEW.tenant_id, cursor_id);
    END LOOP;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.level_id IS DISTINCT FROM OLD.level_id AND EXISTS (
      SELECT FROM dashboard.org_units c JOIN dashboard.org_levels l ON (l.tenant_id, l.id) = (c.tenant_id, c.level_id)
      WHERE c.tenant_id = NEW.tenant_id AND c.parent_id = NEW.id AND (l.position < own_pos OR (l.position = own_pos AND NOT own_nests))) THEN
    RAISE EXCEPTION 'org_level_order' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS org_units_shape ON dashboard.org_units;
CREATE CONSTRAINT TRIGGER org_units_shape AFTER INSERT OR UPDATE OF parent_id, level_id ON dashboard.org_units
  DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION dashboard.org_units_shape();

-- A level that stops nesting while units nest on it, or moves so a unit no longer sits deeper than its parent, is
-- refused (decision 14: a level that units use cannot be reordered away). Checked at commit, after a middle insert
-- has shifted every position below it.
CREATE OR REPLACE FUNCTION dashboard.org_levels_shape() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, dashboard AS $$
BEGIN
  IF EXISTS (
      SELECT FROM dashboard.org_units c
      JOIN dashboard.org_levels cl ON (cl.tenant_id, cl.id) = (c.tenant_id, c.level_id)
      JOIN dashboard.org_units p ON (p.tenant_id, p.id) = (c.tenant_id, c.parent_id)
      JOIN dashboard.org_levels pl ON (pl.tenant_id, pl.id) = (p.tenant_id, p.level_id)
      WHERE c.tenant_id = NEW.tenant_id AND (cl.position < pl.position OR (cl.position = pl.position AND NOT cl.nests) OR cl.position = 0))
     OR EXISTS (SELECT FROM dashboard.org_units r JOIN dashboard.org_levels rl ON (rl.tenant_id, rl.id) = (r.tenant_id, r.level_id)
                WHERE r.tenant_id = NEW.tenant_id AND r.parent_id IS NULL AND rl.position <> 0) THEN
    RAISE EXCEPTION 'org_level_in_use' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS org_levels_shape ON dashboard.org_levels;
CREATE CONSTRAINT TRIGGER org_levels_shape AFTER UPDATE OF position, nests ON dashboard.org_levels
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION dashboard.org_levels_shape();

-- memberships.reports_to never forms a loop (A reports to B, B to A). Checked at commit, so one statement may
-- rewrite a whole chain (org_sync_reports_to) without tripping over its own intermediate state.
CREATE OR REPLACE FUNCTION dashboard.memberships_reports_to_loop() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, dashboard AS $$
DECLARE
  cursor_id uuid;
  steps int := 0;
BEGIN
  SELECT m.reports_to INTO cursor_id FROM dashboard.memberships m WHERE (m.tenant_id, m.user_id) = (NEW.tenant_id, NEW.user_id);
  WHILE cursor_id IS NOT NULL LOOP
    IF cursor_id = NEW.user_id THEN RAISE EXCEPTION 'reports_to_loop' USING ERRCODE = 'check_violation'; END IF;
    steps := steps + 1;
    EXIT WHEN steps > 50;
    SELECT m.reports_to INTO cursor_id FROM dashboard.memberships m WHERE (m.tenant_id, m.user_id) = (NEW.tenant_id, cursor_id);
  END LOOP;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS memberships_reports_to_loop ON dashboard.memberships;
CREATE CONSTRAINT TRIGGER memberships_reports_to_loop AFTER INSERT OR UPDATE OF reports_to ON dashboard.memberships
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.reports_to IS NOT NULL) EXECUTE FUNCTION dashboard.memberships_reports_to_loop();

-- ---------- Reading the chart ----------
-- These run as the caller, so row security applies to the tenant role.

-- A person's home unit on a date: their latest placement from that date back, else the workspace's default home.
CREATE OR REPLACE FUNCTION dashboard.org_home_unit(p_tenant uuid, p_user uuid, p_as_of date) RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, dashboard AS $$
  SELECT coalesce(
    (SELECT p.unit_id FROM dashboard.org_placements p WHERE p.tenant_id = p_tenant AND p.user_id = p_user AND p.starts_on <= p_as_of
      ORDER BY p.starts_on DESC, p.created_at DESC LIMIT 1),
    (SELECT u.id FROM dashboard.org_units u WHERE u.tenant_id = p_tenant AND u.default_home))
$$;

-- A unit's head on a date; NULL when the post is vacant or was never filled.
CREATE OR REPLACE FUNCTION dashboard.org_unit_head(p_tenant uuid, p_unit uuid, p_as_of date) RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, dashboard AS $$
  SELECT h.user_id FROM dashboard.org_unit_heads h WHERE h.tenant_id = p_tenant AND h.unit_id = p_unit AND h.starts_on <= p_as_of
    ORDER BY h.starts_on DESC, h.created_at DESC LIMIT 1
$$;

-- The heads above a person on a date, nearest first: from their home unit up to the root, skipping vacant posts,
-- inactive members and the person themselves (a head's own requests go to the head above). p_up caps how many.
CREATE OR REPLACE FUNCTION dashboard.org_heads(p_tenant uuid, p_person uuid, p_as_of date, p_up integer)
RETURNS TABLE (depth integer, unit_id uuid, head uuid)
LANGUAGE sql STABLE SET search_path = pg_catalog, dashboard AS $$
  WITH RECURSIVE walk AS (
    SELECT 0 AS depth, u.id, u.parent_id FROM dashboard.org_units u
      WHERE u.tenant_id = p_tenant AND u.id = dashboard.org_home_unit(p_tenant, p_person, p_as_of)
    UNION ALL
    SELECT w.depth + 1, u.id, u.parent_id FROM walk w JOIN dashboard.org_units u ON (u.tenant_id, u.id) = (p_tenant, w.parent_id)
      WHERE w.depth < 50
  )
  SELECT w.depth, w.id, h.head FROM walk w
  CROSS JOIN LATERAL (SELECT dashboard.org_unit_head(p_tenant, w.id, p_as_of) AS head) h
  JOIN dashboard.memberships m ON (m.tenant_id, m.user_id) = (p_tenant, h.head) AND m.active
  WHERE h.head <> p_person
  ORDER BY w.depth LIMIT greatest(p_up, 0)
$$;

REVOKE ALL ON FUNCTION dashboard.org_home_unit(uuid, uuid, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION dashboard.org_unit_head(uuid, uuid, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION dashboard.org_heads(uuid, uuid, date, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dashboard.org_home_unit(uuid, uuid, date) TO dashboard_tenant;
GRANT EXECUTE ON FUNCTION dashboard.org_unit_head(uuid, uuid, date) TO dashboard_tenant;
GRANT EXECUTE ON FUNCTION dashboard.org_heads(uuid, uuid, date, integer) TO dashboard_tenant;

-- ---------- reports_to follows the chart ----------

-- Works out each active member's nearest head today. Refuses with org_head_loop when two heads would end up reporting
-- to each other (A heads B's unit while B heads A's), whether or not the chart is confirmed, so the setup screen can
-- say so at once. Writes memberships.reports_to only once the workspace has confirmed its chart; returns how many
-- rows changed. Runs as the owner: the control role calls it after the tenant-role writes of the same transaction.
CREATE OR REPLACE FUNCTION dashboard.org_sync_reports_to(p_tenant uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
DECLARE
  changed integer := 0;
  today date := current_date;
BEGIN
  IF NOT EXISTS (SELECT FROM dashboard.org_settings WHERE tenant_id = p_tenant) THEN RETURN 0; END IF;
  DROP TABLE IF EXISTS pg_temp.org_desired;
  CREATE TEMP TABLE org_desired ON COMMIT DROP AS
    SELECT m.user_id, (SELECT h.head FROM dashboard.org_heads(p_tenant, m.user_id, today, 1) h) AS head
    FROM dashboard.memberships m WHERE m.tenant_id = p_tenant AND m.active;
  IF EXISTS (
      WITH RECURSIVE chain AS (
        SELECT d.user_id AS start, d.head AS at, 1 AS steps FROM pg_temp.org_desired d WHERE d.head IS NOT NULL
        UNION ALL
        SELECT c.start, d.head, c.steps + 1 FROM chain c JOIN pg_temp.org_desired d ON d.user_id = c.at
          WHERE d.head IS NOT NULL AND c.at <> c.start AND c.steps < 60
      )
      SELECT FROM chain WHERE at = start) THEN
    RAISE EXCEPTION 'org_head_loop' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT FROM dashboard.org_settings WHERE tenant_id = p_tenant AND confirmed_at IS NOT NULL) THEN
    UPDATE dashboard.memberships m SET reports_to = d.head FROM pg_temp.org_desired d
      WHERE m.tenant_id = p_tenant AND m.user_id = d.user_id AND m.reports_to IS DISTINCT FROM d.head;
    GET DIAGNOSTICS changed = ROW_COUNT;
  END IF;
  DROP TABLE pg_temp.org_desired;
  RETURN changed;
END $$;
REVOKE ALL ON FUNCTION dashboard.org_sync_reports_to(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dashboard.org_sync_reports_to(uuid) TO dashboard_control;

-- ---------- The default chart ----------

-- A readable, unique-in-the-workspace slug for a unit name.
CREATE OR REPLACE FUNCTION dashboard.org_unit_slug(p_tenant uuid, p_name text) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, dashboard AS $$
DECLARE
  base text := left(coalesce(nullif(trim(BOTH '-' FROM regexp_replace(lower(p_name), '[^a-z0-9]+', '-', 'g')), ''), 'unit'), 70);
  candidate text := base;
  n int := 1;
BEGIN
  WHILE EXISTS (SELECT FROM dashboard.org_units WHERE tenant_id = p_tenant AND slug = candidate) LOOP
    n := n + 1;
    candidate := base || '-' || n;
  END LOOP;
  RETURN candidate;
END $$;
REVOKE ALL ON FUNCTION dashboard.org_unit_slug(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dashboard.org_unit_slug(uuid, text) TO dashboard_tenant;

-- Gives a workspace with no chart the default one (decision 11): the Contact center layout, a top unit headed by an
-- admin, a Main office (the executive unit) and a General team where unplaced people sit. Today's reporting links
-- carry over (docs/30 fix 3): each manager with reports gets "<Manager>'s team", headed by them and holding their
-- reports, under their own manager's team (else General). Links that form a loop are skipped. Returns false when the
-- workspace already had a chart. Runs as the owner; the server calls it lazily for workspaces created later.
CREATE OR REPLACE FUNCTION dashboard.org_ensure(p_tenant uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
DECLARE
  top_level uuid;
  site_level uuid;
  team_level uuid;
  root uuid;
  general uuid;
  office uuid;
  admin uuid;
  manager record;
  unit uuid;
  parent uuid;
  today date := current_date;
BEGIN
  INSERT INTO dashboard.org_settings (tenant_id) VALUES (p_tenant) ON CONFLICT (tenant_id) DO NOTHING;
  IF NOT FOUND OR EXISTS (SELECT FROM dashboard.org_units WHERE tenant_id = p_tenant) THEN RETURN false; END IF;

  INSERT INTO dashboard.org_levels (tenant_id, position, name, nests) VALUES (p_tenant, 0, 'CEO', false) RETURNING id INTO top_level;
  INSERT INTO dashboard.org_levels (tenant_id, position, name, nests) VALUES (p_tenant, 1, 'Site', false) RETURNING id INTO site_level;
  INSERT INTO dashboard.org_levels (tenant_id, position, name, nests) VALUES (p_tenant, 2, 'Account / LOB', false);
  INSERT INTO dashboard.org_levels (tenant_id, position, name, nests) VALUES (p_tenant, 3, 'Team', true) RETURNING id INTO team_level;

  SELECT m.user_id INTO admin FROM dashboard.memberships m WHERE m.tenant_id = p_tenant AND m.active AND m.role = 'admin'
    ORDER BY m.slug NULLS LAST, m.user_id LIMIT 1;

  INSERT INTO dashboard.org_units (tenant_id, slug, name, level_id) VALUES (p_tenant, 'ceo', 'CEO', top_level) RETURNING id INTO root;
  INSERT INTO dashboard.org_units (tenant_id, slug, name, code, level_id, parent_id, executive)
    VALUES (p_tenant, 'main-office', 'Main office', 'MO', site_level, root, true) RETURNING id INTO office;
  INSERT INTO dashboard.org_units (tenant_id, slug, name, code, level_id, parent_id, default_home)
    VALUES (p_tenant, 'general', 'General', 'GEN', team_level, root, true) RETURNING id INTO general;
  IF admin IS NOT NULL THEN
    INSERT INTO dashboard.org_unit_heads (tenant_id, unit_id, user_id, starts_on) VALUES (p_tenant, root, admin, today);
  END IF;

  -- Managers with active reports, top of each chain first; links inside a loop are left out.
  DROP TABLE IF EXISTS pg_temp.org_teams;
  CREATE TEMP TABLE org_teams (manager uuid PRIMARY KEY, unit uuid NOT NULL) ON COMMIT DROP;
  FOR manager IN
    WITH RECURSIVE links AS (
      SELECT m.user_id, m.reports_to FROM dashboard.memberships m
        JOIN dashboard.memberships b ON (b.tenant_id, b.user_id) = (m.tenant_id, m.reports_to) AND b.active
        WHERE m.tenant_id = p_tenant AND m.active AND m.reports_to IS NOT NULL
    ), up AS (
      SELECT l.user_id AS start, l.reports_to AS at, 1 AS steps FROM links l
      UNION ALL
      SELECT u.start, l.reports_to, u.steps + 1 FROM up u JOIN links l ON l.user_id = u.at WHERE u.at <> u.start AND u.steps < 60
    ), looped AS (
      SELECT DISTINCT start AS user_id FROM up WHERE at = start
    ), sound AS (
      SELECT l.* FROM links l WHERE l.user_id NOT IN (SELECT user_id FROM looped)
    ), depth AS (
      SELECT DISTINCT s.reports_to AS manager, (SELECT count(*) FROM up u WHERE u.start = s.reports_to) AS above
      FROM sound s WHERE s.reports_to NOT IN (SELECT user_id FROM looped)
    )
    SELECT d.manager, d.above, coalesce(nullif(p.full_name, ''), u.subject) AS name,
      (SELECT s.reports_to FROM sound s WHERE s.user_id = d.manager) AS own_manager
    FROM depth d JOIN dashboard.users u ON u.id = d.manager LEFT JOIN dashboard.persons p ON p.id = u.person_id
    ORDER BY d.above, d.manager
  LOOP
    parent := coalesce((SELECT t.unit FROM pg_temp.org_teams t WHERE t.manager = manager.own_manager), general);
    INSERT INTO dashboard.org_units (tenant_id, slug, name, level_id, parent_id)
      VALUES (p_tenant, dashboard.org_unit_slug(p_tenant, left(manager.name, 50) || ' team'), left(manager.name, 50) || '''s team', team_level, parent)
      RETURNING id INTO unit;
    INSERT INTO pg_temp.org_teams VALUES (manager.manager, unit);
    INSERT INTO dashboard.org_unit_heads (tenant_id, unit_id, user_id, starts_on) VALUES (p_tenant, unit, manager.manager, today);
  END LOOP;
  -- Each report sits in their manager's team; everyone else in General (no row needed: it is the default home).
  INSERT INTO dashboard.org_placements (tenant_id, user_id, unit_id, starts_on)
    SELECT p_tenant, m.user_id, t.unit, today FROM dashboard.memberships m JOIN pg_temp.org_teams t ON t.manager = m.reports_to
    WHERE m.tenant_id = p_tenant AND m.active;
  DROP TABLE pg_temp.org_teams;

  INSERT INTO dashboard.org_unit_events (tenant_id, unit_id, summary)
    SELECT p_tenant, u.id, 'Created with the default Contact center layout' FROM dashboard.org_units u WHERE u.tenant_id = p_tenant;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION dashboard.org_ensure(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dashboard.org_ensure(uuid) TO dashboard_control;

-- Every existing workspace gets its default chart now (a workspace with one already is left alone).
DO $$ BEGIN PERFORM dashboard.org_ensure(id) FROM dashboard.tenants ORDER BY id; END $$;

-- ---------- Demo copies ----------
-- Same function as 051_schedule_templates with the org tables added after the memberships they point at; units are
-- one statement, and their shape trigger runs after it, so parents and children copy together.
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
    'approval_groups', 'approval_group_members', 'approval_flows', 'approval_flow_steps', 'approval_flow_events', 'approval_rules',
    'org_settings', 'org_levels', 'org_units', 'org_unit_heads', 'org_placements', 'org_unit_events'];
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
