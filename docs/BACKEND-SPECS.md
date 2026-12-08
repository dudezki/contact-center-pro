# Backend specs

How the server is built and the rules every backend change follows. CLAUDE.md covers request handling and the
database roles in detail; this file is the architecture view, with pointers to the feature specs. Read it before
adding a provider, a table or an endpoint.

## Goal: provider-agnostic by design

The platform integrates many vendors (Anthropic, OpenAI, Google, Azure, Twilio, Telnyx, Vonage, Vapi, LiveKit,
Apollo, Ably) without the core depending on any of them. Three rules make that work:

1. **Standard interfaces in the core.** Core code (routes, agents, campaigns, the UI) speaks our own shapes: a
   provider-neutral voice profile, a call event, a synced number, a chat message. It never reads a vendor's fields.
2. **An adapter registry per category.** Each category has one registry that declares what a provider needs
   (credential fields, capabilities, webhook scheme) and one adapter per provider that translates between our
   shapes and the vendor's API. The UI renders forms from the registry, so a new provider needs no page change.
3. **Per-workspace choice.** A workspace picks its providers and brings its own keys in Settings → Integrations.
   Platform defaults (env vars) are only the fallback. Switching provider is a setting, not a code change.

### The registries

| Category | Registry and adapters | Interface | Spec |
| --- | --- | --- | --- |
| Language models | `server/providers.ts` (declarative JSON definitions, versioned, rollback), wire formats in `server/llm.ts` | `anthropic-messages` or `openai-chat` format; base URL, auth, headers and usage paths are data | docs/14-model-providers.md |
| Workspace LLM keys | `server/integrations.ts` | encrypted key per workspace and provider | docs/10-tenant-settings.md |
| Telephony | `telephonyProviders` + `adapters` in `server/telephony-providers.ts`, used by `server/telephony.ts` | `Adapter = { test, numbers, verify }` returning `SyncedNumber[]` and `Verdict` with `CallEvent[]` | docs/16-telephony.md |
| Voice backends | `backends` in `server/voice-backends.ts`; Vapi in `server/vapi.ts` | compiled `cc.voice-agent/v1` profile in; browser grant, barge grant, outbound dial out | docs/15-voice-agent.md |
| Data enrichment | `providers` in `server/enrichment.ts` (Data Hub, Apollo) | name, email and company in; normalised fields out, reviewed field by field | docs/10-enrichment.md |
| Realtime | `server/realtime.ts` (Ably) behind `server/outbox.ts` | `emit(channel, name, data)` | docs/11-live-updates.md |

### `cc.voice-agent/v1`

Every voice agent keeps one provider-neutral document (`server/voice-profile.ts`): identity, language, tone,
disclosure, inbound greeting, outbound opening and voicemail, goal, instructions, knowledge, guardrails, handoff,
closing, limits and optional model names. It is validated on save and compiled once; each voice backend receives
the same compiled result. Moving an agent from LiveKit to Vapi changes the backend setting, not the profile. Vapi
can also link a workspace's own Vapi assistant and apply our profile as `none`, `append` or `replace`
(migration `026_vapi.sql`).

### Assistants = agents, Telephony = capabilities

- **Assistants** (`/workspaces/<id>/agents`, `server/agents.ts`, docs/13-ai-layer.md) holds *the agents*: one list,
  each with a type-specific profile, its voice profile, Gatekeeper role and simulator.
- **Settings → Integrations → Telephony** (`web/VoiceSettings.vue`, `web/Telephony.vue`) holds *the capabilities
  they use*: carriers and numbers, the voice backend, the SIP outbound trunk, your own LiveKit.
- Do not mix them: no carrier settings on an agent, no agent settings on the Telephony tab.
- **Agents have no data access of their own.** An agent's tools are its setup intersected with the caller's role
  and plan, and run as the caller in the caller's transaction. Outbound calls happen only inside campaigns.

### Bring your own LiveKit

A workspace can run voice in its own LiveKit Cloud project: it saves its LiveKit URL, key and secret (encrypted),
deploys the published worker image `ghcr.io/dudezki/contact-center-voice-agent` there, and the worker calls our
API with a workspace worker credential plus `X-Voice-Workspace` (`server/voice.ts`). Without one, the platform's
LiveKit project and shared worker are used (`LIVEKIT_*`, `VOICE_AGENT_NAME`). `liveKitFor()` in
`server/voice-backends.ts` decides which. See docs/15-voice-agent.md, "Bring your own LiveKit".

## Adding a provider adapter

1. **Pick the category** from the table above. If none fits, discuss a new registry with Lucky before building
   one: a new category is an architecture decision.
2. **Add the registry entry**: label, kind, capabilities, credential fields (`secret: true` for anything
   sensitive, a validation `pattern` and length cap on every field), and for webhooks the signature scheme and
   setup text.
3. **Write the adapter** in the category's module or its own module (like `server/vapi.ts`). Translate only
   between our interface and the vendor's API. Rules:
   - Base URL from a `*_BASE_URL` env override with the real URL as default (`VAPI_BASE_URL`, `APOLLO_BASE_URL`,
     `ANTHROPIC_BASE_URL` …), so checks run against `tests/mock-anthropic.ts`. Extend that mock with the
     vendor's endpoints. Checks never call real providers.
   - Outbound HTTP through the category's guarded client (timeouts, `redirect: 'error'`, public HTTPS only for
     tenant-supplied hosts).
   - Verify every inbound webhook signature with a constant-time comparison before parsing the body; reject
     unsigned or stale events.
   - Throw the category's problem type (for example `TelephonyProblem`) with a stable code; never forward the
     vendor's raw error text or credentials to the browser.
   - Slow vendor calls run outside the request transaction (CLAUDE.md, "Request handling").
4. **Add a unit test** next to the category's tests (`tests/telephony.test.ts`, `tests/basic.test.ts` …) and an
   end-to-end step in `tests/dashboard.test.ts` if it adds an endpoint.
5. **Update the category's spec doc** and the provider list in HANDOFF.md.

No migration is needed for a new provider in an existing category: provider keys are checked in code.

## Authorization: enforced on the server

- Roles and actions: `server/policy.ts`. Roles are `admin, manager, supervisor, quality, agent, viewer, hr,
  finance`; each maps to a list of actions, and each action may need a plan module.
- Every handler calls `context(db, tenant, actor, action)` (or `platform(db, actor, grant)` for platform routes)
  before touching data. It checks active membership, locks the tenant, checks tenant and subscription status,
  filters by plan modules and enters the tenant.
- **404** when the tenant or object is outside the caller's scope (including an agent's unassigned record), **403**
  when the caller is in the tenant but lacks the permission or module. Denials are audited.
- Finer rules live in the handler, not the UI: a manager edits only their own campaigns, barge is allowed only for
  the agent's `reports_to` manager or the AI agent's owner. The UI hides what a role cannot do, but hiding is not
  authorization.
- Writes need the app origin, `x-dashboard-action: 1` and a size-capped JSON body. Validate every input field
  (type, length, pattern, enum) before use.

## Tenant isolation

Defence in depth, described in CLAUDE.md and docs/02-authorization-isolation.md: each request is a transaction as
`dashboard_control`; `enterTenant()` sets `dashboard.tenant_id` and switches to `dashboard_tenant`; RLS policies
filter every tenant table. The runtime login `dashboard_runtime` has no privileges of its own, and the server
refuses to start if it can bypass RLS. Credentials are AES-256-GCM encrypted with `INTEGRATIONS_SECRET` and never
sent to the browser (only a hint such as the last four characters).

## Migrations

- Forward-only SQL in `db/migrations/NNN_name.sql`, applied once each in filename order by `scripts/migrate.ts`.
  Several files may share a number (`024_*`, `025_*`, `026_*`); never renumber or edit a pushed one.
- **Next free number: 027.** Claim it in HANDOFF.md when you push the first commit that uses it.
- **Idempotent and additive.** Vercel preview builds migrate the production database while production still runs
  the old code. Use `IF NOT EXISTS`, `DO $$ … IF NOT EXISTS (SELECT FROM pg_constraint …)`, and never drop or
  rename a column in the same release that stops using it.
- Every new tenant table has `tenant_id`, a composite primary key or foreign keys that include `tenant_id`, RLS
  enabled with a policy on `current_setting('dashboard.tenant_id')`, grants for the right role only, and an
  isolation test in `db/tests/*_isolation.sql` registered in `scripts/check-local.sh`.
- Open every migration with a comment that says what it is for and why it is safe to re-run.

## People: persons, users, employees, contacts

- `dashboard.persons` (migration 026) is the **central record for a human who works here**: full, first and last
  name, work email and phone, avatar. It is platform-wide and readable only by `dashboard_control`, after the server
  has checked membership and permission (`server/hr.ts`).
- `dashboard.users` (sign-ins) and `dashboard.hr_employees` (HR records, per workspace) each reference it through
  `person_id`. One person can be a sign-in and an employee. A trigger gives every new user a person, so
  `users.person_id` is always set; `/api/me` returns `firstName` from it.
- `dashboard.people` is **CRM contacts** (customers and prospects), a different thing, tenant-scoped. The names
  differ on purpose.
- Rule (Lucky): the person is the central record; employees and users point at it and do not copy its fields. New
  code reads names from the person.
- **Display names.** Anything a person reads (lists, drawers, avatars, notifications, chat, activity, exports,
  assistant answers, LiveKit participant names) names a member by the person's `full_name`, never by the sign-in
  (`users.subject`) or an id. Use `server/names.ts`: `displayName('u')` is the SQL expression (the person's name,
  falling back to the sign-in only when the person has none) for any query that already reads `dashboard.users`,
  and `memberNames(db, tenant)` maps a workspace's user ids to names. Both need the control role, like any read of
  `users` or `persons`, after `policy.context` has checked the caller. An id that is not in the workspace is shown
  as "Former member". The authenticated `Actor` carries `name` beside `subject`; use `actor.name` in text.
  APIs that return members say `name`; they also return `subject` only where the sign-in itself is the information
  (the Members roster, member profile, HR employee, Dialer settings, platform grants). Teams show `teams.name`,
  CRM contacts `people.full_name`.
- Demo sign-ins without an HR record get synthetic full names from `scripts/seed-names.ts` (idempotent; it renames
  only a person that still has the name the sign-in trigger derived), wired into `scripts/seed.ts`,
  `scripts/vercel-db.ts` and `scripts/local-setup.ts`. Northstar staff get theirs from `scripts/seed-hr.ts`.

## Field change audit

- Two kinds of audit exist. `audit()` in `server/db.ts` writes `dashboard.audit` for every privileged action and
  every denial (actor, tenant, action, outcome, correlation id, target).
- **Field history** records each changed field with its old and new value, who changed it and when, append only:
  `dashboard.contact_field_changes` (migration 024, CRM contacts, with a correlation id) and
  `dashboard.hr_field_changes` (migration 026, HR profiles). Enrichment keeps its own history in applied
  `enrichment_proposals`; the contact page merges both.
- Every update handler that changes a profile field writes one row per changed field in the same transaction, and
  skips unchanged values (the tables `CHECK` old ≠ new). A new editable field must be added to the table's field
  `CHECK` list by a new migration. Values are capped at 254 characters.

## Approvals (held writes)

- A handler that a workspace can put under approval calls `holdForApproval` (server/approvals.ts) after validation
  and before writing, and returns its `Held` result. The route answers **202**; nothing is written. The module
  registers what it offers at the end of its own file (`register()` in server/approval-registry.ts). See
  docs/27-approvals.md, "Covering a module".
- A record with a pending request is locked: every write path for it calls `assertUnlocked` and answers 409
  `record_locked`. Keep that true when adding a new write path to a covered record.
- Approved changes are applied by re-running the module's handler as the requester, never by writing the tables
  directly. Change what a handler's body means → bump the entry's `version`.

## Realtime (Ably)

- Inside a transaction, call `emit(channel, name, data)` from `server/outbox.ts`. Events are collected and sent
  only after `COMMIT`, so a rolled-back change never reaches a browser.
- Channels (`server/realtime.ts`): `t:<tenant>:all`, `:floor`, `:u:<user>`, `:call:<call>`, `:pulse`, and presence
  on `:online`. Browsers get short-lived Ably token requests signed by the server, limited to the channels their
  role may read. Most events are signals with no data, and the browser re-reads the page's endpoint, which
  authorizes as usual. Events that carry data (`floor`, `barge`, `notification`) go only to channels whose
  subscribers would get the same data from the API, and payloads over 60 KB become `{ stale: true }`.
- Without `ABLY_API_KEY` the frontend polls. Every live feature must still work by polling.
- On Vercel there are no timers: the export worker and the demo simulator run, throttled, just before API responses
  (`server/vercel.ts`).

## Errors, secrets and logging

- Throw `reject(status, code)` / `HttpError`; codes are stable snake_case strings the UI maps to messages.
- Never log credentials, tokens, phone numbers or message bodies. Assistant tool results strip phone numbers,
  emails and internal ids and are size-capped; guardrails are enforced in code, not in prompts.
