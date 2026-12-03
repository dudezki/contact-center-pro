\set ON_ERROR_STOP on
-- Self-serve accounts (migration 040): password hashes, pending sign-ups, reset links and rate-limit keys are
-- platform-plane. The tenant role must not read any of them, even inside a workspace.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES ('70000000-0000-0000-0000-000000000040', 'self-serve-a', 'Self Serve A');
INSERT INTO dashboard.users (id, issuer, subject) VALUES ('c0000000-0000-0000-0000-000000000040', 'local-password', 'owner@example.test');
INSERT INTO dashboard.password_credentials (user_id, salt, password_hash, email_verified_at)
    VALUES ('c0000000-0000-0000-0000-000000000040', 'salt', 'hash', now());
INSERT INTO dashboard.signup_requests (email, full_name, company, team_size, plan_key, password_salt, password_hash, token_hash, expires_at)
    VALUES ('next@example.test', 'Next Owner', 'Next Co', '1–10', 'starter', 'salt', 'hash', 'token-040', now() + interval '1 day');
INSERT INTO dashboard.password_resets (token_hash, user_id, expires_at)
    VALUES ('reset-040', 'c0000000-0000-0000-0000-000000000040', now() + interval '1 hour');
INSERT INTO dashboard.auth_attempts (bucket, key_hash) VALUES ('signup_ip', 'key-040');

SELECT set_config('dashboard.tenant_id', '70000000-0000-0000-0000-000000000040', true);
SET LOCAL ROLE dashboard_tenant;
DO $$
DECLARE target text;
BEGIN
    FOREACH target IN ARRAY ARRAY['password_credentials', 'signup_requests', 'password_resets', 'auth_attempts'] LOOP
        BEGIN
            EXECUTE format('SELECT 1 FROM dashboard.%I LIMIT 1', target);
            RAISE EXCEPTION 'The tenant role can read dashboard.%', target;
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;
    END LOOP;
END
$$;
RESET ROLE;

-- The control role can use them, but cannot delete credentials or sign-ups (only rate-limit rows are pruned).
SET LOCAL ROLE dashboard_control;
DO $$
BEGIN
    BEGIN
        DELETE FROM dashboard.password_credentials;
        RAISE EXCEPTION 'The control role can delete password credentials';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END
$$;
RESET ROLE;
ROLLBACK;
