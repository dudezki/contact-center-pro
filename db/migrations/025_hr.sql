-- HR basics (docs/19-hr.md): an employee record per membership (onboarding and signing), team signing on the
-- existing teams, and weekly shift schedules. The 'hr' role itself is added to the role checks by 024.
-- Re-runnable: preview builds run migrations against the shared database.
BEGIN;

-- One HR record per workspace member. Personal data stays minimal: work details only.
CREATE TABLE IF NOT EXISTS dashboard.hr_employees (
    tenant_id uuid NOT NULL,
    user_id uuid NOT NULL,
    full_name text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 80),
    title text NOT NULL DEFAULT '' CHECK (length(title) <= 80),
    department text NOT NULL DEFAULT 'Operations' CHECK (length(department) <= 60),
    employment text NOT NULL DEFAULT 'full_time' CHECK (employment IN ('full_time', 'part_time', 'contractor')),
    status text NOT NULL DEFAULT 'onboarding' CHECK (status IN ('onboarding', 'active', 'on_leave', 'offboarded')),
    location text NOT NULL DEFAULT '' CHECK (length(location) <= 80),
    start_date date,
    -- Onboarding steps done, from the fixed list in server/hr.ts.
    onboarding text[] NOT NULL DEFAULT '{}' CHECK (cardinality(onboarding) <= 10),
    -- When the agent signed their agreement; null until signed.
    signed_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, user_id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships
);

-- Shifts on the weekly schedule. One row is one block of time on one day.
CREATE TABLE IF NOT EXISTS dashboard.hr_shifts (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    day date NOT NULL,
    starts time NOT NULL,
    ends time NOT NULL,
    kind text NOT NULL DEFAULT 'shift' CHECK (kind IN ('shift', 'training', 'leave')),
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships,
    CHECK (ends > starts)
);
CREATE INDEX IF NOT EXISTS hr_shifts_week ON dashboard.hr_shifts (tenant_id, day);

ALTER TABLE dashboard.hr_employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.hr_shifts ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['hr_employees', 'hr_shifts'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON dashboard.%I', name || '_scope', name);
    EXECUTE format($p$CREATE POLICY %I ON dashboard.%I TO dashboard_tenant
        USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
        WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)$p$, name || '_scope', name);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON dashboard.hr_employees TO dashboard_tenant;
GRANT SELECT, INSERT, DELETE ON dashboard.hr_shifts TO dashboard_tenant;
-- HR signs agents on and off teams, so team rows can now be removed.
GRANT DELETE ON dashboard.team_members TO dashboard_tenant;

COMMIT;
