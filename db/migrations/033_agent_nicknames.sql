-- AI Layer agent nicknames (docs/13-ai-layer.md, "Nicknames"): a short first name people call an agent by ("Ask Cara
-- about the renewal campaign"). The Command Center is told each agent's nickname, and the AI Layer shows it next to the
-- agent's name. Unique within a workspace, ignoring case. Existing agents get one here: the demo agents their usual
-- names, the Gatekeeper its voice name, and any other agent the next free name from a fixed list.
--
-- Additive and re-runnable: preview builds migrate the production database while production still runs the old code.
BEGIN;

ALTER TABLE dashboard.ai_layer_agents ADD COLUMN IF NOT EXISTS nickname text
    CHECK (nickname ~ '^[[:alpha:]][[:alpha:] ''.-]{0,29}$');
CREATE UNIQUE INDEX IF NOT EXISTS ai_layer_agents_nickname ON dashboard.ai_layer_agents (tenant_id, lower(nickname)) WHERE nickname IS NOT NULL;

-- The demo agents' names, where still free.
UPDATE dashboard.ai_layer_agents a SET nickname = n.nickname
FROM (VALUES ('campaign-analyst', 'Cara'), ('floor-monitor', 'Max'), ('qa-reviewer', 'Quinn'), ('pipeline-analyst', 'Piper'),
             ('hr-coordinator', 'Hana'), ('operations-audit', 'Oscar'), ('lead-qualifier', 'Leo'), ('customer-care-advisor', 'Sofia'), ('outbound-caller', 'Olivia')) AS n(slug, nickname)
WHERE a.slug = n.slug AND a.nickname IS NULL
  AND NOT EXISTS (SELECT 1 FROM dashboard.ai_layer_agents b WHERE b.tenant_id = a.tenant_id AND lower(b.nickname) = lower(n.nickname));

-- A voice agent: the name it introduces itself with, where valid and free.
UPDATE dashboard.ai_layer_agents a SET nickname = a.voice_profile->'identity'->>'name'
WHERE a.nickname IS NULL AND a.voice_profile->'identity'->>'name' ~ '^[[:alpha:]][[:alpha:] ''.-]{0,29}$'
  AND NOT EXISTS (SELECT 1 FROM dashboard.ai_layer_agents b WHERE b.tenant_id = a.tenant_id
    AND lower(b.nickname) = lower(a.voice_profile->'identity'->>'name'));

-- Everyone else: the next name from the list that the workspace has not used yet, oldest agent first.
DO $$
DECLARE
  names text[] := ARRAY['Ava', 'Ben', 'Cleo', 'Dev', 'Elle', 'Finn', 'Gia', 'Hugo', 'Iris', 'Jude', 'Kai', 'Lena', 'Milo', 'Nora',
    'Otto', 'Pia', 'Remy', 'Sage', 'Theo', 'Uma', 'Vera', 'Wes', 'Yara', 'Zane'];
  agent record;
  pick text;
BEGIN
  FOR agent IN SELECT tenant_id, id FROM dashboard.ai_layer_agents WHERE nickname IS NULL ORDER BY tenant_id, created_at, id LOOP
    SELECT candidate INTO pick FROM unnest(names) WITH ORDINALITY AS list(candidate, position)
      WHERE NOT EXISTS (SELECT 1 FROM dashboard.ai_layer_agents b WHERE b.tenant_id = agent.tenant_id AND lower(b.nickname) = lower(list.candidate))
      ORDER BY position LIMIT 1;
    IF pick IS NOT NULL THEN
      UPDATE dashboard.ai_layer_agents SET nickname = pick WHERE tenant_id = agent.tenant_id AND id = agent.id;
    END IF;
  END LOOP;
END $$;

COMMIT;
