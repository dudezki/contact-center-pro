-- Central person records (docs/19-hr.md, "Data model"). One row is one human: the name, first and last name,
-- work contact details and avatar that a sign-in (dashboard.users) and an HR employee record (dashboard.hr_employees)
-- share. users.person_id and hr_employees.person_id point at it, so one person can be both a sign-in and an
-- employee, and the profile page reads the person. (The table is "persons" because dashboard.people already holds
-- CRM contacts.)
--
-- Additive only: preview builds run migrations against the shared production database while production still runs
-- the previous code, so nothing is dropped or renamed. hr_employees.full_name stays as written by older code; new
-- code reads the person. Every existing user gets a person, named from their HR record when they have one,
-- otherwise from their sign-in name (maya.reyes becomes Maya Reyes). Re-runnable.
BEGIN;

CREATE TABLE IF NOT EXISTS dashboard.persons (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    full_name text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 80),
    first_name text CHECK (length(first_name) <= 40),
    last_name text CHECK (length(last_name) <= 40),
    email text CHECK (length(email) <= 254),
    phone text CHECK (length(phone) <= 40),
    avatar_url text CHECK (avatar_url ~ '^https://' AND length(avatar_url) <= 500),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE dashboard.users ADD COLUMN IF NOT EXISTS person_id uuid REFERENCES dashboard.persons;
CREATE UNIQUE INDEX IF NOT EXISTS users_person ON dashboard.users (person_id);
ALTER TABLE dashboard.hr_employees ADD COLUMN IF NOT EXISTS person_id uuid REFERENCES dashboard.persons;
CREATE INDEX IF NOT EXISTS hr_employees_person ON dashboard.hr_employees (person_id);

-- A readable name from a sign-in name: maya.reyes -> Maya Reyes, ns-agent -> Ns Agent.
CREATE OR REPLACE FUNCTION dashboard.name_from_subject(subject text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT left(coalesce(nullif(initcap(btrim(regexp_replace(subject, '[._-]+', ' ', 'g'))), ''), 'Member'), 80)
$$;

-- Every new sign-in gets its person, so users.person_id is always set from here on.
CREATE OR REPLACE FUNCTION dashboard.user_person() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE name text := dashboard.name_from_subject(NEW.subject);
BEGIN
  IF NEW.person_id IS NULL THEN
    INSERT INTO dashboard.persons (full_name, first_name, last_name)
      VALUES (name, split_part(name, ' ', 1), nullif(btrim(substr(name, length(split_part(name, ' ', 1)) + 1)), ''))
      RETURNING id INTO NEW.person_id;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS users_person ON dashboard.users;
CREATE TRIGGER users_person BEFORE INSERT ON dashboard.users FOR EACH ROW EXECUTE FUNCTION dashboard.user_person();

-- Backfill: one person per existing user, preferring the name on an HR record.
DO $$
DECLARE u record; name text; pid uuid;
BEGIN
  FOR u IN SELECT id, subject FROM dashboard.users WHERE person_id IS NULL LOOP
    SELECT e.full_name INTO name FROM dashboard.hr_employees e WHERE e.user_id = u.id ORDER BY e.updated_at DESC LIMIT 1;
    name := coalesce(name, dashboard.name_from_subject(u.subject));
    INSERT INTO dashboard.persons (full_name, first_name, last_name)
      VALUES (name, split_part(name, ' ', 1), nullif(btrim(substr(name, length(split_part(name, ' ', 1)) + 1)), ''))
      RETURNING id INTO pid;
    UPDATE dashboard.users SET person_id = pid WHERE id = u.id;
  END LOOP;
END $$;
UPDATE dashboard.hr_employees e SET person_id = u.person_id FROM dashboard.users u WHERE u.id = e.user_id AND e.person_id IS NULL;

-- Persons are read and changed by the server as the control role, after it has checked the caller's membership
-- and HR permission (server/hr.ts); the tenant role has no access to them.
GRANT SELECT, INSERT, UPDATE ON dashboard.persons TO dashboard_control;

-- HR profile field history and notes, per workspace (the employee profile page's activity feed).
CREATE TABLE IF NOT EXISTS dashboard.hr_field_changes (
    tenant_id uuid NOT NULL,
    id bigint GENERATED ALWAYS AS IDENTITY,
    user_id uuid NOT NULL,
    field text NOT NULL CHECK (field IN ('full_name', 'first_name', 'last_name', 'email', 'phone', 'title', 'department',
        'employment', 'status', 'location', 'start_date', 'signed', 'onboarding')),
    old_value text CHECK (length(old_value) <= 254),
    new_value text CHECK (length(new_value) <= 254),
    changed_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships,
    CHECK (old_value IS DISTINCT FROM new_value)
);
CREATE INDEX IF NOT EXISTS hr_field_changes_user ON dashboard.hr_field_changes (tenant_id, user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS dashboard.hr_notes (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    author_id uuid NOT NULL,
    body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, author_id) REFERENCES dashboard.memberships
);
CREATE INDEX IF NOT EXISTS hr_notes_user ON dashboard.hr_notes (tenant_id, user_id, created_at DESC);
ALTER TABLE dashboard.hr_field_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.hr_notes ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['hr_field_changes', 'hr_notes'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON dashboard.%I', name || '_scope', name);
    EXECUTE format($p$CREATE POLICY %I ON dashboard.%I TO dashboard_tenant
        USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
        WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)$p$, name || '_scope', name);
  END LOOP;
END $$;
-- Append only.
GRANT SELECT, INSERT ON dashboard.hr_field_changes, dashboard.hr_notes TO dashboard_tenant;

COMMIT;
