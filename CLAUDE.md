# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Multi-tenant contact-center demo with synthetic data: a Vue 3 SPA (`web/`) and a Node.js TypeScript API (`server/`) on PostgreSQL 16+, served from one origin. Product requirements live in `docs/` (index: `docs/README.md`). Each feature has its own spec doc there, so read the matching doc before changing a feature, and update it when behaviour changes. Cross-cutting rules: `docs/BACKEND-SPECS.md` (provider adapters, RBAC, migrations, people model, field audit, realtime) and `docs/UI-STANDARDS.md` (follow on every screen you add or touch). `AGENTS.md` is the short version of this file for other agents; keep the two consistent.

## Commands

Requires Node.js 24+ (TypeScript runs natively through Node's type stripping, with no compile step for server or scripts) and PostgreSQL 16+.

Start with `HANDOFF.md` (current state, open items, conventions) and `docs/18-run-locally.md`.

```sh
npm run local                # Docker Postgres on 127.0.0.1:55432, writes .env, migrates, seeds once, builds, starts
npm run local:reset          # remove the Docker database and its data
npm run typecheck            # vue-tsc --noEmit over server, scripts, web (not tests/)
npm run build                # vite build -> dist/ (the server serves dist/)
npm start                    # node server/index.ts, reads .env (see .env.example)
npm run db:migrate           # apply db/migrations once each (needs DATABASE_ADMIN_URL, RUNTIME_PASSWORD)
npm run db:seed              # seed demo tenants; prints credentials, keep the output private
scripts/check-local.sh       # full check: temp PG cluster, migrations, db/tests/*.sql RLS tests, seed, mock providers, API, npm test
CHECK_BROWSER=1 scripts/check-local.sh   # also runs scripts/browser-check.ts (needs local Chrome; CHROME_PATH to override)
CHECK_KEEP_LOGS=1 scripts/check-local.sh # keep the temp dir (app.log, credentials) for debugging
CHECK_PORT=4175 scripts/check-local.sh   # run beside a local copy already on 4173
npm run db:snapshot          # regenerate db/schema.sql from all migrations in a throwaway PG (review aid; migrations stay the source of truth)
```

`check-local.sh` does not build the web app: run `npm run build` first or it tests a stale `dist/`. The server reads its code (including the CSP) only at start, so restart `npm start` after server changes. This repo often lives on an external macOS volume that writes `._*` metadata files; they are ignored by git, skipped by `scripts/migrate.ts`, and safe to delete (including inside `.git`).

There is no linter configured. Before pushing: `npm run typecheck`, then `npm run build && scripts/check-local.sh`.

Tests use `node:test` (`tests/` is not typechecked, so a duplicate `const` only shows up when the file runs):
- `tests/basic`, `dialing`, `telephony`, `csp`, `points`, `vapi`, `agent-contract`, `ui-logic`, `conversation`, `planner` and `icp` `.test.ts` are pure unit tests. Run one directly with `node --test tests/telephony.test.ts`, and narrow it with `--test-name-pattern "<name>"`.
- `tests/dashboard.test.ts`, `tests/finance.test.ts`, `tests/hr.test.ts`, `tests/accounts.test.ts` and `tests/demo.test.ts` are end-to-end API tests (`accounts` and `demo` also use the check's owner database login, to move a trial's end date or a demo's expiry; `demo` runs against a second server the script starts with `DEMO_SITE_MODE=demo`). They need a running server plus `TEST_CREDENTIALS` and refuse to run otherwise, so run it only through `scripts/check-local.sh`. Because `npm test` globs `tests/*.test.ts`, plain `npm test` fails outside that script; run unit tests by file instead.
- `tests/mock-anthropic.ts` is a local stand-in for Claude, OpenAI, Google AI, Ollama, Apollo, Ably and Resend (email) endpoints. Checks never call real providers. When adding a provider call, route it through a `*_BASE_URL`-style override and extend the mock.

Migrations are forward-only SQL files in `db/migrations/`, applied in lexical order; keep them idempotent (preview builds migrate the production database). A new migration takes the next free number; older ones share prefixes (`010_*`, `012_*`, `015_*`, …), which is fine. No reverse migrations exist. Add a new file and never edit an applied one. Tenant-isolation tests for new tables go in `db/tests/*_isolation.sql` and must be added to `scripts/check-local.sh`.

## Architecture

### Request handling (`server/app.ts`)
- A single `handle(req, res)` runs both locally (`server/index.ts`, a long-lived process with `setInterval` timers for the export worker and the `DEMO_SIMULATION` call simulator) and on Vercel (`server/vercel.ts`, which has no timers: the worker and simulator are throttled and run just before API responses).
- Routing is hand-written with `if (method && path)` checks and regexes on `pathname`. There is no framework. Handlers live in feature modules (`crm.ts`, `campaigns.ts`, `callcenter.ts`, `telephony.ts`, `dialer.ts`, …) and are imported into `app.ts`.
- Writes require the app origin plus the `x-dashboard-action: 1` header (CSRF guard) and a JSON body under a size limit. Sessions are HttpOnly SameSite=Strict cookies (`server/auth.ts`).
- Errors: throw with `reject(status, code)` / `HttpError` from `server/db.ts`. Use **404** when the tenant or object is outside the caller's scope (including an Agent requesting an unassigned record) and **403** when the caller is in the tenant but lacks the permission or the plan module. Denials are audited.
- Calls to external services that may be slow (the assistant in `assistant.ts`, enrichment previews) run outside the request transaction. Each of their tool or data calls opens its own transaction as the caller. The assistant streams NDJSON when the client sends `Accept: application/x-ndjson`.

### Authorization and tenant isolation (defence in depth)
- `server/policy.ts` holds the role → action table (`admin, manager, supervisor, quality, agent, viewer`) and the action → required plan module map. `context(db, tenant, actor, action)` checks active membership, locks the tenant, checks that tenant and subscription are active, filters permissions by plan modules, and enters the tenant. Platform-plane routes use `platform(db, actor, grant)`.
- `transaction()` in `server/db.ts` wraps every request: `BEGIN`, `SET LOCAL ROLE dashboard_control`, the work, `COMMIT`. `enterTenant()` sets `dashboard.tenant_id` and switches to `SET LOCAL ROLE dashboard_tenant`. PostgreSQL row-level security policies filter tenant tables on `current_setting('dashboard.tenant_id')`. Every new tenant table needs `tenant_id`, RLS enabled, a policy, grants for the right role, and an isolation test.
- The runtime login `dashboard_runtime` (from `scripts/create-runtime.sql` or `scripts/migrate.ts`) has no inherited privileges. `verifyRuntime()` refuses to start if the login is a superuser, bypasses RLS, owns the schema, and so on. Migrations and seeding run as the owner (`DATABASE_ADMIN_URL`). On Vercel, `runtimeUrl()` swaps the owner credentials for `dashboard_runtime`.
- `lockTenant` gives a common lock order for membership, subscription and export changes. Keep it when touching those flows, including the last-active-admin and seat invariants (`docs/06-implementation-baseline.md`).

### Live updates and side effects
- `server/outbox.ts`: events raised inside a transaction via `emit()` are collected and dispatched only after `COMMIT`. `server/realtime.ts` publishes them to Ably with scoped tokens when `ABLY_API_KEY` is set. Otherwise the frontend falls back to polling.
- Secrets for workspace integrations are AES-256-GCM encrypted with `INTEGRATIONS_SECRET` (`server/secrets.ts`). Assistant tool results strip phone numbers, emails and internal ids, and are size-capped. Guardrails are enforced in code (`server/assistant.ts`, `server/basic.ts`), not by the prompt.

### Frontend (`web/`)
- Vue 3 SFCs with Tailwind v4 (`@tailwindcss/vite`, `web/style.css`). There is **no vue-router and no Pinia**: `web/App.vue` is the shell and owns routing through `history.pushState`/`popstate` in its `route()` function, plus workspace context and sidebar by role. The URL owns the workspace context per tab. On a workspace switch, tenant content must clear and late responses must not render.
- `web/api.ts` is the fetch wrapper (it adds the action header and handles errors). Feature state lives in small modules (`chat.ts`, `dms.ts`, `notifications.ts`, `realtime.ts`, `theme.ts`, …).
- CSP is strict (`script-src 'self'; style-src 'self'` plus one hash for wavesurfer.js's shadow-root style, `server/csp.ts`): no inline scripts or styles, no `style` attributes set as markup or via `setAttribute` (setting `element.style` from JS is fine), and no third-party origins beyond those listed in `app.ts`. Upgrading wavesurfer.js means recomputing that hash (`tests/csp.test.ts` fails until you do).
- Reuse the shared UI pieces (docs/UI-STANDARDS.md, "Shared components"): drawers are `web/QuickView.vue` inside the `slide` transition, never a new `<dialog>` or drawer class. Use `web/UiSelect.vue`, never a native `<select>`. Colours come from tokens in `:root` of `web/style.css` (light and dark).
- Clean URLs use slugs or ids, for example `/workspaces/<id>/campaigns/<id>` or `/workspaces/<id>/call-records`. Deep links fall back to the SPA through three patterns that must agree: `route()` in `web/App.vue`, the static fallback near the end of `server/app.ts`, and `spa` in `scripts/build-vercel.ts`.

### Other packages
- `agent/` is a separate LiveKit voice-agent worker (its own `package.json`, built with `tsc`, deployed to LiveKit Cloud). It talks to the API through `/api` worker endpoints authenticated with `VOICE_AGENT_SECRET` (`server/voice.ts`, `docs/15-voice-agent.md`).
- `scripts/build-vercel.ts` emits Vercel Build Output API files. `scripts/vercel-db.ts` migrates, creates the runtime login and seeds once during the Vercel build.
- Seed data is split into `scripts/seed-*.ts` modules (data hub, AI agents, finance, HR). Both `scripts/seed.ts` and `scripts/vercel-db.ts` import them, so wire a new seed module into both.
- The only GitHub workflow (`.github/workflows/voice-agent-image.yml`) builds the `agent/` image; nothing in CI runs the app checks, so `check-local.sh` is the gate.

## Conventions
- Demo sign-in (`DEMO_AUTH=1`) is allowed only on a loopback host and origin unless `DEMO_AUTH_PUBLIC=1`. The server throws at startup otherwise.
- `DEMO_SITE_MODE=demo` (the public Vercel site) hides the seeded accounts: visitors request a demo and get logins on screen (emailed too when Resend is set) to a private two-hour copy of Northstar (`server/demo.ts`, docs/26). `dev` (default, localhost) keeps the account picker.
- Self-serve accounts (`SELF_SERVE=1`, `server/accounts.ts`, docs/23) are real email-and-password sign-ins that create a workspace on a 14-day trial. They live beside demo sign-in: an email signs in through `password_credentials`, a demo user name through `demo_credentials`.
- Code comments explain *why* (security reasons, ordering, Vercel differences). Keep that style, and keep modules focused per feature.
