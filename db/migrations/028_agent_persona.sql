-- Shared agent identity and behavioral constraints used by both Chat and Talk.
BEGIN;
ALTER TABLE dashboard.ai_layer_agents ADD COLUMN IF NOT EXISTS persona text NOT NULL DEFAULT '';
ALTER TABLE dashboard.ai_layer_agents ADD COLUMN IF NOT EXISTS negative_prompt text NOT NULL DEFAULT '';
COMMIT;
