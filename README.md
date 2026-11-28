# Contact Center Dashboard

A local, synthetic contact-center demo with tenant-specific roles, plan entitlements, conversation workflows, analytics and CSV reports. Product requirements are in [the specification package](docs/README.md).

## Run locally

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

1. Create a hosted PostgreSQL 16+ database, for example Neon or Vercel Postgres. Its owner role needs permission to create roles.
2. From your machine, with `DATABASE_ADMIN_URL` pointing at that database (with `sslmode=require`) and `RUNTIME_PASSWORD` set, run `npm run db:migrate`, then `npm run db:seed > credentials.json`. Keep that file private.
3. Import the repository in Vercel. Leave the framework preset as Other. In the project's environment variables set:
   - `DATABASE_URL`: the `dashboard_runtime` connection string with `RUNTIME_PASSWORD` and `sslmode=require`. Never use the owner login here; the app refuses to start with it.
   - `DEMO_AUTH=1` and `DEMO_AUTH_PUBLIC=1` for the synthetic sign-in. Anyone who has a seeded password can sign in, so share them only with the people who should see the demo.
   - Optional: `DEMO_SIMULATION=1` to keep calls moving, `APP_ORIGIN` if you use a custom domain, and `PG_POOL_MAX` (default 3 per function instance).
4. Deploy, then open `/api/health` on the deployment. It answers `{"database":"ok"}` when the app can use the database. Otherwise it names the problem: `not_configured` (no `DATABASE_URL`), `unreachable`, `login_failed`, `database_not_found`, or `not_migrated_or_not_runtime_login` (migrations not applied, or `DATABASE_URL` uses the owner login). Environment variable changes take effect after a redeploy. Writes are accepted only from the production, branch and deployment URLs Vercel provides, plus `APP_ORIGIN`.

On Vercel there are no background timers. The export worker runs at most once a second and the simulator at most once every 4 seconds, just before an API request is answered, so reports and calls advance while someone is using the app. Sign-in rate limiting is kept per function instance.

## Walkthrough

1. Sign in as `jordan`. The `…` button beside the username lists every seeded demo account and fills the username. Passwords still come from the seed output. Atlas Support shows Agent, Starter and assigned conversations. Beacon CX shows Supervisor, Enterprise, Analytics and Exports.
2. In Beacon, request a report. Refresh the export list and download the CSV when ready.
3. As `provisioner`, create a workspace, then create its bootstrap invitation for `invitee`. Sign in as `invitee` in another browser context and accept the token. As `subscription-admin`, assign an active plan to enable the workspace.
4. Sign in as `atlas-agent` and open a previously copied Beacon link. The app denies the route while retaining access to Atlas.
5. As `subscription-admin`, downgrade Beacon to Starter. The next protected request denies the old report and the dashboard removes that module on recheck. Restore Enterprise to continue the demo.
6. Sign in as `ns-manager` to see the call center modules for Northstar Contact Solutions: the CRM (Contacts, Prospecting, Leads), Campaigns (with a manager, staffing and CRM contacts), and under Operations the Call dashboard (with Barge), Quality and Team performance. Sign in as `ns-agent` to see only the campaigns that agent works. Sign in as `ns-quality` to score a closed call, and as `ns-agent` to set your status and see your own calls and scorecards. Set `DEMO_SIMULATION=1` to keep the calls moving and let outbound campaigns dial. See [call center modules](docs/08-call-center-modules.md).

## Checks and rollback

```sh
npm run typecheck
npm run build
scripts/check-local.sh
CHECK_BROWSER=1 scripts/check-local.sh
```

The check script creates an isolated temporary PostgreSQL cluster, applies migrations, tests row-level security and runs the API on loopback. It stops both processes afterward. Set `CHROME_PATH` for a custom Chrome installation. The browser run requires local Chrome and never downloads a browser.

To roll back a local release, stop the app, restore the database backup taken before the migration, and run the matching earlier application build. Apply these migrations only once per disposable cluster. No reverse migrations are supplied.

Live voice is deferred under Milestone 4. The dashboard has no LiveKit integration or connected media sessions. An external identity provider is outside this demo configuration. The Vercel deployment above is a hosted demo with synthetic accounts, not a production setup.
