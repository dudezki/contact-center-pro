-- AI Layer owns the single source of agent instructions for Chat and every voice backend.
BEGIN;

ALTER TABLE dashboard.ai_layer_agents DROP CONSTRAINT IF EXISTS ai_layer_agents_instructions_check;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'dashboard' AND table_name = 'ai_layer_agents' AND column_name = 'persona'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'dashboard' AND table_name = 'ai_layer_agents' AND column_name = 'negative_prompt'
  ) THEN
    EXECUTE $sql$
      UPDATE dashboard.ai_layer_agents AS agent
      SET instructions = concat_ws(E'\n\n',
        NULLIF(btrim(agent.persona), ''),
        NULLIF(btrim(agent.instructions), ''),
        CASE WHEN NULLIF(btrim(agent.negative_prompt), '') IS NOT NULL
          THEN 'Avoid:' || E'\n' || btrim(agent.negative_prompt) END,
        CASE WHEN NULLIF(btrim(agent.voice_profile->>'goal'), '') IS NOT NULL
          AND btrim(agent.voice_profile->>'goal') <> 'Find out why the person is calling, answer simple questions, and route or hand off everything else.'
          THEN 'Voice goal:' || E'\n' || btrim(agent.voice_profile->>'goal') END,
        CASE WHEN NULLIF(btrim(agent.voice_profile->>'instructions'), '') IS NOT NULL
          THEN 'Voice behavior:' || E'\n' || btrim(agent.voice_profile->>'instructions') END,
        CASE WHEN NULLIF(btrim(agent.voice_profile->>'knowledge'), '') IS NOT NULL
          THEN 'Known facts:' || E'\n' || btrim(agent.voice_profile->>'knowledge') END,
        CASE WHEN NULLIF(btrim(agent.voice_profile->>'guardrails'), '') IS NOT NULL
          THEN 'Voice guardrails:' || E'\n' || btrim(agent.voice_profile->>'guardrails') END,
        CASE WHEN NULLIF(btrim(agent.voice_profile->>'handoff'), '') IS NOT NULL
          THEN 'Voice hand-off:' || E'\n' || btrim(agent.voice_profile->>'handoff') END,
        CASE WHEN NULLIF(btrim(agent.voice_profile->>'closing'), '') IS NOT NULL
          THEN 'Voice closing:' || E'\n' || btrim(agent.voice_profile->>'closing') END
      )
      WHERE agent.persona <> '' OR agent.negative_prompt <> ''
        OR NULLIF(btrim(agent.voice_profile->>'goal'), '') IS NOT NULL
        OR NULLIF(btrim(agent.voice_profile->>'instructions'), '') IS NOT NULL
        OR NULLIF(btrim(agent.voice_profile->>'knowledge'), '') IS NOT NULL
        OR NULLIF(btrim(agent.voice_profile->>'guardrails'), '') IS NOT NULL
        OR NULLIF(btrim(agent.voice_profile->>'handoff'), '') IS NOT NULL
        OR NULLIF(btrim(agent.voice_profile->>'closing'), '') IS NOT NULL
    $sql$;
  END IF;
END $$;

UPDATE dashboard.ai_layer_agents
SET voice_profile = voice_profile - ARRAY['goal', 'instructions', 'knowledge', 'guardrails', 'handoff', 'closing']
WHERE voice_profile ?| ARRAY['goal', 'instructions', 'knowledge', 'guardrails', 'handoff', 'closing'];

ALTER TABLE dashboard.ai_layer_agents DROP COLUMN IF EXISTS persona;
ALTER TABLE dashboard.ai_layer_agents DROP COLUMN IF EXISTS negative_prompt;
ALTER TABLE dashboard.ai_layer_agents DROP COLUMN IF EXISTS vapi_override;
ALTER TABLE dashboard.ai_layer_agents ADD CONSTRAINT ai_layer_agents_instructions_check CHECK (length(instructions) <= 40000);

COMMIT;
