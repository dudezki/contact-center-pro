-- Settings, Integrations: a workspace's Ollama connection can run AI Layer agent chats, either as the default chat
-- backend or as the fallback when the agent's own model provider fails (server/chat-backends.ts, server/ollama.ts,
-- docs/14-model-providers.md). NULL keeps Ollama out of agent chat; it can still be the Command Center's provider.
-- The (tenant_id, provider) key already allows one Ollama row per workspace, so a workspace has at most one such
-- backend. Idempotent: preview builds migrate the production database.
BEGIN;

ALTER TABLE dashboard.tenant_integrations ADD COLUMN IF NOT EXISTS agent_chat text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenant_integrations_agent_chat') THEN
    ALTER TABLE dashboard.tenant_integrations ADD CONSTRAINT tenant_integrations_agent_chat
      CHECK (agent_chat IS NULL OR (agent_chat IN ('default', 'fallback') AND provider = 'ollama'));
  END IF;
END $$;

COMMIT;
