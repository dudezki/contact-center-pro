# Run locally with Docker

A local copy for development and demos: Postgres in Docker, the app on the host.

## Start

```sh
./serve.sh
```

`serve.sh` is the one-command start. It checks for Node.js 24+ and a running Docker, installs packages when `package-lock.json` changed, waits for the database to be healthy, then runs `npm run local`:

- `./serve.sh` fetches the latest `origin/main` and runs it in `.claude/worktrees/main-local` (git-ignored), so your own branch and uncommitted changes stay as they are. That worktree is reset to main on every run, so do not edit there. It shares this checkout's database container, `.env` and `.local/` (through symlinks), so both modes use one database and one set of sign-ins.
- `./serve.sh --here` runs this checkout as it is.

It shows each step with its time (checks, code, dependencies, database, setup, build, server); a failed step prints the end of its output. In a terminal it then switches to a live dashboard, refreshed every second: status and uptime, the server's pid, memory and `/api/config` response time, the database's health, the code being run, demo sign-ins, features from `.env` (simulator, self-serve), which services are configured (by key name only, never values) and the server's errors since start. Keys: `o` opens the browser, `r` restarts the server, `l` opens the server log, `q` (or Ctrl+C) stops it. Without a terminal (piped, CI, or `NO_COLOR` for no colour) it prints the same steps as plain lines and keeps the server in the foreground. Step output and the server log are in `.local/serve/`.

It refuses to start when the port in `.env` (default 4173) is already in use. Both modes migrate the same database, so a branch behind main runs against main's newer schema; migrations only add, but `npm run local:reset` gives a clean start.

The same without the script:

```sh
npm ci
npm run local
```

| Script | What it does |
| --- | --- |
| `npm run local:db` | `docker compose up -d db`: Postgres 16 on `127.0.0.1:55432`, data in the `contact-center-db` volume. |
| `npm run local:setup` | `scripts/local-setup.ts`: waits for the database, fills in `.env`, runs the migrations, seeds once. |
| `npm run local` | All of the above, then `npm run build && npm start`. |
| `npm run local:reset` | `docker compose down -v`: removes the container and its data. |

Open http://127.0.0.1:4173. The seeded sign-ins are written to `.local/demo-accounts.json` (file mode 0600, git-ignored). They are only created when the database has no workspaces, so a rerun keeps your data.

## What setup writes

`scripts/local-setup.ts` adds missing keys to `.env` and never overwrites one you set:

- `DATABASE_URL`: the `dashboard_runtime` login with a random password (`LOCAL_RUNTIME_PASSWORD` keeps it stable across reruns).
- `HOST=127.0.0.1`, `PORT=4173`, `APP_ORIGIN`, `DEMO_AUTH=1`, `DEMO_SIMULATION=1`.
- `INTEGRATIONS_SECRET`, `VOICE_AGENT_SECRET`: random values.
- `DEMO_AUTH_PUBLIC=1` and a random `DEMO_PASSWORD`: every demo account is set to this one password on each setup run, and the sign-in picker fills it in, as on the hosted demo. Anyone who can open the page can sign in as any account, admins included, so keep the app on loopback. Set `DEMO_AUTH_PUBLIC=0` in `.env` to keep the seeded per-account passwords instead (an earlier setup run may have already replaced them; `npm run local:reset` reseeds).

The owner login (`cc_owner`, password in `docker-compose.yml`) is local only and bound to loopback. Setup refuses a `LOCAL_DATABASE_ADMIN_URL` that is not on localhost.

## Optional services

Add these to `.env` to try the parts that call out: `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` for voice tests, `ABLY_API_KEY` for live updates, a model provider key for the Command Center. Without them those features say they are not configured. A local voice worker: `cd agent && npm ci && npm run build && CC_API_URL=http://127.0.0.1:4173 VOICE_AGENT_SECRET=<same value> npm run dev`. LiveKit Cloud must be able to reach the app for calls, so voice usually needs a tunnel.
