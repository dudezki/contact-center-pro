-- A workspace that brings its own LiveKit project deploys the voice agent worker (agent/) there
-- (docs/15-voice-agent.md, "Bring your own LiveKit"). That worker gets its own credential for this workspace
-- instead of the platform's VOICE_AGENT_SECRET: only its SHA-256 is stored, and it is shown once when generated.
-- A worker using it can only start and post to this workspace's sessions (checked in server/voice.ts).
-- Idempotent: Vercel previews run migrations on the shared database.
BEGIN;

ALTER TABLE dashboard.voice_settings ADD COLUMN IF NOT EXISTS agent_name text
    CHECK (agent_name ~ '^[A-Za-z0-9_-]{1,64}$');
ALTER TABLE dashboard.voice_settings ADD COLUMN IF NOT EXISTS worker_secret_hash bytea
    CHECK (octet_length(worker_secret_hash) = 32);
ALTER TABLE dashboard.voice_settings ADD COLUMN IF NOT EXISTS worker_secret_hint text
    CHECK (length(worker_secret_hint) <= 8);
ALTER TABLE dashboard.voice_settings ADD COLUMN IF NOT EXISTS worker_seen_at timestamptz;

-- The worker names its workspace before any tenant context exists, so the app reads the stored hash through this
-- function (as with telephony_number_target). It returns nothing for a workspace without a worker credential.
CREATE OR REPLACE FUNCTION dashboard.voice_worker_secret(workspace uuid)
RETURNS bytea
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
  SELECT worker_secret_hash FROM dashboard.voice_settings WHERE tenant_id = workspace
$$;
REVOKE ALL ON FUNCTION dashboard.voice_worker_secret(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dashboard.voice_worker_secret(uuid) TO dashboard_control;

COMMIT;
