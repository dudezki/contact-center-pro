# Requested demos (DEMO_SITE_MODE)

**Status:** built (2026-12-07).

The public site no longer lists the seeded accounts or shares their password. A visitor requests a demo and gets their own logins by email, in a private copy of the Northstar workspace that lasts two hours.

Code:
- server: `server/demo.ts`, the demo-mode branch of `signIn()` in `server/auth.ts`, `demoPassword()` in `server/db.ts`;
- database: `db/migrations/047_demo_requests.sql` (tables, `create_demo_tenant`, `end_demo`);
- page: `web/SignIn.vue` (the "Request a demo" drawer);
- tests: `tests/demo.test.ts` (against a second, demo-mode server that `scripts/check-local.sh` starts), `db/tests/demo_isolation.sql`.

## Modes

| `DEMO_SITE_MODE` | Where | Sign-in page | Seeded accounts |
|---|---|---|---|
| `dev` (default when unset) | localhost, any copy for the team | Account picker; on a public demo (`DEMO_AUTH_PUBLIC=1`) the shared password fills in | Sign in as before |
| `demo` | the public Vercel site | No picker and no shared password (`/api/demo-password` is 404). "Request a demo" button | Do not sign in. Only logins of a live requested demo do |

`GET /api/config` returns `demoSite: true` in demo mode. Demo mode still needs `DEMO_AUTH=1` (the Vercel build sets it by default) and email (below).

## Flow

1. **Request** (`POST /api/demo-requests`, no session): name (up to 80), email, and what they want to see (up to 500). Limits: 2 requests per address and 5 per IP address a day (keyed hashes in `auth_attempts`), and at most `DEMO_MAX_ACTIVE` live demos at once (default 10; over it the answer is `503 demo_capacity`).
2. **Copy.** One transaction inserts the request and calls `dashboard.create_demo_tenant`:
   - a new workspace "Demo Company", address `demo-<suffix>`, with Northstar's subscription;
   - a new user for every Northstar member, named `<subject>-<suffix>` (`ns-admin-k7q2`), with a new person record that keeps the name and avatar but not the email or phone;
   - one password for the set, for the members that sign in on Northstar (admin, manager, quality, agent, finance, HR);
   - Northstar's records from an allow-list of tables, with every id rewritten so links stay inside the copy.
3. **Email.** After the commit the logins go to the requester by email (`server/email.ts`: Gmail SMTP when `SMTP_USER` and `SMTP_PASS` are set, otherwise Resend): one row per role, the password, the sign-in link and the end time. If the email fails, the copy is removed at once and the request answers with the email error. The logins are never returned to the page: only someone who can read the inbox gets in, so a made-up address gets nothing. On Vercel with neither way to send set up, the request is refused (`503 email_unavailable`) before any copy is made.
   The copy runs in its own REPEATABLE READ transaction, after the request row is committed, so it reads Northstar as of one moment while the call simulator keeps writing (under READ COMMITTED a call made mid-copy broke a foreign key). If it fails, the request is ended.
4. **Sign in.** A synthetic user signs in only while `demo_accounts.expires_at` is in the future, and its session ends at the same time (never later than the usual 8 hours).
5. **End.** `dashboard.end_demo` deletes every row of the copy (any table with `tenant_id`, in as many passes as the foreign keys need), its users, people and sessions, and marks the request `ended`. It runs for expired demos before each new request and every minute in the background (`server/index.ts` locally, `catchUp()` on Vercel). The request row stays as the record of who asked and why.

## What the copy leaves out

Not copied: provider and integration keys (`tenant_integrations`), telephony connections and numbers, voice settings (worker secret, Vapi bridge), enrichment keys, voice sessions and transcripts, assistant chats and files, direct messages, notifications, exports, audit and run history. Vapi assistant ids on AI agents are cleared. Without these the copy cannot spend the owner's provider credits or reach real phone lines: the assistant runs in basic mode unless a visitor connects their own provider.

A table added later is not copied until it is added to the list in `create_demo_tenant` (a new migration replaces the function). Clean-up needs no change: it finds tables by their `tenant_id` column.

## Security notes

- The copy and the clean-up read one tenant and write another, which row security forbids the runtime roles, so they are `SECURITY DEFINER` functions with a fixed source (`northstar`), a fixed table list and a fixed search path. Only `dashboard_control` may call them.
- `dashboard_control` can insert and read requests but not change or delete them, and `end_demo` removes only a workspace whose address is `demo-<suffix>` of that request, so the runtime cannot aim it at another tenant (`db/tests/demo_isolation.sql`).
- The emailed password is random per demo and works for two hours on synthetic data only. It is never logged.
- Deploys keep requested demos' passwords: `scripts/vercel-db.ts` and `scripts/local-setup.ts` reset only the seeded accounts.
- The copy carries Northstar's people names, including the admin persona's name (migration 034), but no personal emails or phone numbers.

## Setting it up on Vercel

1. Set `DEMO_SITE_MODE=demo` for Production (and Preview if previews should behave the same).
2. Email must work, one of:
   - **Gmail (no domain needed):** `SMTP_USER` (the Gmail address) and `SMTP_PASS`, or the team's shared `GMAIL_USER` and `GMAIL_APP_PASSWORD` linked to the project, (an app password: Google Account → Security → 2-Step Verification → App passwords). Mail goes out from that address through `smtp.gmail.com:465`; Gmail allows about 500 messages a day. Optional: `SMTP_FROM` (default `Contact Center Pro <SMTP_USER>`), `SMTP_HOST`, `SMTP_PORT` for another provider (465, implicit TLS only).
   - **Resend:** `RESEND_API_KEY` and `EMAIL_FROM`, a sender on a domain verified in Resend. Without a verified domain Resend only delivers to the account owner.

   SMTP wins when both are set. Without either, every request fails with `email_unavailable` and nothing is kept. A wrong app password logs `email_failed smtp_535`.
3. Optional: `DEMO_MAX_ACTIVE` (default 10). Each live copy is a full workspace that the call simulator also keeps moving.
4. Redeploy. The migration runs in the build.

## When the logins do not arrive

The page shows "We could not send the email" (`502 email_failed`) or "Email is not set up" (`503 email_unavailable`), and the copy is removed. The function log (Vercel → Logs, or the error groups) says why, without the recipient:

| Log line | Cause | Fix |
|---|---|---|
| `email_failed 403 validation_error check that the domain of EMAIL_FROM (…) is verified in Resend` | `EMAIL_FROM` is on a domain Resend has not verified, or the Resend account is in testing mode. Resend then delivers only to the account owner's own address | In Resend → Domains, add the domain and put its DKIM (`resend._domainkey`) and SPF/MX (`send.`) records at the domain's DNS host; wait for "Verified". Or set `EMAIL_FROM` to a domain that is already verified |
| `email_failed 403 invalid_api_key check RESEND_API_KEY` / `email_failed 401 …` | The key is wrong or revoked | Create a new key in Resend and replace `RESEND_API_KEY` for Production |
| `email_failed smtp_535` | Gmail refused the user or app password | Create a new app password for that account; set `SMTP_PASS` (or the shared `GMAIL_APP_PASSWORD`) |
| `email_unavailable …` | Neither SMTP nor Resend is fully set for this environment | Set one of the two ways above, then redeploy |

Changing an environment variable needs a redeploy before it applies. A request that succeeds only means the provider accepted the message: check the provider's log (Resend → Emails) and the requester's spam folder before looking further.

**History (production):** on 2026-12-07 Resend refused sends from `no-reply@ccpro.app` with `403` (`ccpro.app` is not verified in Resend). The team's shared `GMAIL_USER` and `GMAIL_APP_PASSWORD` were then linked (last changed 2026-12-07 18:20 UTC), so SMTP wins. Gmail still answered `smtp_535` on 2026-12-09 09:36 UTC, on a deployment built after that change. No email errors since then, as of 2026-12-12.
