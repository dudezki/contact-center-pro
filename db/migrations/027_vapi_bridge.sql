-- Vapi assistants in LiveKit rooms (docs/15-voice-agent.md, "Vapi in LiveKit calls"). A workspace that uses LiveKit can let
-- the AI Layer agents it linked to Vapi assistants answer inside the LiveKit room: the app dials the workspace's own
-- Vapi SIP address into the room as a participant, so browser tests, the simulator, phone calls and barge all keep
-- working on LiveKit while the tenant's assistant does the talking. Additive and idempotent: preview builds migrate the
-- production database while production still runs the old code (HANDOFF.md, "Deploy").
BEGIN;

-- The bridge, set up once per workspace: the Vapi phone-number id of its SIP address (provider "vapi", no assistant,
-- so Vapi asks this app which assistant answers), that address, and the LiveKit outbound trunk that dials it. The
-- address carries a random name; calls on it are only answered for a session the app is dialing (server/vapi-bridge.ts).
ALTER TABLE dashboard.voice_settings ADD COLUMN IF NOT EXISTS vapi_bridge_number text CHECK (vapi_bridge_number ~ '^[\w-]{1,100}$');
ALTER TABLE dashboard.voice_settings ADD COLUMN IF NOT EXISTS vapi_bridge_uri text CHECK (vapi_bridge_uri ~ '^sip:cc-[\w-]{8,60}@[\w.-]{1,100}$');
ALTER TABLE dashboard.voice_settings ADD COLUMN IF NOT EXISTS vapi_bridge_trunk text CHECK (vapi_bridge_trunk ~ '^[\w-]{1,100}$');

-- Who talks on a LiveKit session: our worker with the voice profile, or a Vapi assistant dialed into the room. A bridged
-- session moves from dialing to answered when Vapi asks for its assistant, or to failed (the worker then answers).
ALTER TABLE dashboard.voice_sessions ADD COLUMN IF NOT EXISTS brain text NOT NULL DEFAULT 'worker' CHECK (brain IN ('worker', 'vapi'));
ALTER TABLE dashboard.voice_sessions ADD COLUMN IF NOT EXISTS bridge_state text CHECK (bridge_state IN ('dialing', 'answered', 'failed'));
CREATE INDEX IF NOT EXISTS voice_sessions_bridge_dialing ON dashboard.voice_sessions (tenant_id, created_at)
    WHERE bridge_state = 'dialing';

COMMIT;
