# Model providers

The language model platforms the product can call (Anthropic, OpenAI, Google AI, Microsoft Azure OpenAI, Ollama,
and any other that speaks one of the two supported protocols) are rows in a registry, not code. When a platform
changes its endpoint, its API version or a header, a platform admin changes the provider's definition in the
Platform console and every workspace uses it from its next request, with no deploy.

- Tables: `dashboard.model_providers` (key, label, on or off, current version) and
  `dashboard.model_provider_versions` (every saved definition, with a note, who saved it and when). Migration
  016 adds them and seeds the five built-in providers as version 1.
- Code: `server/providers.ts` (validation, versions, platform API, platform usage), `server/llm.ts` (the two
  wire protocols, driven by the definition), `server/integrations.ts` (workspace keys and endpoints),
  `server/agent-contract.ts` (the provider-neutral execution request and adapter capability boundary).
- Page: Platform console, Model providers (`/platform/models`), for the `platform_admin` grant.

## Definition

A definition is JSON, at most 12 KB. It holds no credentials: each workspace's key stays encrypted in
`tenant_integrations` (docs/10-tenant-settings.md).

| Field | Meaning |
| --- | --- |
| `format` | `anthropic-messages` or `openai-chat`: which of the two built-in protocols to speak. Message, tool and file translation for each lives in server/llm.ts. |
| `endpoint` | `fixed`: everyone calls `baseUrl`. `tenant`: each workspace enters its own server or resource address. |
| `baseUrl` | For `fixed`. Public HTTPS only, checked when saved and again before every request. |
| `path` | Appended to the base URL. `{model}` is replaced with the model, for providers such as Azure OpenAI that put the deployment in the path. The Anthropic format ignores it (its SDK sets the path). |
| `query` | Query parameters, such as Azure's `api-version`. |
| `auth` | `{ "type": "bearer" }`, `{ "type": "header", "header": "api-key" }` or `{ "type": "none" }`: how the workspace's key is sent. |
| `headers` | Extra static headers. Credentials and transport headers (`Authorization`, `Cookie`, `Host`, `x-api-key`, `api-key`, …) are refused. |
| `body` | Extra request parameters, such as `{ "temperature": 0.2 }`. Keys the server sets (`model`, `messages`, `tools`, `tool_choice`, `system`, `stream`, `max_tokens`, …) are refused. |
| `modelInBody` | Whether `model` goes in the request body (false for Azure, where the deployment is in the path). |
| `keyRequired` | Whether a workspace must save a key. |
| `models` | A fixed list workspaces choose from, or `null` for any name the provider accepts. |
| `suggestedModel` | Shown as the example in Settings, Integrations. |
| `pdfInput` | Whether PDF attachments are sent to the model or described as unreadable. |
| `usage` | Dot paths to token counts when a provider reports them somewhere unusual, such as `{ "input": "meta.tokens.in" }`. |

Environment overrides for local checks still apply: `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, `GOOGLE_AI_BASE_URL`,
`OLLAMA_BASE_URL` (replaces every workspace's Ollama address, for both the OpenAI-compatible path and the native
agent chat backend) and `ALLOW_PRIVATE_LLM_ENDPOINTS=1` (loopback and private addresses, for the check script only).

## Ollama as the assistant chat backend

Besides its registry entry, Ollama has one adapter of its own, `server/ollama.ts`, registered with the execution
contract as `ollama` next to `language-model` (`server/chat-backends.ts`). A workspace admin turns it on per
workspace in Settings, Integrations as the default or fallback chat backend for assistants
([10-tenant-settings.md](10-tenant-settings.md), "assistant chat backend"). It calls Ollama's native
`POST /api/chat` (no streaming) because only that API takes `options.num_ctx`: it is sized to the prompt (about three
characters a token plus room for the reply, a power of two from 8,192 to 32,768), so a compiled agent profile with
campaign documents is not silently cut by Ollama's small default window. The registry definition does not drive this
adapter; editing Ollama's definition changes only the OpenAI-compatible path. Errors map to the same problem kinds
(`auth`, `model`, `rate`, `unreachable`, `failed`), which is what lets a failed backend hand over to the next model.

## More models per connection

A provider that takes any model name (Ollama, OpenAI-compatible servers, Azure deployments) keeps one **default
model** and any number of **further models** (up to 100, migration 045 `tenant_integrations.extra_models`). An admin
adds them in Settings, Integrations, in the provider's drawer under "More models": typed by hand, or, for Ollama,
picked from **Find models on the server**, which reads the saved server's `GET /api/tags` (a local server's pulled
models, or what Ollama Cloud offers the key), or, for an OpenAI-compatible gateway in front of Ollama with no
`/api/tags`, its `GET /v1/models` (with the saved key) through `GET /api/tenants/:id/integrations/ollama/models`. That call is
admin-only (`settings`), audited as `integration.list_models`, runs outside any transaction like the connection test,
and saves nothing.

The further models are offered wherever a person picks a model: the Command Center's message box (everyone who can
use the assistant; the server accepts only a saved model, `model_not_available` otherwise) and the assistants' agent
form (suggestions; any name still works there, as before). Providers with a fixed list, such as Anthropic, keep
using it and take no further models (`invalid_models`). Saving without `models` keeps the stored list.

One key serves every model of a connection. Ollama Cloud's own API (`https://ollama.com`) names cloud models without
the `:cloud` / `-cloud` tag a local Ollama server uses to route them (`glm-5.3-flash:cloud` locally is
`glm-5.3-flash` there), so when the saved server is Ollama Cloud the tag is dropped before the request
(`wireModel`, server/integrations.ts); names saved either way work. A model the provider does not offer is reported
as `assistant_model_unavailable` ("the provider doesn't offer that model"), separately from a rejected key
(`assistant_misconfigured`).

## Versions, rollback, on and off

- Every save is a new version and becomes current. A save names the version it was based on, so two admins
  editing at once get `provider_changed` instead of overwriting each other.
- Restore makes an older version current again.
- Turning a provider off hides it from Settings, Integrations; workspaces using it answer with the platform
  default, and agents skip it in their model lists. Turning it on restores both.
- A new key creates a new provider, which workspaces can set up straight away.
- Every change is audited (`model_provider.create`, `.update`, `.rollback`, `.enable`, `.disable`, `.test`).

## Test

The editor's Test sends one short message with no tools and no workspace data, using the definition as it is in
the editor (saved or not) and a model, address and key typed for the test. None of them is stored. The result is
connected, rejected key, rejected model, rate limited or no answer.

## Usage

`dashboard.ai_layer_usage` records tokens per day, workspace, agent (or the Command Center), provider, model and
person. Workspace admins see their own on the Assistants page (by agent, by model, by person); platform admins see
30-day totals across workspaces by workspace, by provider and model, and by day at `/platform/usage`. Only counts
are kept, never questions or answers. Prices per model, and so costs, come later.

## API (platform_admin only)

| Endpoint | Purpose |
| --- | --- |
| `GET /api/platform/model-providers` | Providers with their current definition, version count and how many workspaces use each |
| `GET /api/platform/model-providers/:key` | The provider and its last 50 versions |
| `PUT /api/platform/model-providers/:key` | `{ label, definition, note?, expectedVersion? }`: create, or save a new version |
| `POST /api/platform/model-providers/:key/rollback` | `{ version }` |
| `PUT /api/platform/model-providers/:key/active` | `{ active }` |
| `POST /api/platform/model-providers/:key/test` | `{ definition?, model, endpoint?, apiKey? }` → `{ ok, problem }` |
| `GET /api/platform/ai-usage` | 30-day totals by workspace, by provider and model, and by day |

## Why not LangChain

The server needs two wire protocols, a tool loop that runs every tool as the person asking, and usage counts it
controls. Each of those is a few hundred lines here, with no framework between the permission model and the
provider, and new providers are data rather than new dependencies.
