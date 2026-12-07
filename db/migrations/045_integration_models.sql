-- More models per connected provider (Settings, Integrations). A provider that takes any model name, such as an
-- Ollama server (local or Ollama Cloud), keeps its default in `model` and any number of further models here, which
-- the Command Center's model picker and the assistants' agent form offer. Providers with a fixed model list
-- (Anthropic) keep using that list; this stays empty for them. The cap keeps the picker and the row small;
-- names are checked in server/integrations.ts as well.
ALTER TABLE dashboard.tenant_integrations ADD COLUMN IF NOT EXISTS extra_models text[] NOT NULL DEFAULT '{}';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenant_integrations_extra_models_size') THEN
    ALTER TABLE dashboard.tenant_integrations ADD CONSTRAINT tenant_integrations_extra_models_size
      CHECK (cardinality(extra_models) <= 100);
  END IF;
END $$;
