# Telephony providers

A workspace's admins connect its own carrier and voice agent accounts in **Settings, Integrations, Telephony**.
Each workspace has its own credentials, numbers, routing, webhook URLs and event log. Nothing is shared between
workspaces.

Code: `server/telephony-providers.ts` (registry and adapters), `server/telephony.ts` (API, storage, webhooks),
`web/Telephony.vue` (page section). Migration `017_telephony.sql`. Tests: `tests/telephony.test.ts` (adapters),
the telephony test in `tests/dashboard.test.ts` (API and isolation), `db/tests/telephony_isolation.sql` (RLS).

## What is live and what is not

| Live | Not yet |
| --- | --- |
| Credentials stored encrypted, connection test against the provider's API | Routing a real call to an agent or AI agent |
| Number sync from the provider, routing each number to a queue or campaign | Audio, dialling, recording |
| Webhook URLs with the provider's signature check, event log | Acting on webhook events (they are logged only) |

Calls in the app stay simulated. Twilio voice webhooks are answered with a short "This line is not connected yet"
message. Running LiveKit voice agents needs a long-running worker hosted outside Vercel.

## Providers

| Provider | Kind | Credentials (secret ones in bold) | Numbers from | Webhook check |
| --- | --- | --- | --- | --- |
| Sandbox | built in | none | three sample numbers | HMAC-SHA256 of the body (`X-Sandbox-Signature`), keyed with the URL's token |
| Twilio | carrier | Account SID, **auth token** | IncomingPhoneNumbers | `X-Twilio-Signature`: HMAC-SHA1 of URL plus sorted form fields (JSON bodies via `bodySHA256`) |
| Vapi | voice agent | **private API key**, **webhook secret** | `/phone-number` | `X-Vapi-Secret` equals the webhook secret |
| Telnyx | carrier | **API key**, webhook public key | `/v2/phone_numbers` | `Telnyx-Signature-Ed25519` over `timestamp|body`, 5 minute window |
| Vonage | carrier | API key, **API secret**, **signature secret** | `/account/numbers` | HS256 JWT in `Authorization` with `payload_hash` |
| Azure Communication Services | carrier | **connection string** | `/phoneNumbers` (HMAC-SHA256 signed requests) | Event Grid handshake answered; the URL's token is the shared secret; `aeg-event-type` required |
| LiveKit (Cloud or self-hosted) | voice agent | server URL, API key, **API secret** | SIP inbound trunks | HS256 JWT in `Authorization`, issuer = API key, `sha256` claim = body hash |

### Adding a provider

Add one entry to `telephonyProviders` (label, kind, capabilities, credential fields with `secret` and a
validation pattern, webhook scheme and setup text) and one adapter with `test`, `numbers` and `verify` in
`server/telephony-providers.ts`, plus its unit test. The database, API and page need no change: provider keys are
checked in code, and the page renders the fields the registry declares.

## Tenant isolation and security

- Only the workspace's admins (`settings`) can read or change its setup. Another workspace's admin gets 404.
- The three tables are reachable only by the control role, under row-level security on `dashboard.tenant_id`;
  the tenant role has no access. Numbers can route only to the same workspace's queues and campaigns (checked in
  code and by composite foreign keys).
- Secret fields are sealed with AES-256-GCM (`INTEGRATIONS_SECRET`, `server/secrets.ts`), bound to workspace and
  provider. Responses carry only the last four characters.
- Each connection gets a random 256-bit webhook token. The database keeps its SHA-256 (for lookup, through the
  definer function `telephony_webhook_target`) and the token sealed (so admins can copy the URL again).
- A webhook is checked with the owning workspace's own credentials. Unknown tokens get 404 with no trace. A bad
  signature gets 401 and is logged as rejected without any body details. Accepted events keep only type, call id,
  direction, numbers and status, never the raw body. The newest 500 events per provider are kept.
- LiveKit's server URL must be public HTTPS (the same guard as Ollama endpoints) and is checked again before each
  call. All other providers are called at fixed addresses.
- Every save, removal, test, sync, assignment and sandbox event is in the audit log (`telephony.*`).

## API

| Endpoint | Purpose |
| --- | --- |
| `GET /api/tenants/:id/telephony` | Providers with fields (secret values only as last four), status, webhook URL; numbers; latest 50 events; queues and campaigns to route to |
| `PUT /api/tenants/:id/telephony/:provider` | `{ fields }`; an empty or missing secret keeps the stored one |
| `DELETE /api/tenants/:id/telephony/:provider` | Removes credentials, numbers and events |
| `POST /api/tenants/:id/telephony/:provider/test` | Checks the credentials with the provider |
| `POST /api/tenants/:id/telephony/:provider/sync` | Replaces the provider's numbers; numbers it no longer lists lose their routing |
| `POST /api/tenants/:id/telephony/sandbox/event` | Posts a signed sample event through the webhook path |
| `PUT /api/tenants/:id/telephony/numbers/:number` | `{ queueId }`, `{ campaignId }` or `{}`; an inbound campaign also takes the number as the one callers dial |
| `POST /api/webhooks/telephony/:token` | Provider webhooks (no session; signature checked) |

Twilio signs the exact URL it called, so set the URL shown on the page (built from `APP_ORIGIN` or the Vercel
production domain). Preview deployments have other addresses and will fail Twilio's check.

For other server code, `providerCredentials(db, tenant, provider)` returns a workspace's decrypted credentials
(server side only), and `dashboard.telephony_number_target(e164)` finds which workspace and queue or campaign a
dialled number belongs to.
