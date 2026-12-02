# Finance: incentive quotes for human agents

Basic, demo-level module (PR #41). A finance user sees each human agent's qualifying points for a period and turns them into incentive quotes.

## Access

- Role `finance` (membership role, migration 024): actions `overview`, `finance`, `finance_manage`. Admins have `finance` and `finance_manage` too. No other role can read the pages or the API (403).
- Not tied to a plan module yet: any workspace with a finance member or admin sees it.
- Demo account: `ns-finance` in Northstar (`scripts/seed-finance.ts`, added on every Vercel build if missing).

## Points

Derived from data the platform already records (`server/finance.ts`), counted per human agent (active members with the `agent` role) for the period. Each metric belongs to a track, so inbound service and outbound sales work both earn points:

| Track | Metric | Source | Default points |
| --- | --- | --- | --- |
| Every call | Answered calls | `calls` with `agent_kind='human'`, answered in the period | 1 |
| Every call | Resolved conversations | `conversations` closed, assigned to the agent, opened in the period | 2 |
| Inbound | First-contact resolutions | closed conversations with a known customer who did not open another conversation or call in within 7 days | 3 |
| Inbound | Satisfied customers (CSAT 4–5) | `customer_ratings` with score 4 or 5, created in the period | 4 |
| Inbound | Scorecards at 85 or above | `evaluations` with score ≥ 85, created in the period | 5 |
| Outbound | Answered campaign calls | the answered calls above that belong to a campaign | 1 |
| Outbound | Marketing qualified leads (MQL) | `lead_stage_events` stage `mql` credited to the agent | 3 |
| Outbound | Sales qualified leads (SQL) | stage `sql` (lead status `qualified`) | 8 |
| Outbound | Won leads | stage `won` (lead status `converted`) | 15 |

Point rules (per workspace): points per metric, metric on or off, currency, amount per point, the qualifying threshold (default 25 points, USD 0.75 a point) and the incentive tiers.

### Lead stages (migration 035)

- Moving a lead to MQL, SQL or Converted records each stage it reached (SQL implies MQL; Converted implies all three) in `lead_stage_events`, once per lead: moving a lead back and forth cannot earn points twice. `dashboard.record_lead_stages()` does this from `updateLead` and the seed.
- A stage is credited to the human agent (role `agent`) who handled the person's most recent answered call in the 30 days before it (`dashboard.lead_stage_credit()`), not to the person who changed the status. With no such call it is recorded uncredited and earns no one points; the Agent points page counts those.
- Leads that were already qualified or converted when the migration ran got their stages dated at their last update.

### Customer ratings (CSAT)

- `customer_ratings`: a score 1–5 and an optional comment (500 characters) for one call or one conversation, credited to the agent who handled it (read from the record, never from the request). One rating per call or conversation; recording again replaces it.
- Staff with the `evaluate` permission (quality, manager, admin) record what the customer said from the call or conversation quick view (`web/CustomerRating.vue`), source `staff`. Only answered calls handled by a human agent can be rated. A post-call survey integration (source `survey`) is not built yet.
- Anyone with Quality access sees the rating in the quick view; an agent only for their own calls and conversations (404 otherwise).

### Tiers

- 1 to 5 tiers per workspace (`finance_settings.tiers`), each a name, the points from which it applies and a multiplier (1–5). Points must rise and multipliers must not fall. An empty list means the built-in tiers: Bronze from 25 points (× 1), Silver from 60 (× 1.1), Gold from 120 (× 1.25).
- The highest tier an agent's qualifying total reaches multiplies the amount: points × amount a point × multiplier. Below the qualifying threshold there is no tier. The Agent points page shows the tier, and how many points the next one needs.
- A quote snapshots its tier name and multiplier with its lines and rate.

## Quotes

- One quote per agent per period. Generating again refreshes a draft; an approved quote is final (409).
- A quote snapshots its lines, rate, currency, tier and multiplier, so later rule changes never change it.
- Numbers are per workspace from INC-1001. The drawer is addressable at `/workspaces/:id/quotes/inc-1001`.
- Writes are audited: `incentive.create`, `incentive.refresh`, `incentive.update`, `incentive.approve`, `incentive.delete`, `finance.rules`, `rating.record`.

## API

`GET /api/tenants/:id/finance/points[/YYYY-MM-DD~YYYY-MM-DD]` (default: last 30 days), `GET|POST /finance/quotes` (`{ agentId, from, to }` or `{ all: true, from, to }`), `GET /finance/quotes/inc-1001`, `PATCH /finance/quotes/:uuid` (`{ note }`, `{ status: 'approved' }`), `DELETE /finance/quotes/:uuid` (drafts), `GET|PUT /finance/rules` (`tiers` optional on PUT: left out, the saved tiers stay). The points view also returns each agent's `tier`, `multiplier`, `trackPoints` and `nextTier`, and the period's `funnel` (MQL, SQL, Won, uncredited stages, CSAT count, average and positive).

Ratings: `POST /api/tenants/:id/ratings` (`{ callId | conversationId, score, comment? }`, permission `evaluate`), `GET /ratings/call/:uuid` or `/ratings/conversation/:uuid` (permission `quality`; returns `{ rating, canRate }`).

## Later

Payout export, agent self-view of their own points, capped rules, a post-call CSAT survey integration, a plan module for Finance, HR links (pay groups).
