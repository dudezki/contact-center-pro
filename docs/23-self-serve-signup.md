# Self-serve sign-up and trials

**Status:**
- Phase 1 (trials) is built behind `SELF_SERVE=1`.
- Phases 2 (sales inbox) and 3 (Pro billing) are not built.

This turns the sign-up page from [22-public-site.md](22-public-site.md) into real registration. Someone gets an email and password account, verifies the email, and gets a new workspace on a 14-day trial.

Code:
- server: `server/accounts.ts`, `server/email.ts`, `signIn()` in `server/auth.ts`, the trial check in `context()` (`server/policy.ts`);
- database: `db/migrations/040_self_serve.sql`;
- pages: `web/Signup.vue`, `web/AccountFlow.vue`, `web/SignIn.vue`.

## Decisions (settled 2026-12-04)

1. **Plans.** Basic is `starter` and Pro is `professional`. Migration 040 adds version 2 of each so it matches the public page:
   - Basic: overview, conversations and calls, 5 seats.
   - Pro: adds analytics, voice, CRM, campaigns, quality and performance, 50 seats.

   Existing subscriptions keep version 1. Enterprise is not self-serve.
2. **Pro start.** Pro sign-up is a 14-day Pro trial with no card. Checkout comes with phase 3.
3. **After the trial.** The workspace is closed (`403 trial_ended`), sign-in still works, and nothing is deleted. The page says data is kept for 30 days. The deletion job is not built yet (HANDOFF open items).
4. **Providers.** Resend for email (built) and Stripe for billing (phase 3), both from the Vercel Marketplace.

## Flow

1. **Sign up** (`POST /api/signup`). The form sends name, work email, company, team size, password, plan (`basic` or `pro`) and terms accepted.
   - The password is hashed before the transaction.
   - The server stores a `signup_requests` row with the SHA-256 of a one-time token, then emails a verification link after the transaction commits.
   - It always answers `{ sent: true }`, so the form cannot reveal who has an account.
   - An address that already has an account gets a "you already have an account" email with a reset link instead.
2. **Verify** (`/verify#token=…` → `POST /api/signup/verify`).
   - The token is in the URL fragment, which browsers never send to a server. The page reads it and removes it from the address bar.
   - Confirming needs a click rather than happening on load, so mail scanners that open links do not use them up.
   - The token works once and lasts 24 hours.
3. **Provision.** Verifying does all of this in one transaction:
   - creates the person (name and email), the user (`issuer='local-password'`, subject is the lower-cased email) and the password credential;
   - creates the tenant, already `operational`. Its slug comes from the company name, with a random suffix when that is taken;
   - creates the subscription at the plan's latest version with `trial_ends_at = now() + 14 days`, and an admin membership;
   - expires the address's other pending sign-ups and writes the audit entry `account.signup`.

   It then sets the session cookie, and the page opens `/workspaces/<id>/command`. The workspace starts empty, with no queues or demo data.
4. **Trial.** A "Trial · N days left" chip sits in the top bar.
   - Once the date passes, `context()` refuses the workspace with `403 trial_ended`, and `/api/me/tenants` marks it `available: false, trialEnded: true`.
   - The app shows "Your trial has ended" with a Talk to sales link.
   - A trial is an `active` subscription with an end date, so every existing `status='active'` check works unchanged.
5. **Sign in** uses the existing form and `POST /api/sign-in`.
   - A value with `@` is an email account (`password_credentials`). Anything else is a demo user (`demo_credentials`, `DEMO_AUTH=1`).
   - A kind the server has switched off is treated like an unknown account, with the same hash and the same timing.
6. **Password reset.**
   - `/forgot-password` → `POST /api/password/forgot` emails `/reset-password#token=…`, which lasts 1 hour. An unknown address gets no email, but the reply is the same.
   - `POST /api/password/reset` sets the new password, uses up every open reset link for the account, ends every session for the user, and signs in on a new one.

## Data model (migration 040, additive and re-runnable)

| Change | Purpose |
|---|---|
| `password_credentials (user_id PK, salt, password_hash, email_verified_at, updated_at)` | Real passwords, kept apart from `demo_credentials` so demo seeding can never touch them. |
| `signup_requests (id, email, full_name, company, team_size, plan_key, password_salt, password_hash, token_hash UNIQUE, expires_at, status, created_at)` | Pending sign-ups. They hold no plain password and no plain token. |
| `password_resets (token_hash PK, user_id, expires_at, used_at, created_at)` | One-time reset links. |
| `auth_attempts (bucket, key_hash, at)` | Rate limits shared by every instance. `key_hash` is an HMAC (keyed with `INTEGRATIONS_SECRET`) of an IP address or email, never the value. Rows older than a day are pruned on write. |
| `subscriptions.trial_ends_at` | A NULL value means no trial. |
| `plans`: `starter` v2, `professional` v2 | See decision 1. |
| `assign_slug()` | A self-serve member's page address comes from their name, never their email. Other accounts keep the sign-in name, so existing addresses do not change. |

The new tables are platform-plane, like `users` and `sessions`. They are granted only to `dashboard_control`, which cannot delete credentials, sign-ups or resets. `db/tests/self_serve_isolation.sql` checks that the tenant role cannot read them.

## Limits and security

- **Rate limits:**
  - sign-up: 5 per IP per 15 minutes, 3 per email per hour;
  - reset: 5 per IP per 15 minutes, 3 per email per hour;
  - sign-in: 10 failures per email per 15 minutes, on top of the existing 20 attempts per IP per minute.

  Refusals are `429 too_many_attempts`.
- **Passwords:** 12 to 256 characters, scrypt with a per-user salt, compared in constant time.
- **Tokens:** 32 random bytes, stored as SHA-256 only, used once.
- **Writes:** every write still needs the app origin and `x-dashboard-action: 1`.
- **Email:** it is sent after the transaction commits. A send failure is `502 email_failed`; the sign-up row stays, and signing up again sends a fresh link.

## Running it

| Variable | Purpose |
|---|---|
| `SELF_SERVE=1` | Opens the routes. Off: they return 404, `GET /api/config` says `{ selfServe: false }`, and the sign-up page keeps its "not open yet" message. This is also the rollback. |
| `RESEND_API_KEY` | Set by installing Resend from the Vercel Marketplace (`vercel integration add resend/resend-email`). |
| `EMAIL_FROM` | Sender on a domain verified in Resend, for example `Lume <noreply@yourdomain>`. |
| `RESEND_BASE_URL` | Checks only: points at `tests/mock-anthropic.ts`. |
| `SMTP_USER`, `SMTP_PASS` | Instead of Resend, with no domain: a Gmail address and its app password (`server/smtp.ts`, docs/26). Used first when set. |

Without `RESEND_API_KEY`, behaviour depends on where the server runs:
- **Locally:** the server prints each link to its own log (`email_not_sent …`), so the flow can be tried without email.
- **On Vercel:** it refuses with `503 email_unavailable` rather than lose the link.

**Checks:**
- `tests/accounts.test.ts` (API, through `scripts/check-local.sh`) covers validation, the CSRF guard, sign-up, verify, link reuse, the workspace and plan, isolation from another account, a repeated sign-up, email sign-in, forgot and reset, session revocation, the member slug, nothing stored in the clear, and trial end.
- `scripts/browser-check.ts` signs up for Basic in Chrome, follows the emailed link, and lands on the trial workspace.

## Phases

| Phase | Scope | State |
|---|---|---|
| 1. Trials | Everything above | Built |
| 2. Sales inbox | `sales_leads` table, an email to the sales inbox, and a list in the platform plane. The Enterprise form still sends nothing. | Not built |
| 3. Pro billing | Stripe Checkout started by admins from the trial chip or settings. A webhook checked by its signature (`Stripe-Signature`, raw body, each event applied once) turns the trial into a paid subscription and handles renewals, failed payments (suspended) and cancellations. | Not built |
| Later | Deleting workspaces 30 days after a trial ends, white label per tenant, Vercel BotID on `/api/signup` | Separate proposals |
