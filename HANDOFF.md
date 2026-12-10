# Handoff (2026-12-09)

This is where the project stands, how it is built, and what is left. Production deploys from `main` at https://contact-center-pro.vercel.app.

Two standing references sit beside this file: [docs/UI-STANDARDS.md](docs/UI-STANDARDS.md) (Lucky's UI conventions) and [docs/BACKEND-SPECS.md](docs/BACKEND-SPECS.md) (provider-agnostic architecture, RBAC, migrations, people model, field audit, realtime, how to add a provider adapter).

## Handover to OpenCode (2026-12-09 to 2026-12-10)

Claude Code is paused until its usage resets on **2026-12-10**. OpenCode carries the work until then; this section is what it needs, and Claude picks up from it afterwards. Lucky is the owner and the only one who approves merges.

**Where things stand (2026-12-09)**

- Production (`main`, https://contact-center-pro.vercel.app) runs everything up to #74: configurable approvals (#71, #72, migration 048), HR attendance, DTR, shifts, night differential and pay periods (#70, migration 049), `serve.sh` with its terminal dashboard (#73, #74). Demo logins are emailed through Gmail SMTP (#68, #69).
- **#75 (merged):** approval notices in the header bell (migration **050**). Requests opened by SQL (seed, demo copies, HR backfill) notify through it. 051 is taken (`051_schedule_templates.sql`), so the next free migration is **052**.
- No other PR is open.

**How to work here**

- **Never work in the main checkout** (`/Volumes/MACBAK/Projects/contact-center-pro`). It sits on an older branch (`codex/ollama-models`) with someone else's uncommitted edits (AGENTS.md, CLAUDE.md, docs/README.md, web/ContactPage.vue, web/style.css, docs/CHARTER.md, docs/PLANNER.md and untracked folders). Do not edit, commit, stash or switch branches there.
- Start each task in its own worktree from the latest main: `git fetch origin main && git worktree add -b codex/<topic> .claude/worktrees/<topic> origin/main`. Push the branch and open a PR with `gh pr create`. **Merge only on Lucky's explicit word**, then wait for the production status on the merge commit (`gh api repos/dudezki/contact-center-pro/commits/<sha>/statuses --jq '.[0].state'`) and check `https://contact-center-pro.vercel.app/api/config` returns 200.
- Preview builds migrate the **production** database: choose the migration number before the first push, never rename a pushed one, keep every migration re-runnable.
- Never type, ask for or print secrets (API keys, passwords, `.env` values, `.local/demo-accounts.json`). Lucky sets them.
- Run it: `./serve.sh` (latest main, in `.claude/worktrees/main-local`) or `./serve.sh --here`. Port 4173 may already be in use by Lucky's own run; then test on another port: `PORT=4176 APP_ORIGIN=http://127.0.0.1:4176 node --env-file-if-exists=.env server/index.ts` after `npm ci && npm run build`, with `.env` and `.local` symlinked from the main checkout so the database password matches.
- Full check, in a clean environment (the shell otherwise inherits the running app's database and demo settings): `npm run typecheck && npm run build`, then `env -i PATH="$PATH" HOME="$HOME" USER="$USER" LANG=C.UTF-8 LC_ALL=en_US.UTF-8 TMPDIR="${TMPDIR:-/tmp}" CHECK_PORT=4177 scripts/check-local.sh`. Without the locale the temporary Postgres refuses to start; without `USER` the seed fails. Three tests already fail on main (call center modules, live updates, voice agent); anything else is new.
- macOS writes `._*` files on this external volume. Inside `.git` they make git print "non-monotonic index"; delete them with `find .git -name '._*' -delete`.

**Context: graphify**

- A code knowledge graph is in `graphify-out/` (git-ignored) in the main checkout: about 4,600 nodes from the code, docs and SQL migrations. Git hooks rebuild it after each commit, checkout, merge and rebase in any worktree (code only, no AI calls).
- Before grepping or reading files for a codebase question, ask the graph: `graphify query "<question>"`, `graphify explain "<symbol or file>"`, `graphify path "<A>" "<B>"`, `graphify affected "<symbol>"`. Then read only the lines it points to. In a fresh worktree, run `graphify update .` first.
- OpenCode has the graphify skill (`~/.config/opencode/skills/graphify`), its rules in `~/.config/opencode/AGENTS.md`, and a plugin (`.opencode/plugins/graphify.js` in the main checkout) that reminds you of the graph before the first shell command.

**Known gaps worth knowing before you touch approvals or HR**

- A pending request whose module's data shape changes closes as outdated; there is no upgrade hook (docs/27-approvals.md).
- Bell notices for HR kinds read "asked to add a leave" / "asked to add an overtime", the engine's generic wording. Better per-kind wording needs a title hook in `registerKind` and the same change in migration 050's SQL function.
- Ably returns `realtime_publish_failed 401` in production: the key needs checking by Lucky. Without live updates the bell polls every 30 seconds.
- `RESEND_API_KEY` and `EMAIL_FROM` are unused since email moved to Gmail SMTP; removing them is Lucky's call.

## Current state and open PRs

**2026-12-08 (branch `codex/hr-attendance`, off `main`, migration 049):** HR attendance and pay. In-app time clock and DTR (`/time-clock`, everyone but viewers), the Attendance board for leads and HR (`/attendance`), late/undertime/overbreak/overtime with a minimum, night differential split from overtime, leave, corrections and overtime decided in the approvals inbox (request kinds `hr.leave`, `hr.dtr_correction`, `hr.overtime`; by default the person's manager or HR approves; the `hr` role gains `approvals`), shift templates, rosters and overnight shifts on the Schedule, configurable rules per workspace with Philippine Labor Code defaults (`/hr-rules`), pay periods with timesheets, hourly rates, lock/reopen and CSV (`/pay-periods`). New actions `timeclock`, `attendance`, `attendance_approve`, `payroll`, `payroll_manage`. Migration 049 (first shipped as 048, which it re-runs cleanly over) re-creates `dashboard.create_demo_tenant` from the 048_approvals version so demo copies include approval configuration and HR tables, and opens fresh requests for a copy's waiting HR items; it also backfills requests for waiting corrections and leave. Not built: holidays, gross-to-net payroll, payslips. Docs: docs/28-attendance-payroll.md.
**2026-12-08 (branch `codex/approvals`, off `main`, migration 048):** configurable approvals per workspace. Admins pick, per module record and action or field, which changes need sign-off (Settings → Approvals: Rules, Profiles, Groups). Every request opens on one page for all modules (`/approvals/<id>`, `web/ApprovalRequest.vue`); only its "What this request does" section comes from the module. Approval profiles are multi-step flows (any one or everyone per step, last step final, one default) with their own page. Held saves answer 202 and lock the record until decided; the final approval re-runs the module's handler as the requester. Covered: CRM contacts, companies, leads; Finance quotes and point rules; Members; Campaigns and campaign setup. HR plugs in after this merges as request kinds (`registerKind`/`submitRequest`: apply, reject, defaultApprovers), and adds `approvals` to the hr role then. Demo rules are seeded switched off. Docs: docs/27-approvals.md. If the HR branch also adds a migration, whichever merges second renumbers and re-adds the other's tables to `create_demo_tenant`.

**2026-12-07 (branch `codex/retire-overview-page`, off `main`, no migration):** the Overview page is retired. Analytics and the Command Center's live figures cover it. `/overview` redirects to Analytics, or to the Command Center without Analytics. The `overview` module, permission and endpoint stay as the base workspace access. The module shows as "Command Center" on the plan card and sign-in page, and the assistant's Overview source is now "Workload".

**2026-12-07 (merged as #54, no migration):** Analytics rebuilt on live data (calls, campaigns, lead stage events, scorecards, conversations) and levelled by role on the server: admin the workspace, manager and supervisor their team, quality scorecards only, agent their own work, viewer totals. Quality analysts and agents now have the `analytics` permission. Out-of-scope campaign or agent filters are 404s. New page `web/Analytics.vue` with a stacked calls chart (`web/AnalyticsChart.vue`), chart tokens `--viz-*` in `web/style.css`. Overview no longer serves Analytics. Open decision: a manager or supervisor with no reports and no managed campaigns (Beacon CX's jordan) now sees an empty team instead of every conversation. Docs: docs/25-analytics.md.

**2026-12-07 (branch `codex/chat-typing-unread`, off `main`, no migration):** chat typing indicator finished (a "stopped" signal, clearing when the typer leaves by presence, "<Name> is typing…" for screen readers, dots on minimized chat heads; `web/typing.ts`) and the unread badge on minimized chat heads documented. Typing needs live updates (Ably); without them nothing is sent or shown, on purpose. Docs: docs/16-chat-windows.md ("Typing indicator"), docs/11-live-updates.md.

**2026-12-01 (branch `codex/ai-layer-adapters`):** campaign knowledge and documents (031), agent avatars (032) and nicknames as the agents' display names (033), with more demo agents (Olivia, an outbound caller to link to a Vapi assistant); campaign header and "Staffed by" grid; Markdown editor for instructions; Lume logo and favicon; collapsible sidebar (icon rail with hover flyout menus, overlay scrollbar); one **New campaign** button with a channel menu (`web/campaign-channels.ts`: email, SMS and social are "Coming soon"); create forms in drawers; on/off switches (`web/UiSwitch.vue`) for "Who dials"; Chats drawer as edge-to-edge rows. UI rules added to docs/UI-STANDARDS.md: no inline forms, switches instead of tabs in forms.

Merged to `main` on 2026-11-30: sidebar plan card and first-name user menu (#38), HR basics (#39), contact page inline edit, field history and overflow tabs (#40), Finance incentives (#41), HR profile and the central `persons` table (#42), plus Codex's Vapi assistants, call samples, Quality clips and Call records (direct commits).

Everything above is merged to `main` except where a PR is named as open in the handover section.

## Run it

```sh
./serve.sh           # latest main in a worktree, live dashboard; --here runs this checkout
```

Open http://127.0.0.1:4173. Sign-ins are in `.local/demo-accounts.json`. `npm run local:reset` wipes the database. Details: [docs/18-run-locally.md](docs/18-run-locally.md). Manual setup without Docker: README, "By hand".

Checks: `npm run typecheck`, then `npm run build && CHECK_BROWSER=1 scripts/check-local.sh` (in a clean environment, see the handover section) (26 tests, temporary Postgres cluster, headless Chrome). **check-local.sh does not build the web app**: without `npm run build` first it tests a stale `dist/` and fails on unrelated browser steps. initdb refuses root, so run it as a normal user with a UTF-8 locale (`LANG=C.UTF-8`).

## Stack

- Vue 3 + Vite + Tailwind (`web/`), no Pinia: state lives in components and `web/api.ts`. No native `<select>`: use `web/UiSelect.vue`.
- Node 24 TypeScript API run directly by node (`server/*.ts`, no build step on the server). `server/app.ts` is the router; `server/vercel.ts` wraps it for Vercel.
- PostgreSQL 16 with row-level security (`db/migrations/NNN_*.sql`, applied in filename order by `scripts/migrate.ts`). Next free migration: **050**, or **051** once #75 (`050_approval_request_notices`) merges (048 `approvals`, 049 `hr_attendance`; 047 `demo_requests`, requested demos on the public site with a two-hour copy of Northstar, docs/26-demo-requests.md; 046 `record_photos`; 045 `integration_models`, any number of further models per connected provider, docs/14-model-providers.md; 044 `voice_session_history`, the conversation a browser call continues; 043 `companies`, company records linked to contacts with one primary each, docs/24-companies.md; 042 `industries`, each workspace's pick-list for a contact's Industry, docs/09-quick-view.md; 041 Ollama as the assistants' agent chat backend or fallback; 040 self-serve accounts and trials, docs/23; 037 direct message payloads; 038 `campaigns.archived_at` for archiving from the campaign lists; 039 `campaigns.demo_loop` keeps the seeded collections campaigns dialing) (027 configures the Vapi SIP bridge; 028 adds temporary persona fields; 029 consolidates behavior into one shared assistant instruction and removes Vapi prompt modes; 030 adds the unified AI and platform log, `dashboard.runs`; 031 campaign knowledge and documents; 032 agent avatars; 033 agent nicknames; 034 names the Northstar admin demo account, Lucky John Faderon; 035 adds the MQL lead stage, `lead_stage_events`, `customer_ratings` and incentive tiers; 036 reserves the campaign slugs `inbound` and `outbound` for the Campaigns Inbound and Outbound lists). `db/schema.sql` is the full schema after the last migration: regenerate it with `npm run db:snapshot` after adding one. Open PRs #43 and #44 add none. Shared prefixes are fine; never renumber a pushed one.
- Voice worker: `agent/` (LiveKit Agents for Node, its own package and Dockerfile).

## Architecture

- **Tenant isolation everywhere.** Requests run in a transaction as `dashboard_tenant` with the workspace set; RLS scopes every row. Admin-only and cross-tenant lookups switch to `dashboard_control` (`enterControl`) or use `SECURITY DEFINER` functions. The web login is `dashboard_runtime`, which has no privileges of its own. Never return provider credentials to the browser; secrets are AES-256-GCM encrypted with `INTEGRATIONS_SECRET` (server/secrets.ts).
- **Vendor-agnostic adapters.** Assistants owns agent purpose, one shared Instructions field, data tools and model selection. Settings → Integrations owns platform and AI-provider configuration. A new provider is one registry entry plus one adapter:
  - Model providers: declarative JSON definitions with versions (`server/providers.ts`, docs/14). Workspace LLM keys: `server/integrations.ts`, `server/llm.ts`.
  - Assistant chat backends: a workspace's Ollama connection can be the default or fallback model for agent chats (`server/chat-backends.ts`, adapter `server/ollama.ts` on Ollama's native `/api/chat`, migration 041, `OLLAMA_BASE_URL` for checks). Chat agents get the compiled `cc.voice-agent/v1` profile in chat form plus campaign context and the conversation so far (docs/13, "Chat backends").
  - Telephony providers (Twilio, Telnyx, Vonage, Vapi, ACS, LiveKit, Sandbox): `server/telephony-providers.ts`, `server/telephony.ts`, docs/16-telephony.md. Call routing, audio and carrier dialing are still simulated.
  - Voice backends: `server/voice-backends.ts` (LiveKit; Vapi for phone calls, `server/vapi.ts`). Agents are configured only in the provider-neutral `cc.voice-agent/v1` profile (`server/voice-profile.ts`); the UI and core never use provider fields.
  - Data enrichment: `server/enrichment.ts` (Data Hub, Apollo).
  - **Adding a provider:** docs/BACKEND-SPECS.md, "Adding a provider adapter". For a voice platform: a `backends` entry in `server/voice-backends.ts`, then an adapter module (like `server/vapi.ts`) that translates the compiled `cc.voice-agent/v1` profile and implements the browser grant and outbound test call (or refuses them); extend `tests/mock-anthropic.ts` behind a `*_BASE_URL` override. No change to the agent UI or `server/agents.ts`.
- **Assistants vs Telephony (Lucky's rule).** Assistants (`/workspaces/:id/agents`, `server/agents.ts`, docs/13) holds *the agents* in one list (voice agents are rows with a call chip, *New Gatekeeper* at the top, Make Gatekeeper on the agent's page), each with a type-specific profile, its voice profile (`cc.voice-agent/v1`, `server/voice-profile.ts`, `web/AgentVoice.vue`) and its simulator (`web/AgentSimulator.vue`). Settings → Integrations → Telephony holds *the capabilities they use*: voice backend, SIP outbound trunk, the "Your own LiveKit" worker setup (`web/VoiceSettings.vue`). Do not mix them. Agents never get data access of their own: their tools are the setup intersected with the caller's role and plan, run as the caller.
- **Voice agent.** Worker API in `server/voice.ts` (bearer `VOICE_AGENT_SECRET` or a workspace's worker credential plus `X-Voice-Workspace`; HMAC start and session tokens). Outbound calls happen only inside campaigns. Bring your own LiveKit: a workspace deploys the published image `ghcr.io/dudezki/contact-center-voice-agent` (built by `.github/workflows/voice-agent-image.yml`) into its own LiveKit Cloud project. docs/15-voice-agent.md.
- **Realtime.** Ably (`server/realtime.ts`, docs/11-live-updates.md): tenant, role and user channels with server-issued tokens; presence on `t:<tenant>:online`. Polling remains the fallback when `ABLY_API_KEY` is unset. On Vercel, the demo simulator and export worker run piggybacked on API requests.
- **Finance** (`server/finance.ts`, `web/Finance.vue`, docs/19): `finance` role, agent qualifying points derived from calls, conversations and scorecards, incentive quotes (draft, approved).
- **HR basics** (`server/hr.ts`, `web/Hr.vue`, docs/19-hr.md): directory, onboarding and signing, team signing, weekly schedules; `hr` role, demo sign-in `ns-hr`.
- **People model.** `dashboard.persons` (026) is the central record for a human who works here; `users.person_id` and `hr_employees.person_id` point at it, and `/api/me` returns `firstName` from it. `dashboard.people` is CRM contacts. Profile pages (`web/HrProfile.vue`) use the contact profile layout. People are shown by name everywhere, never by sign-in or id: queries use `displayName()` / `memberNames()` from `server/names.ts`, `Actor.name` is the signed-in person's name, and `scripts/seed-names.ts` gives the demo sign-ins without an HR record synthetic full names (docs/UI-STANDARDS.md, "People and teams are shown by name").
- **Field history.** Append-only `contact_field_changes` (024) and `hr_field_changes` (026), one row per changed field, shown on the profile page beside enrichment history.
- **Vapi** (`server/vapi.ts`, migration 026_vapi): an assistant can link a workspace's own Vapi assistant. The shared assistant instruction and Talk greeting override its provider prompt and first message; its model, tools and voice remain configured in Vapi. Calls become voice sessions with the provider call id and cost (`docs/19-vapi.md`).
- **Global dialer** with a credit ledger (append-only), caller IDs, international rules: `server/dialer.ts`, docs/17.

## Environment variables

Local: written by `npm run local` (see docs/18). Others, all optional unless noted:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` (required), `DATABASE_ADMIN_URL`, `RUNTIME_PASSWORD`, `PG_POOL_MAX` | Database. On Vercel the Neon integration's `POSTGRES_URL*` / `DATABASE_URL_UNPOOLED` are used. |
| `HOST`, `PORT`, `APP_ORIGIN` | Server address and allowed origin. |
| `DEMO_AUTH`, `DEMO_AUTH_PUBLIC`, `DEMO_SIMULATION` | Synthetic sign-in, shared demo password on the public demo, simulated call floor. |
| `INTEGRATIONS_SECRET` | Encrypts workspace credentials. Also keys the hashes in the sign-up rate limits. |
| `SELF_SERVE`, `RESEND_API_KEY`, `RESEND_BASE_URL`, `EMAIL_FROM` | Self-serve sign-up, email sign-in, password reset and trials (docs/23). |
| `ANTHROPIC_API_KEY` (+ `*_BASE_URL`, `ALLOW_PRIVATE_LLM_ENDPOINTS`) | Platform default for the Command Center. |
| `ABLY_API_KEY` | Live updates. |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_CSP_ORIGINS` | Platform LiveKit project. |
| `VAPI_WEBHOOK_ORIGIN` | Public HTTPS callback origin for the Vapi SIP bridge when the dashboard itself uses localhost. |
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
6. **Leftovers from #40:** server tests for contact field history, a local browser check of the contact page, and the duplicate Calling control on the contact page.
7. **Run the full check after merging #43 and #44.** `check-local.sh` was not run for #38, and the cloud threads may not have run it for every other PR (see each PR body).
8. HR and Finance have no plan module yet (any Enterprise workspace with the role sees them). Both are demo-basic; Lucky will extend them later. Customer ratings (CSAT) are recorded by staff only; a post-call survey integration writing `source = 'survey'` is not built (docs/19-finance-incentives.md).
9. Live carrier dialing, inbound call routing and audio are still simulated (Telephony, dialer, campaigns).
10. No external identity provider. Demo sign-in is synthetic; self-serve email accounts exist behind `SELF_SERVE=1` (docs/23, phase 1). Not yet on Vercel: install Resend from the Marketplace, set `EMAIL_FROM` and `SELF_SERVE=1`.
11. **Self-serve phases 2 and 3** (docs/23): the Enterprise sales inbox, Stripe billing for Pro, and deleting workspaces 30 days after a trial ends (the trial-ended page already promises 30 days).
12. **Profile pages for other maintained concepts** (Lucky, 2026-12-09: "all concepts like this should have profile"). Schedule templates and approval profiles have one. Still drawer-only setup screens to move to the three-column profile layout (docs/UI-STANDARDS.md, "Records: pages vs drawers"): approver groups and approval rules, point rules (Finance), teams (HR), telephony numbers and providers, model providers, HR rules and pay rates. A separate piece of work; none started.
13. **Organisation hierarchy and approval defaults (Lucky, 2026-12-10: "hierarchy plan and implementation for the approval defaults")** — scope updated from "deferred": build docs/30-approval-resolvers.md in order. PR A the chart data and defaults (Phase 1 of docs/29, sliced to serve approval defaults) with the HR › Org setup screen (Figma first); PR B resolver-based default approvers for the HR request kinds and branch-based attendance visibility; PR C profile resolver steps, escalation and delegation (plan-only until Lucky approves that slice). docs/29 stays the locked chart design; docs/30 is the resolver plan. The PR A screens were approved in Figma on 2026-12-10 (section "Organisation hierarchy — for approval"; the tree editor is a canvas, not a table — see docs/30). Subscription spend reporting was locked the same day as docs/29 decisions 30–35 (report-only per-unit attribution, no budgets or deductions, included by the starting tier, visible only to the top-level chart member — phase 5, backlog B-26). **PR A is built** (2026-12-11, migration 052, Settings › Organisation; see docs/29 "As built"): the chart stays inert until a workspace presses Confirm, and the Northstar sample chart is seeded unconfirmed. Next: PR B. The next free migration is 053.

## Conventions

- Lucky prefers Node/TS, explaining significant architecture choices before building, and vendor-agnostic adapters.
- UI: follow [docs/UI-STANDARDS.md](docs/UI-STANDARDS.md) (tables, mobile cards, dropdowns, sidebar and user menu, More tabs, profile layout, drawers, hover overlays, popovers, floating windows, the Assistants list).
- Backend: follow [docs/BACKEND-SPECS.md](docs/BACKEND-SPECS.md).
- Docs live in `docs/NN-*.md`; update the relevant one with each change.
- Work on a branch from the latest `main` and open a PR; Lucky approves every merge.
