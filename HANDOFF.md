# Handoff (2026-11-29)

This is where the project stands, how it is built, and what is left. All Claude work is merged to `main` (last PR #36). Production deploys from `main` at https://contact-center-pro.vercel.app.

## Run it

```sh
npm ci
npm run local        # Docker Postgres on 127.0.0.1:55432, writes .env, migrates, seeds once, builds, starts
```

Open http://127.0.0.1:4173. Sign-ins are in `.local/demo-accounts.json`. `npm run local:reset` wipes the database. Details: [docs/18-run-locally.md](docs/18-run-locally.md). Manual setup without Docker: README, "By hand".

Checks: `npx vue-tsc --noEmit`, then `npm run build && CHECK_BROWSER=1 scripts/check-local.sh` (26 tests, temporary Postgres cluster, headless Chrome). **check-local.sh does not build the web app**: without `npm run build` first it tests a stale `dist/` and fails on unrelated browser steps. initdb refuses root, so run it as a normal user with a UTF-8 locale (`LANG=C.UTF-8`).

## Stack

- Vue 3 + Vite + Tailwind (`web/`), no Pinia: state lives in components and `web/api.ts`. No native `<select>`: use `web/UiSelect.vue`.
- Node 24 TypeScript API run directly by node (`server/*.ts`, no build step on the server). `server/app.ts` is the router; `server/vercel.ts` wraps it for Vercel.
- PostgreSQL 16 with row-level security (`db/migrations/NNN_*.sql`, applied in filename order by `scripts/migrate.ts`). Next free migration: **027** (024 Finance, contact field changes and evaluation clips; 025 HR and call samples; 026 persons and HR profile, Vapi). Shared prefixes are fine; never renumber a pushed one.
- Voice worker: `agent/` (LiveKit Agents for Node, its own package and Dockerfile).

## Architecture

- **Tenant isolation everywhere.** Requests run in a transaction as `dashboard_tenant` with the workspace set; RLS scopes every row. Admin-only and cross-tenant lookups switch to `dashboard_control` (`enterControl`) or use `SECURITY DEFINER` functions. The web login is `dashboard_runtime`, which has no privileges of its own. Never return provider credentials to the browser; secrets are AES-256-GCM encrypted with `INTEGRATIONS_SECRET` (server/secrets.ts).
- **Vendor-agnostic adapters.** A new provider is one registry entry plus one adapter:
  - Model providers: declarative JSON definitions with versions (`server/providers.ts`, docs/14). Workspace LLM keys: `server/integrations.ts`, `server/llm.ts`.
  - Telephony providers (Twilio, Telnyx, Vonage, Vapi, ACS, LiveKit, Sandbox): `server/telephony-providers.ts`, `server/telephony.ts`, docs/16-telephony.md. Call routing, audio and carrier dialing are still simulated.
  - Voice backends: `server/voice-backends.ts` (LiveKit; Vapi for phone calls). Agents are configured only in the provider-neutral `cc.voice-agent/v1` profile (`server/voice-profile.ts`); the UI and core never use provider fields.
  - **Adding a voice platform:** add a `backends` entry in `server/voice-backends.ts`, then an adapter module (like `server/vapi.ts`) that translates the compiled `cc.voice-agent/v1` profile into the platform's format and implements the browser grant and outbound test call (or refuses them). Extend `tests/mock-anthropic.ts` with the platform's API and route it through a `*_BASE_URL` override. No change to the agent UI or `server/agents.ts`.
- **AI Layer vs Telephony (Lucky's rule).** The AI Layer (`/workspaces/:id/agents`, `server/agents.ts`, docs/13) holds *the agents* in one list (voice agents are rows with a call chip; *New Gatekeeper* at the top; Make Gatekeeper on the agent's page), each agent's voice profile (`cc.voice-agent/v1`, `server/voice-profile.ts`, `web/AgentVoice.vue`) and its simulator (`web/AgentSimulator.vue`). Settings → Integrations → Telephony holds *the capabilities they use*: voice backend, SIP outbound trunk, the "Your own LiveKit" worker setup (`web/VoiceSettings.vue`). Do not mix them. Agents never get data access of their own: their tools are the setup intersected with the caller's role and plan, run as the caller.
- **Voice agent.** Worker API in `server/voice.ts` (bearer `VOICE_AGENT_SECRET` or a workspace's worker credential plus `X-Voice-Workspace`; HMAC start and session tokens). Outbound calls happen only inside campaigns. Bring your own LiveKit: a workspace deploys the published image `ghcr.io/dudezki/contact-center-voice-agent` (built by `.github/workflows/voice-agent-image.yml`) into its own LiveKit Cloud project. docs/15-voice-agent.md.
- **Realtime.** Ably (`server/realtime.ts`, docs/11-live-updates.md): tenant, role and user channels with server-issued tokens; presence on `t:<tenant>:online`. Polling remains the fallback when `ABLY_API_KEY` is unset. On Vercel, the demo simulator and export worker run piggybacked on API requests.
- **Finance** (`server/finance.ts`, `web/Finance.vue`, docs/19): `finance` role, agent qualifying points derived from calls, conversations and scorecards, incentive quotes (draft, approved).
- **HR basics** (`server/hr.ts`, `web/Hr.vue`, docs/19-hr.md): directory, onboarding and signing, team signing, weekly schedules; `hr` role, demo sign-in `ns-hr`.
- **Global dialer** with a credit ledger (append-only), caller IDs, international rules: `server/dialer.ts`, docs/17.

## Environment variables

Local: written by `npm run local` (see docs/18). Others, all optional unless noted:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` (required), `DATABASE_ADMIN_URL`, `RUNTIME_PASSWORD`, `PG_POOL_MAX` | Database. On Vercel the Neon integration's `POSTGRES_URL*` / `DATABASE_URL_UNPOOLED` are used. |
| `HOST`, `PORT`, `APP_ORIGIN` | Server address and allowed origin. |
| `DEMO_AUTH`, `DEMO_AUTH_PUBLIC`, `DEMO_SIMULATION` | Synthetic sign-in, shared demo password on the public demo, simulated call floor. |
| `INTEGRATIONS_SECRET` | Encrypts workspace credentials. |
| `ANTHROPIC_API_KEY` (+ `*_BASE_URL`, `ALLOW_PRIVATE_LLM_ENDPOINTS`) | Platform default for the Command Center. |
| `ABLY_API_KEY` | Live updates. |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_CSP_ORIGINS` | Platform LiveKit project. |
| `VOICE_AGENT_SECRET`, `VOICE_AGENT_NAME`, `VOICE_AGENT_IMAGE`, `VOICE_*_MODEL`, `VOICE_TTS_VOICE` | Voice worker. Production uses `VOICE_AGENT_NAME=connect-agent` (the shared agent in the contact-center-demo LiveKit project). |

Never commit real values. If one is committed, rotate it.

## Deploy

Vercel project `contact-center-pro` (team lucky-john-faderons-projects) builds every push; `main` goes to production. The build (`npm run build:vercel`, `scripts/vercel-db.ts`) migrates the Neon database, updates `dashboard_runtime` and seeds once. **Preview builds migrate the same production database**, so pick a migration number before the first push, never rename a pushed migration, and keep migrations idempotent.

## Open items

1. **Make the GHCR package public** (GitHub → Packages → contact-center-voice-agent → Package settings → Change visibility). Tenants' LiveKit Cloud cannot pull it until then.
2. **Voice-safe agent tools** are not built. Needs worker changes in both `agent/` and the shared `connect-agent` (repo contact-center-demo). Lucky has not said which tools.
3. **The "/audience" question** on agent pages is still open: it was unclear whether Lucky meant the agents URL path, `/ai-layer`, or a per-agent "who may use it" setting.
4. **Newer screens were not checked in a real browser against production** (voice settings, BYO LiveKit guide, agent simulator window). They pass the local Chrome check only.
5. **Agent types (Lucky, 2026-11-30), not built yet.** Each agent type gets its own profile on the shared `/agents/<slug>` layout: voice agents a native Voice section (voice, language, turn-taking and interruption, greeting, Gatekeeper/inbound role, outbound only in campaigns, simulator) from `cc.voice-agent/v1`; data/chat agents keep their tools sections. Today the type is implied by the saved voice direction; there is no explicit type field yet.
6. Live carrier dialing, inbound call routing and audio are still simulated (Telephony, dialer, campaigns).
7. No real identity provider; sign-in is synthetic.

## Conventions

- Lucky prefers Node/TS, explaining significant architecture choices before building, and vendor-agnostic adapters.
- UI: compact, edge-to-edge tables with 44px rows and sticky headers; on phones each table row becomes a card. In-cell dropdowns are borderless and fill the cell. Profile records get slug pages (`/contacts/ana-cruz`); summary rows open a right-side drawer. The user menu is pinned to the bottom of the sidebar. On mobile, extra tabs go in a More menu. Human/AI agent type is an icon with a tooltip. New integration categories are a new Integrations tab. Every colour uses a token from `:root` in `web/style.css` (light and dark).
- Docs live in `docs/NN-*.md`; update the relevant one with each change.
- Codex commits straight to `main` as Lucky. Pull `main` before starting.
