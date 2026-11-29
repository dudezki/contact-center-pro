# Global dialer

People an admin has enabled get a phone button in the workspace header. It opens a dialpad on every page (a
bottom sheet on phones). Code: `web/Dialer.vue`, `web/DialerAdmin.vue` (Members page), `web/dialing.ts` (number
rules shared with the server), `server/dialer.ts`. Migration `019_dialer.sql`. Tests: `tests/dialing.test.ts`,
the dialer test in `tests/dashboard.test.ts`, `db/tests/dialer_isolation.sql`.

**Calls are simulated.** A dialed call appears on the Call dashboard as the person's outbound call and is charged,
but no carrier or audio is connected. Placing real calls through Twilio, Telnyx or LiveKit SIP is the next step.

## Dialing

- **Caller ID** ("dialer ID"): one of the numbers an admin assigned to the person, from the workspace's synced
  voice numbers (Settings, Integrations, Telephony). The last one used becomes the default.
- **Number**: typed in any common form, with the country picked in the dialpad:
  `+44 20 7946 0958`, IDD `0044 …` or `011 44 …`, or national `020 7946 0958` (trunk 0 dropped). The dialpad
  shows the E.164 result and whether it is international before the call.
- **International** means a different country calling code from the caller ID. It needs the person's
  international permission and, when an admin limited it, one of their allowed countries.
- One live call per person. Hang up from the dialpad.

## Credit

- Money in the workspace's currency (default USD), kept in an append-only ledger per person: top-ups, monthly
  allowance, adjustments, holds, releases and charges. The balance is the ledger's sum.
- Rate per minute: the longest matching prefix in the workspace's rates (a country code such as 44, or narrower
  such as 447), otherwise the default rate.
- A call starts only when the balance covers the hold (rate × hold minutes, default 5), which is held at once.
  Hanging up releases the hold and charges each started minute. A call can never run longer than the balance
  covered at the start (at most an hour); one left open ends on the next read, charged to that limit.
- The monthly allowance tops the balance up to that amount once a month, on first use.
- Admins add credit, or take it away with a negative amount (never below zero), with an optional note.

## Admins (Members page, Dialer)

Per person: dialer on or off, caller IDs and default, international on or off with allowed countries, monthly
allowance, balance, calls this month, and Add credit. For the workspace: currency, default rate, hold minutes and
per-country rates.

## Isolation and security

- Six tables, reachable only by the control role under row-level security on `dashboard.tenant_id`; the tenant
  role has no access. Caller IDs reference the same workspace's numbers by composite foreign key.
- People read only their own dialer; only admins (`members`) read or change anyone else's. Another workspace's
  admin gets 404. The ledger cannot be updated or deleted, even by the server's role.
- Every call, hang-up, account change, credit and rate change is in the audit log (`dialer.*`).
- Needs the plan's Call center module; other plans have no dialer.

## API

| Endpoint | Who | Purpose |
| --- | --- | --- |
| `GET /api/tenants/:id/dialer` | anyone | Own state: enabled, balance, caller IDs, live call, recent calls |
| `POST /api/tenants/:id/dialer/calls` | enabled people | `{ to, country, numberId }` starts a call |
| `POST /api/tenants/:id/dialer/calls/:call/hangup` | the caller | Ends and charges it |
| `GET /api/tenants/:id/dialer/admin` | admins | Settings, rates, people with balances, voice numbers |
| `PUT /api/tenants/:id/dialer/settings` | admins | `{ currency, defaultRate, holdMinutes, rates }` |
| `PUT /api/tenants/:id/dialer/accounts/:user` | admins | `{ enabled, international, countries, monthlyAllowance, numberIds, defaultNumberId }` |
| `POST /api/tenants/:id/dialer/accounts/:user/credit` | admins | `{ amount, note }` |
