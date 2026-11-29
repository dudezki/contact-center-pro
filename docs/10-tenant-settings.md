# Tenant settings and integrations

Workspace admins configure their own workspace under the **Settings** sidebar group. Only the `admin` role has the
`settings` action (server/policy.ts), so the group, its pages and every endpoint below are admin-only; the server
checks it on every request.

| Page | Path | What it does |
| --- | --- | --- |
| General | `/workspaces/:id/general` | Workspace name (moved here from Members) and a read-only plan summary. |
| Integrations | `/workspaces/:id/integrations/:tab` | One tab per category, each at its own address (bare `/integrations` opens Assistant): `assistant` (Command Center language model), `enrichment` (data providers), `telephony` (carriers and voice agents), `numbers` (synced numbers and routing), `webhooks` (signed provider events). Tabs are defined in `web/integrationTabs.ts`; an unknown tab is not a page. On phones the later tabs sit in a More menu. |

## Command Center provider

A workspace answers with the platform default (Anthropic, `ANTHROPIC_API_KEY`, `claude-opus-5-5`) unless an admin
sets up and chooses its own provider:

| Provider | Model | Key | Called at |
| --- | --- | --- | --- |
| Anthropic | Claude Opus 5.5, Sonnet 5.5 or Haiku 5.5 (fixed list) | required | `@anthropic-ai/sdk` |
| OpenAI | as OpenAI names it | required | `https://api.openai.com/v1/chat/completions` (`OPENAI_BASE_URL`) |
| Google AI | as Google names it | required | Gemini's OpenAI-compatible endpoint (`GOOGLE_AI_BASE_URL`) |
| Microsoft Azure OpenAI | the deployment name | required (`api-key` header) | `<resource>/openai/deployments/<deployment>/chat/completions?api-version=…` |
| Ollama | as the server names it | optional | `<server address>/v1/chat/completions` |

This list is the platform's Model providers registry ([14-model-providers.md](14-model-providers.md)): platform
admins can change an endpoint, add a provider or turn one off without a code change.

The tool loop, tools, data redaction, rate limits and audit are the same for every provider (server/assistant.ts);
server/llm.ts adapts the request and response shapes.

API (all admin-only, JSON):

- `GET /api/tenants/:id/integrations`: providers with model, endpoint, `keyHint` (last four characters), which is in use.
- `PUT /api/tenants/:id/integrations/:provider` `{ model, endpoint?, apiKey? }`: omitted `apiKey` keeps the saved key, `''` clears it.
- `DELETE /api/tenants/:id/integrations/:provider`: removing the provider in use falls back to the platform default.
- `PUT /api/tenants/:id/integrations/assistant` `{ provider: 'platform' | provider }`.
- `POST /api/tenants/:id/integrations/:provider/test`: one short request with the saved settings; returns `{ ok, problem }` where problem is `auth`, `model`, `rate`, `unreachable` or `failed`.

## Security

- Keys are encrypted with AES-256-GCM before they are stored, with the workspace id and provider as additional
  authenticated data, so a stored key cannot be replayed for another workspace or provider. The key comes from
  `INTEGRATIONS_SECRET`; on Vercel without it, from a hash of the database owner password. No response, log or audit
  entry carries a key.
- `dashboard.tenant_integrations` (migration 011) is granted only to the control role, and its row-level security
  policy shows and accepts only the workspace the transaction names. The tenant role has no access.
  db/tests/integration_isolation.sql checks both.
- A workspace's Anthropic key gets its own SDK client, so keys never mix between workspaces.
- Workspace server addresses (Ollama, Azure OpenAI and any provider with a workspace endpoint) must be public HTTPS. Loopback, private, link-local and similar addresses are refused when
  saved and again before every request (`ALLOW_PRIVATE_LLM_ENDPOINTS=1` lifts this for local development only).
  Redirects are not followed and responses are capped at 2 MB.
- Choosing a provider other than the platform default sends questions and the (redacted) figures the assistant reads
  to that provider. The page says so.

## Data providers

Credentials for contact enrichment (Data hub, Apollo) live in the enrichment module's own table and API
(`/api/tenants/:id/enrichment/sources`). The Integrations page lists and edits them; until that module is deployed
the section says enrichment is not available.
