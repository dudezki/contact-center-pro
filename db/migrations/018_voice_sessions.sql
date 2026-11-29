-- Live voice sessions: real calls answered by the LiveKit voice agent worker (agent/), from the campaign Setup
-- tab's Test call button (browser) or a phone number assigned to an inbound campaign. See docs/15-voice-agent.md.
-- The worker never touches the database: it calls /api/voice/worker/*, which writes here under the tenant role
-- for the one workspace its signed session token names, so RLS bounds every write to that workspace.
BEGIN;

CREATE TABLE IF NOT EXISTS dashboard.voice_sessions (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    campaign_id uuid NOT NULL,
    -- The call row this session shows as on the Call dashboard, created when the agent picks up.
    call_id uuid,
    channel text NOT NULL CHECK (channel IN ('browser', 'phone')),
    room text NOT NULL CHECK (length(room) BETWEEN 1 AND 128),
    -- Browser tests: who started it. Phone calls: nobody.
    started_by uuid,
    -- Shown pre-masked, as on other calls.
    caller text NOT NULL CHECK (length(caller) <= 40),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'ended')),
    end_reason text CHECK (length(end_reason) <= 40),
    created_at timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz,
    ended_at timestamptz,
    PRIMARY KEY (tenant_id, id),
    UNIQUE (room),
    FOREIGN KEY (tenant_id, campaign_id) REFERENCES dashboard.campaigns,
    FOREIGN KEY (tenant_id, call_id) REFERENCES dashboard.calls,
    FOREIGN KEY (tenant_id, started_by) REFERENCES dashboard.memberships,
    CHECK ((channel = 'browser') = (started_by IS NOT NULL)),
    CHECK (status = 'pending' OR started_at IS NOT NULL),
    CHECK ((status = 'ended') = (ended_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS voice_sessions_campaign ON dashboard.voice_sessions (tenant_id, campaign_id, created_at DESC);

CREATE TABLE IF NOT EXISTS dashboard.voice_transcript_lines (
    tenant_id uuid NOT NULL,
    session_id uuid NOT NULL,
    seq integer NOT NULL CHECK (seq BETWEEN 1 AND 500),
    speaker text NOT NULL CHECK (speaker IN ('caller', 'agent')),
    text text NOT NULL CHECK (length(text) BETWEEN 1 AND 2000),
    at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, session_id, seq),
    FOREIGN KEY (tenant_id, session_id) REFERENCES dashboard.voice_sessions ON DELETE CASCADE
);

-- Calls the voice agent is really on. The demo simulator leaves these alone.
ALTER TABLE dashboard.calls ADD COLUMN IF NOT EXISTS voice boolean NOT NULL DEFAULT false;

ALTER TABLE dashboard.voice_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.voice_transcript_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS voice_session_scope ON dashboard.voice_sessions;
CREATE POLICY voice_session_scope ON dashboard.voice_sessions TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
DROP POLICY IF EXISTS voice_line_scope ON dashboard.voice_transcript_lines;
CREATE POLICY voice_line_scope ON dashboard.voice_transcript_lines TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON dashboard.voice_sessions TO dashboard_tenant;
GRANT SELECT, INSERT ON dashboard.voice_transcript_lines TO dashboard_tenant;

-- Phone calls arrive before we know the workspace: the dialed number names it. This answers only for a number
-- that exactly one inbound campaign uses (digits compared, so "+1 (555) 010-2000" matches "+15550102000"), and
-- returns nothing for an ambiguous or unknown number. Numbers synced by the telephony setup take precedence
-- (server/voice.ts tries dashboard.telephony_number_target first when it exists).
CREATE OR REPLACE FUNCTION dashboard.voice_campaign_for_number(dialed text)
RETURNS TABLE (tenant_id uuid, campaign_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
    WITH matches AS (
        SELECT c.tenant_id, c.id FROM dashboard.campaigns c
        WHERE c.direction = 'inbound' AND c.status IN ('active', 'draft', 'paused') AND c.agent_mode IN ('ai', 'blended')
          AND length(regexp_replace(dialed, '\D', '', 'g')) BETWEEN 7 AND 15
          AND regexp_replace(c.number, '\D', '', 'g') = regexp_replace(dialed, '\D', '', 'g'))
    SELECT m.tenant_id, m.id FROM matches m WHERE (SELECT count(*) FROM matches) = 1
$$;
REVOKE ALL ON FUNCTION dashboard.voice_campaign_for_number(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dashboard.voice_campaign_for_number(text) TO dashboard_control;

COMMIT;
