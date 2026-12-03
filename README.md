# Lume: multi-tenant contact center platform

A full-stack contact-center app: a public marketing site with self-serve sign-up, and a multi-tenant workspace for calls, chat, campaigns, AI voice agents, CRM, quality, HR and incentives. Each workspace is isolated in PostgreSQL with row-level security. Every page you can open in the demo runs on synthetic data.

**[Live demo →](https://contact-center-pro.vercel.app)** Click "Explore the live demo" and pick any demo account. The sign-in picker fills in the password, and all data is made up.

![Public home page](docs/screenshots/home.png)

| Command Center (AI assistant over workspace data) | Dark mode |
| --- | --- |
| ![Command Center](docs/screenshots/command-center-light.png) | ![Command Center in dark mode](docs/screenshots/command-center-dark.png) |
| **Outbound campaigns with a live dialer** | **Call records** |
| ![Outbound campaigns](docs/screenshots/campaigns.png) | ![Call records](docs/screenshots/call-records.png) |
| **CRM contacts** | |
| ![Contacts](docs/screenshots/contacts.png) | |

## What it does

- **Multi-tenant workspaces.** One deployment hosts many client workspaces, each with its own members, roles (admin, manager, supervisor, quality, agent, viewer) and plan. The plan decides which modules a workspace can use.
- **Command Center.** An assistant answers questions about queues, calls, campaigns and people. It sees only the data the asker's role can see. It works with Claude, OpenAI, Google AI or a self-hosted Ollama server, and falls back to rule-based answers when no model is connected.
- **Campaigns and dialer.** Inbound and outbound campaigns with contact lists, pacing, live progress, and AI or human agents dialing ("humans first, AI overflow").
- **AI voice agents.** Telephony adapters for Twilio, Telnyx, Vonage, Vapi and LiveKit, plus a separate LiveKit voice-agent worker in `agent/`.
- **CRM.** Contacts, prospecting, leads with stages, field-level audit, and enrichment from built-in data or Apollo.
- **Operations.** Call dashboard with barge, call records with recordings, quality scorecards, team performance, CSAT, and exports to CSV.
- **People.** Direct messages and chat windows, HR directory and schedules, finance, and incentive tiers.
- **Live updates.** Through Ably when configured, with a polling fallback.
- **Public site.** Marketing home page, pricing, and self-serve sign-up with email verification and a 14-day trial.

## How it is built

| Layer | Choice |
| --- | --- |
| Frontend | Vue 3 (SFCs, TypeScript), Vite, Tailwind CSS v4, light and dark themes, history-based routing without a router library |
| Backend | Node.js 24 with TypeScript run natively (type stripping, no compile step), a hand-written router, no framework |
| Database | PostgreSQL 16+: 48 forward-only SQL migrations and row-level security on every tenant table |
| Hosting | Vercel: static SPA plus one Node.js function built with the Build Output API, and a managed Postgres database that each build migrates |
| Integrations | Anthropic, OpenAI, Google AI, Ollama, Ably, LiveKit, Vapi, Twilio, Telnyx, Vonage, Apollo, Resend. Each sits behind an adapter and is optional |

Security choices worth a look:

- **Defence in depth for tenant isolation.** Every request runs in a transaction under a restricted database role. The server checks membership, role permissions and plan modules (`server/policy.ts`). PostgreSQL row-level security then filters every tenant table, and SQL tests in `db/tests/` prove it.
- **A least-privilege runtime login.** The app refuses to start if its database login is a superuser, can bypass RLS or owns the schema.
- **Strict CSP** (`script-src 'self'`, no inline styles), HttpOnly SameSite=Strict session cookies, and a CSRF header on every write.
- **Guardrails enforced in code, not in prompts.** The assistant's tools are read-only, run as the caller, strip phone numbers and emails, and are rate-limited and audited.
- **Encrypted integration secrets.** Workspace API keys are stored with AES-256-GCM.

Product and engineering specs for every feature are in [docs/](docs/README.md).

## Run locally

### With Docker (quickest)

Requires Node.js 24+, npm and Docker. The database runs in a container on `127.0.0.1:55432`; nothing else is installed.

```sh
npm ci
npm run local
```

`npm run local` starts the database, writes `.env` (random local secrets, kept if they exist), applies the migrations, seeds the demo workspaces once, builds and starts the app on [the local dashboard](http://127.0.0.1:4173). The demo sign-ins are in `.local/demo-accounts.json`. Later starts: `npm run local` again. Clean slate: `npm run local:reset`. Details in [docs/18-run-locally.md](docs/18-run-locally.md).

### By hand

Requires Node.js 24+, npm and PostgreSQL 16+. Use a local demo database. The migration operator needs database ownership and permission to create roles. The web runtime uses a separate login without inherited dashboard privileges.

```sh
npm ci
npm run build
createdb contact_center
for migration in db/migrations/*.sql; do psql -X -d contact_center -v ON_ERROR_STOP=1 -f "$migration"; done
psql -X -d contact_center -f scripts/create-runtime.sql
psql -X -d contact_center
```

In the last psql session, set the runtime password with `\password dashboard_runtime`, then exit with `\q`. Configure local PostgreSQL authentication for that role. Seed with the migration operator and keep the generated credentials private.

```sh
PGDATABASE=contact_center node scripts/seed.ts
cp .env.example .env
```

Set `DATABASE_URL` in `.env` to the runtime connection string, including the locally configured password. Start with `npm start` and open [the local dashboard](http://127.0.0.1:4173). Synthetic sign-in requires the loopback host and matching origin. No external account is needed.

Re-running the seed rotates demo passwords and ends those accounts’ sessions. It leaves existing workspace changes in place. For a clean reset, use a new disposable PostgreSQL cluster and reapply the migrations. The migration roles are cluster-scoped, so a second database in the same cluster may already have the roles.

### With the migration script

Instead of the psql loop above, `npm run db:migrate` applies each migration once (it records them in `public.cc_schema_migrations`) and creates the `dashboard_runtime` login. Set `DATABASE_ADMIN_URL` to the owner connection string and `RUNTIME_PASSWORD` to a new password of 16 or more characters. Then run `npm run db:seed` with the same `DATABASE_ADMIN_URL` and keep its output private. Use either the psql loop or the script on a database, not both.

## Deploy to Vercel

The repository builds into Vercel's Build Output API with `npm run build:vercel` (`vercel.json` sets this as the build command). The SPA is served as static files with the same security headers, and the API runs as one Node.js function (`server/vercel.ts`) that bundles the same handler `npm start` uses. Direct links such as `/workspaces/<id>/campaigns/<id>` fall back to the SPA.

**Quick path.** Import the repository in Vercel (framework preset: Other), then add a Postgres database to the project from its Storage tab, for example Neon, and redeploy. That is all. During each build, `scripts/vercel-db.ts`:

- applies any new migrations with the owner login the integration provides,
- creates or updates the restricted `dashboard_runtime` login, whose password is derived from the owner password (or `RUNTIME_PASSWORD` when set), and
- seeds the demo once, on an empty database, and on a public demo sets every demo account to the shared password the picker fills in (see below).

At runtime the function swaps the owner login in `DATABASE_URL` for `dashboard_runtime`, so requests never run as the owner and row-level security applies. The synthetic sign-in and the simulator are on by default for a Vercel deployment; set `DEMO_AUTH=0` or `DEMO_SIMULATION=0` in the project to turn them off.

**Public demo sign-in.** With `DEMO_AUTH_PUBLIC=1` (the Vercel default), every demo account shares one password and the sign-in picker fills it in, so anyone who opens the URL can sign in as any demo account, including admins. That is the trade-off for a one-click demo: it is only acceptable because all data is synthetic and the database holds nothing else. The shared password is `DEMO_PASSWORD` when set, otherwise derived from the database owner password, and each build applies it to all demo accounts. To close the hosted demo, set `DEMO_AUTH=0`, which turns the synthetic sign-in off. Local runs on loopback never expose a password and keep the seeded per-account passwords.

**Manual path.** To manage the database yourself, run `npm run db:migrate` and `npm run db:seed` from your machine with `DATABASE_ADMIN_URL` (with `sslmode=require`) and `RUNTIME_PASSWORD`, then set `DATABASE_URL` in Vercel to the `dashboard_runtime` connection string. The build then leaves the database alone.

After deploying, open `/api/health` on the deployment. It answers `{"database":"ok"}` when the app can use the database. Otherwise it names the problem: `not_configured` (no database variables), `unreachable`, `login_failed`, `database_not_found`, or `not_migrated_or_not_runtime_login`. Environment variable changes take effect after a redeploy, and preview deployments need the variables enabled for Preview. Optional settings: `APP_ORIGIN` for a custom domain and `PG_POOL_MAX` (default 3 per function instance). Writes are accepted only from the production, branch and deployment URLs Vercel provides, plus `APP_ORIGIN`.

The migration roles are cluster-wide, so use a database of its own (a Neon project or branch) for each deployment environment you want isolated.

On Vercel there are no background timers. The export worker runs at most once a second and the simulator at most once every 4 seconds, just before an API request is answered, so reports and calls advance while someone is using the app. Sign-in rate limiting is kept per function instance.

## Command Center assistant

After sign-in, each workspace opens on the Command Center: a few live figures and a chat with an assistant that answers questions about the workspace using Claude (`claude-opus-5-5`, through the official `@anthropic-ai/sdk`).

To turn it on for every workspace, set `ANTHROPIC_API_KEY` in the server environment (on Vercel: Project, Settings, Environment Variables, then redeploy). This is the platform default. A workspace admin can instead pick the workspace's own provider under **Settings, Integrations**: Anthropic (Claude Opus 5.5, Sonnet 5.5 or Haiku 5.5), OpenAI, Google AI, or a self-hosted Ollama server (public HTTPS only). Without either, the page still loads and the chat says the assistant is not set up. Never put a key in the repository or the browser. See docs/10-tenant-settings.md.

Workspace keys are encrypted with AES-256-GCM using `INTEGRATIONS_SECRET` (any long random string). On Vercel, when it is unset, a key derived from the database owner password is used. Changing either makes saved keys unreadable, and admins enter them again.

Contact enrichment ([docs/10-enrichment.md](docs/10-enrichment.md)) stores third-party API keys encrypted. Set `INTEGRATIONS_SECRET` (a long random string) in the server environment before saving a key; on Vercel it falls back to a value derived from the database owner password.

Real voice calls to a campaign's AI agent ([docs/15-voice-agent.md](docs/15-voice-agent.md)) use LiveKit: set `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` and `VOICE_AGENT_SECRET`, and deploy the worker in `agent/` to LiveKit Cloud. Without them, the Test call button explains what is missing.

Live updates ([docs/11-live-updates.md](docs/11-live-updates.md)) replace polling when `ABLY_API_KEY` is set in the server environment. Use an Ably key with Publish, Subscribe and Presence. Without the key, pages poll as before. Members message each other one-to-one in chat windows opened from the header's chat button ([docs/16-chat-windows.md](docs/16-chat-windows.md)); the Messages page stays for direct links.

Guardrails are enforced in `server/assistant.ts`, not by the prompt:

- The caller must be an active member of the workspace with the `overview` permission, and is offered only the tools their role and plan allow.
- Each tool call runs the same handler as the matching dashboard page, as the caller, in its own transaction, so permission checks and row-level security apply exactly as in the app. An agent sees only their own conversations, calls and scorecards.
- All tools are read-only. Results sent to Claude leave out phone numbers, email addresses and internal ids, and are size-capped.
- Requests are limited to 20 turns of 4,000 characters, 10 questions a minute per user (per function instance on Vercel), and each question is recorded in the audit log as `assistant.ask`.

The check script points the assistant at a local stand-in for the Claude API and the OpenAI-compatible endpoints (`tests/mock-anthropic.ts`), so checks never call a real provider.

## Walkthrough

1. Sign in as `jordan`. The `…` button beside the username lists every seeded demo account and fills the username. Passwords still come from the seed output. Atlas Support shows Agent, Starter and assigned conversations. Beacon CX shows Supervisor, Enterprise, Analytics and Exports.
2. In Beacon, request a report. Refresh the export list and download the CSV when ready.
3. As `provisioner`, create a workspace, then create its bootstrap invitation for `invitee`. Sign in as `invitee` in another browser context and accept the token. As `subscription-admin`, assign an active plan to enable the workspace.
4. Sign in as `atlas-agent` and open a previously copied Beacon link. The app denies the route while retaining access to Atlas.
5. As `subscription-admin`, downgrade Beacon to Starter. The next protected request denies the old report and the dashboard removes that module on recheck. Restore Enterprise to continue the demo.
6. Sign in as `ns-manager` to see the call center modules for Northstar Contact Solutions: the CRM (Contacts, Prospecting, Leads), Campaigns (with a manager, staffing and CRM contacts), and under Operations the Call dashboard (with Barge), Quality and Team performance. Sign in as `ns-agent` to see only the campaigns that agent works. Sign in as `ns-quality` to score a closed call, and as `ns-agent` to set your status and see your own calls and scorecards. Set `DEMO_SIMULATION=1` to keep the calls moving and let outbound campaigns dial. See [call center modules](docs/08-call-center-modules.md). Sign in as `ns-hr` for HR: the directory, team signing and the weekly schedule ([HR basics](docs/19-hr.md)).

## Checks and rollback

```sh
npm run typecheck
npm run build
scripts/check-local.sh
CHECK_BROWSER=1 scripts/check-local.sh
```

The check script creates an isolated temporary PostgreSQL cluster, applies migrations, tests row-level security and runs the API on loopback. It stops both processes afterward. Set `CHROME_PATH` for a custom Chrome installation. The browser run requires local Chrome and never downloads a browser.

To roll back a local release, stop the app, restore the database backup taken before the migration, and run the matching earlier application build. Apply these migrations only once per disposable cluster. No reverse migrations are supplied.

An external identity provider is outside this demo configuration. The Vercel deployment above is a hosted demo with synthetic accounts, not a production setup.

## License

[MIT](LICENSE)
