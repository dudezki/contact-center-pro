# Agent instructions

Read [HANDOFF.md](HANDOFF.md) first: architecture, how to run and check the app, environment, deploy, open items and conventions. Product specs are in [docs/](docs/README.md).

- Run `npx vue-tsc --noEmit`, then `npm run build && scripts/check-local.sh` before pushing.
- New migrations take the next free number and must be idempotent (Vercel previews migrate the production database).
- Keep tenant isolation: RLS on every table, no credentials sent to the browser.
