-- One log for AI and platform activity (docs/21-system-logs.md), shaped like a LangSmith/LangGraph trace: every row is
-- a run (a step) with a trace id and a parent run, so a Command Center question shows as a tree of model calls, data
-- tool reads and agent hand-offs, and platform actions with the same correlation id join the same trace.
--
-- Written three ways: the app's tracer (server/traces.ts) for chat, agent, llm and tool runs; triggers here that
-- mirror the existing audit log, agent setup events and voice sessions, so every existing write path feeds the log
-- without being changed. Content is kept to a 200-character preview of input and output. Rows older than 90 days are
-- removed by dashboard.prune_runs(), which the tracer calls as it writes.
--
-- Additive and re-runnable: preview builds migrate the production database while production still runs the old code
-- (HANDOFF.md, "Deploy"). The old tables stay and keep being written; the backfill copies the last 90 days of them.
BEGIN;

CREATE TABLE IF NOT EXISTS dashboard.runs (
    tenant_id uuid NOT NULL REFERENCES dashboard.tenants,
    id uuid NOT NULL,
    trace_id uuid NOT NULL,
    parent_id uuid,
    -- chain: a Command Center question; agent: a hand-off to an AI Layer agent; llm: one model request;
    -- tool: one data tool read; voice: a call session; event: a platform or setup action.
    type text NOT NULL CHECK (type IN ('chain', 'agent', 'llm', 'tool', 'voice', 'event')),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    status text NOT NULL CHECK (status IN ('running', 'success', 'error')),
    error text CHECK (length(error) <= 200),
    started_at timestamptz NOT NULL DEFAULT now(),
    ended_at timestamptz,
    -- Where the run came from: the tracer, or the mirrored table.
    source text NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'audit', 'agent_event', 'voice')),
    -- No foreign keys on these: the log outlives deleted agents and members.
    agent_id uuid,
    actor_id uuid,
    provider text CHECK (length(provider) <= 60),
    model text CHECK (length(model) <= 100),
    input_tokens integer CHECK (input_tokens >= 0),
    output_tokens integer CHECK (output_tokens >= 0),
    -- Previews only, never full prompts, replies or tool results.
    input text CHECK (length(input) <= 200),
    output text CHECK (length(output) <= 200),
    tags text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 10),
    metadata jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object' AND octet_length(metadata::text) <= 4000),
    PRIMARY KEY (tenant_id, id),
    CHECK (status = 'running' OR ended_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS runs_recent ON dashboard.runs (tenant_id, started_at DESC);
CREATE INDEX IF NOT EXISTS runs_trace ON dashboard.runs (tenant_id, trace_id);
CREATE INDEX IF NOT EXISTS runs_agent ON dashboard.runs (tenant_id, agent_id, started_at DESC) WHERE agent_id IS NOT NULL;

ALTER TABLE dashboard.runs ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'dashboard' AND tablename = 'runs' AND policyname = 'runs_scope') THEN
    CREATE POLICY runs_scope ON dashboard.runs TO dashboard_tenant
        USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
        WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
  END IF;
END $$;
-- Append only for the application; retention runs through prune_runs below.
GRANT SELECT, INSERT ON dashboard.runs TO dashboard_tenant;
REVOKE ALL ON dashboard.runs FROM dashboard_control;

-- Retention: removes the current workspace's runs older than 90 days.
CREATE OR REPLACE FUNCTION dashboard.prune_runs() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
  DELETE FROM dashboard.runs
  WHERE tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid AND started_at < now() - interval '90 days';
$$;
REVOKE ALL ON FUNCTION dashboard.prune_runs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dashboard.prune_runs() TO dashboard_tenant;

-- Audit entries with a workspace become event runs in the trace of their correlation id. Skipped: actions the log
-- already has in better detail (a question is its chain run, a hand-off its agent run, agent setup its agent event).
CREATE OR REPLACE FUNCTION dashboard.runs_from_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
BEGIN
  IF NEW.tenant_id IS NULL OR NEW.action IN ('assistant.ask', 'assistant.ask_basic', 'ai_agent.invoke', 'ai_agent.create', 'ai_agent.update', 'ai_agent.voice') THEN
    RETURN NULL;
  END IF;
  INSERT INTO dashboard.runs (tenant_id, id, trace_id, type, name, status, error, started_at, ended_at, source, actor_id, metadata)
  VALUES (NEW.tenant_id, md5('audit:' || NEW.id)::uuid, NEW.correlation_id, 'event', left(NEW.action, 120),
    CASE WHEN NEW.outcome = 'success' THEN 'success' ELSE 'error' END,
    CASE WHEN NEW.outcome = 'success' THEN NULL ELSE left(NEW.outcome, 200) END,
    NEW.created_at, NEW.created_at, 'audit', NEW.actor_id,
    jsonb_strip_nulls(jsonb_build_object('target', NEW.target_id)))
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION dashboard.runs_from_audit() FROM PUBLIC;
DROP TRIGGER IF EXISTS audit_runs ON dashboard.audit;
CREATE TRIGGER audit_runs AFTER INSERT ON dashboard.audit FOR EACH ROW EXECUTE FUNCTION dashboard.runs_from_audit();

-- Agent setup events (created, edited, voice profile saved, campaign assigned) become event runs on that agent.
-- Hand-off events are skipped: the tracer writes each hand-off as an agent run with its steps.
CREATE OR REPLACE FUNCTION dashboard.runs_from_agent_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
BEGIN
  IF NEW.kind = 'handoff' THEN RETURN NULL; END IF;
  INSERT INTO dashboard.runs (tenant_id, id, trace_id, type, name, status, started_at, ended_at, source, agent_id, actor_id, output, metadata)
  VALUES (NEW.tenant_id, md5('agent_event:' || NEW.tenant_id || ':' || NEW.id)::uuid, md5('agent_event_trace:' || NEW.tenant_id || ':' || NEW.id)::uuid,
    'event', 'ai_agent.' || NEW.kind, 'success', NEW.created_at, NEW.created_at, 'agent_event', NEW.agent_id, NEW.actor_id,
    nullif(left(NEW.summary, 200), ''), NEW.detail)
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION dashboard.runs_from_agent_event() FROM PUBLIC;
DROP TRIGGER IF EXISTS agent_event_runs ON dashboard.ai_layer_agent_events;
CREATE TRIGGER agent_event_runs AFTER INSERT ON dashboard.ai_layer_agent_events FOR EACH ROW EXECUTE FUNCTION dashboard.runs_from_agent_event();

-- Voice sessions (test and phone calls, LiveKit or Vapi) are voice runs: running while the call is up, then success,
-- or error when the call failed or was never answered. The session id is the trace id.
CREATE OR REPLACE FUNCTION dashboard.runs_from_voice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, dashboard AS $$
DECLARE
  failed boolean := NEW.status = 'ended' AND (NEW.started_at IS NULL OR NEW.end_reason ~* '(error|fail)');
BEGIN
  INSERT INTO dashboard.runs (tenant_id, id, trace_id, type, name, status, error, started_at, ended_at, source, agent_id, actor_id, provider, metadata)
  VALUES (NEW.tenant_id, md5('voice:' || NEW.tenant_id || ':' || NEW.id)::uuid, NEW.id, 'voice',
    CASE WHEN NEW.channel = 'browser' THEN 'Test call' ELSE 'Phone call' END || ', ' || NEW.direction,
    CASE WHEN NEW.status <> 'ended' THEN 'running' WHEN failed THEN 'error' ELSE 'success' END,
    CASE WHEN failed THEN left(coalesce(NEW.end_reason, 'not answered'), 200) END,
    NEW.created_at, NEW.ended_at, 'voice', NEW.agent_id, NEW.started_by, NEW.backend,
    jsonb_strip_nulls(jsonb_build_object('session', NEW.id, 'channel', NEW.channel, 'direction', NEW.direction, 'campaign', NEW.campaign_id,
      'endReason', NEW.end_reason, 'seconds', CASE WHEN NEW.started_at IS NOT NULL AND NEW.ended_at IS NOT NULL
        THEN round(extract(epoch FROM NEW.ended_at - NEW.started_at)) END, 'brain', NEW.brain)))
  ON CONFLICT (tenant_id, id) DO UPDATE SET status = excluded.status, error = excluded.error, ended_at = excluded.ended_at,
    agent_id = excluded.agent_id, provider = excluded.provider, metadata = excluded.metadata;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION dashboard.runs_from_voice() FROM PUBLIC;
DROP TRIGGER IF EXISTS voice_runs ON dashboard.voice_sessions;
CREATE TRIGGER voice_runs AFTER INSERT OR UPDATE OF status, ended_at, agent_id ON dashboard.voice_sessions
    FOR EACH ROW EXECUTE FUNCTION dashboard.runs_from_voice();

-- Backfill the last 90 days. Ids are derived from the source rows, so re-running adds nothing twice.
INSERT INTO dashboard.runs (tenant_id, id, trace_id, type, name, status, error, started_at, ended_at, source, actor_id, metadata)
SELECT a.tenant_id, md5('audit:' || a.id)::uuid, a.correlation_id, 'event', left(a.action, 120),
    CASE WHEN a.outcome = 'success' THEN 'success' ELSE 'error' END, CASE WHEN a.outcome = 'success' THEN NULL ELSE left(a.outcome, 200) END,
    a.created_at, a.created_at, 'audit', a.actor_id, jsonb_strip_nulls(jsonb_build_object('target', a.target_id))
FROM dashboard.audit a
WHERE a.tenant_id IS NOT NULL AND a.created_at > now() - interval '90 days'
  AND a.action NOT IN ('assistant.ask', 'assistant.ask_basic', 'ai_agent.invoke', 'ai_agent.create', 'ai_agent.update', 'ai_agent.voice')
ON CONFLICT DO NOTHING;

-- Past hand-offs become agent runs without steps (their steps were never recorded).
INSERT INTO dashboard.runs (tenant_id, id, trace_id, type, name, status, error, started_at, ended_at, source, agent_id, actor_id, model,
    input, output_tokens, metadata)
SELECT e.tenant_id, md5('agent_event:' || e.tenant_id || ':' || e.id)::uuid, md5('agent_event_trace:' || e.tenant_id || ':' || e.id)::uuid,
    CASE WHEN e.kind = 'handoff' THEN 'agent' ELSE 'event' END,
    CASE WHEN e.kind = 'handoff' THEN coalesce(left(g.name, 120), 'Agent hand-off') ELSE 'ai_agent.' || e.kind END,
    CASE WHEN e.kind = 'handoff' AND e.detail->>'status' = 'failed' THEN 'error' ELSE 'success' END,
    CASE WHEN e.kind = 'handoff' AND e.detail->>'status' = 'failed' THEN 'Could not finish' END,
    e.created_at - CASE WHEN e.detail ? 'durationMs' THEN make_interval(secs => (e.detail->>'durationMs')::numeric / 1000) ELSE interval '0' END,
    e.created_at, 'agent_event', e.agent_id, e.actor_id, left(e.detail->>'model', 100),
    CASE WHEN e.kind = 'handoff' THEN nullif(left(e.summary, 200), '') END, NULL,
    CASE WHEN e.kind = 'handoff' THEN jsonb_strip_nulls(jsonb_build_object('tokens', e.detail->'tokens', 'nested', e.detail->'nested'))
      ELSE e.detail END
FROM dashboard.ai_layer_agent_events e
LEFT JOIN dashboard.ai_layer_agents g ON g.tenant_id = e.tenant_id AND g.id = e.agent_id
WHERE e.created_at > now() - interval '90 days'
ON CONFLICT DO NOTHING;
UPDATE dashboard.runs r SET output = left(e.summary, 200)
FROM dashboard.ai_layer_agent_events e
WHERE r.source = 'agent_event' AND r.type = 'event' AND r.output IS NULL AND e.summary <> ''
  AND r.tenant_id = e.tenant_id AND r.id = md5('agent_event:' || e.tenant_id || ':' || e.id)::uuid;

UPDATE dashboard.voice_sessions SET status = status WHERE created_at > now() - interval '90 days';

COMMIT;
