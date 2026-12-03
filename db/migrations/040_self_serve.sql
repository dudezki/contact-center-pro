-- Self-serve sign-up and trials (docs/23-self-serve-signup.md, phase 1).
--
-- Additive and re-runnable: preview builds migrate the shared production database while production still runs
-- the previous code, so nothing here is dropped, renamed or made NOT NULL on an existing table.
--
-- Every new table is platform-plane, like users and sessions: no tenant_id, granted only to dashboard_control,
-- never to dashboard_tenant (db/tests/self_serve_isolation.sql checks this).
BEGIN;

-- Plans that match the public page (web/plans.ts). Plan versions are immutable, so these arrive as version 2;
-- existing subscriptions keep version 1. Basic is the starter plan, Pro the professional plan.
INSERT INTO dashboard.plans (key, version, modules, seats, voice_slots) VALUES
    ('starter', 2, ARRAY['overview','conversations','calls'], 5, 0),
    ('professional', 2, ARRAY['overview','conversations','calls','analytics','voice','crm','campaigns','quality','performance'], 50, 2)
ON CONFLICT DO NOTHING;

-- A trial is an active subscription with an end date. Checks that read status='active' keep working, and
-- context() (server/policy.ts) refuses a workspace whose trial has ended. NULL means no trial: a paid or
-- platform-managed subscription.
ALTER TABLE dashboard.subscriptions ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz;

-- Real passwords for self-serve accounts (users.issuer = 'local-password', subject = the lower-cased email).
-- Kept apart from demo_credentials so demo seeding can never touch them.
CREATE TABLE IF NOT EXISTS dashboard.password_credentials (
    user_id uuid PRIMARY KEY REFERENCES dashboard.users,
    salt text NOT NULL,
    password_hash text NOT NULL,
    email_verified_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- A sign-up waiting for its email to be verified. The password is hashed when the form is sent, so the plain
-- text is never stored; the verification token is stored only as its SHA-256.
CREATE TABLE IF NOT EXISTS dashboard.signup_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL CHECK (length(email) BETWEEN 3 AND 254 AND email = lower(email)),
    full_name text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 80),
    company text NOT NULL CHECK (length(btrim(company)) BETWEEN 1 AND 100),
    team_size text NOT NULL CHECK (length(team_size) <= 20),
    plan_key text NOT NULL CHECK (plan_key IN ('starter', 'professional')),
    password_salt text NOT NULL,
    password_hash text NOT NULL,
    token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'expired')),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS signup_requests_email ON dashboard.signup_requests (email) WHERE status = 'pending';

-- One-time password reset links.
CREATE TABLE IF NOT EXISTS dashboard.password_resets (
    token_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES dashboard.users,
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS password_resets_user ON dashboard.password_resets (user_id) WHERE used_at IS NULL;

-- Rate limits shared by every server instance (an in-memory window only covers one Vercel instance). key_hash is
-- a keyed hash of an IP address or email, never the value itself. Rows older than a day are pruned on write.
CREATE TABLE IF NOT EXISTS dashboard.auth_attempts (
    bucket text NOT NULL,
    key_hash text NOT NULL,
    at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_attempts_lookup ON dashboard.auth_attempts (bucket, key_hash, at);

-- Member page addresses come from the sign-in name (migration 009). For a self-serve account that is an email,
-- which must not appear in URLs, so those members get their person's name instead. Demo and other accounts keep
-- the sign-in name, so their addresses do not change. Same function as migration 036 otherwise.
CREATE OR REPLACE FUNCTION dashboard.assign_slug() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
DECLARE
  source text;
  base text;
BEGIN
  IF TG_TABLE_NAME = 'people' THEN
    source := NEW.full_name;
  ELSIF TG_TABLE_NAME = 'campaigns' THEN
    source := NEW.name;
  ELSIF TG_TABLE_NAME = 'leads' THEN
    SELECT full_name INTO source FROM dashboard.people WHERE tenant_id = NEW.tenant_id AND id = NEW.person_id;
  ELSIF TG_TABLE_NAME = 'memberships' THEN
    SELECT CASE WHEN u.issuer = 'local-password' THEN coalesce(nullif(btrim(p.full_name), ''), 'member') ELSE u.subject END
      INTO source FROM dashboard.users u LEFT JOIN dashboard.persons p ON p.id = u.person_id WHERE u.id = NEW.user_id;
  END IF;
  base := dashboard.slugify(source);
  IF TG_TABLE_NAME = 'campaigns' AND base IN ('inbound', 'outbound') THEN base := base || '-campaign'; END IF;
  NEW.slug := dashboard.free_slug(TG_RELID::regclass, NEW.tenant_id, base);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION dashboard.assign_slug() FROM PUBLIC;

GRANT SELECT, INSERT, UPDATE ON dashboard.password_credentials, dashboard.signup_requests, dashboard.password_resets TO dashboard_control;
GRANT SELECT, INSERT, DELETE ON dashboard.auth_attempts TO dashboard_control;

COMMIT;
