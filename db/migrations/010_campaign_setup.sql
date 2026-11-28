-- Campaign setup: how a campaign is worked. One row per campaign holds the call script every agent follows,
-- the persona an AI agent speaks as when AI answers or dials, and the ideal customer profile (ICP) the
-- campaign targets. Agents who work a campaign read it; the campaign's manager and admins change it.
-- A version number guards against two people overwriting each other's edits.
BEGIN;

-- Short lists (industries, regions, questions…) stay small and each entry short.
CREATE FUNCTION dashboard.short_list(items text[], max_items integer, max_length integer) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(array_length(items, 1), 0) <= max_items
     AND NOT EXISTS (SELECT FROM unnest(items) item WHERE length(btrim(item)) NOT BETWEEN 1 AND max_length)
$$;

CREATE TABLE dashboard.campaign_setups (
    tenant_id uuid NOT NULL,
    campaign_id uuid NOT NULL,
    -- Goal and script.
    objective text NOT NULL DEFAULT '' CHECK (length(objective) <= 500),
    opening text NOT NULL DEFAULT '' CHECK (length(opening) <= 1000),
    script text NOT NULL DEFAULT '' CHECK (length(script) <= 8000),
    questions text[] NOT NULL DEFAULT '{}' CHECK (dashboard.short_list(questions, 12, 200)),
    -- Objection handling: pairs of what a caller says and how to answer it.
    objections jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(objections) = 'array' AND jsonb_array_length(objections) <= 12),
    closing text NOT NULL DEFAULT '' CHECK (length(closing) <= 1000),
    disclosure text NOT NULL DEFAULT '' CHECK (length(disclosure) <= 1000),
    -- AI persona: used when an AI agent answers or dials for the campaign.
    persona_name text NOT NULL DEFAULT '' CHECK (length(persona_name) <= 60),
    persona_tone text NOT NULL DEFAULT 'professional' CHECK (persona_tone IN ('professional', 'friendly', 'consultative', 'direct', 'empathetic')),
    persona_language text NOT NULL DEFAULT 'English' CHECK (length(persona_language) BETWEEN 1 AND 40),
    persona_instructions text NOT NULL DEFAULT '' CHECK (length(persona_instructions) <= 4000),
    guardrails text NOT NULL DEFAULT '' CHECK (length(guardrails) <= 2000),
    handoff text NOT NULL DEFAULT '' CHECK (length(handoff) <= 1000),
    -- Ideal customer profile for this campaign.
    industries text[] NOT NULL DEFAULT '{}' CHECK (dashboard.short_list(industries, 20, 60)),
    company_sizes text[] NOT NULL DEFAULT '{}' CHECK (company_sizes <@ ARRAY['1-10', '11-50', '51-200', '201-1000', '1001-5000', '5000+']),
    regions text[] NOT NULL DEFAULT '{}' CHECK (dashboard.short_list(regions, 20, 60)),
    job_titles text[] NOT NULL DEFAULT '{}' CHECK (dashboard.short_list(job_titles, 20, 60)),
    pain_points text NOT NULL DEFAULT '' CHECK (length(pain_points) <= 2000),
    value_proposition text NOT NULL DEFAULT '' CHECK (length(value_proposition) <= 2000),
    disqualifiers text NOT NULL DEFAULT '' CHECK (length(disqualifiers) <= 1000),
    version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
    updated_by uuid NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, campaign_id),
    FOREIGN KEY (tenant_id, campaign_id) REFERENCES dashboard.campaigns,
    FOREIGN KEY (tenant_id, updated_by) REFERENCES dashboard.memberships
);

ALTER TABLE dashboard.campaign_setups ENABLE ROW LEVEL SECURITY;
CREATE POLICY campaign_setup_scope ON dashboard.campaign_setups TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON dashboard.campaign_setups TO dashboard_tenant;

COMMIT;
