# Finance: incentive quotes for human agents

Basic, demo-level module (PR #41). A finance user sees each human agent's qualifying points for a period and turns them into incentive quotes.

## Access

- Role `finance` (membership role, migration 024): actions `overview`, `finance`, `finance_manage`. Admins have `finance` and `finance_manage` too. No other role can read the pages or the API (403).
- Not tied to a plan module yet: any workspace with a finance member or admin sees it.
- Demo account: `ns-finance` in Northstar (`scripts/seed-finance.ts`, added on every Vercel build if missing).

## Points

Derived from data the platform already records (`server/finance.ts`), counted per human agent (active members with the `agent` role) for the period:

| Metric | Source | Default points |
| --- | --- | --- |
| Answered calls | `calls` with `agent_kind='human'`, answered in the period | 1 |
| Resolved conversations | `conversations` closed, assigned to the agent, opened in the period | 2 |
| Scorecards at 85 or above | `evaluations` with score ≥ 85, created in the period | 5 |
| Answered campaign calls | the answered calls above that belong to a campaign | 1 |

Point rules (per workspace): points per metric, metric on or off, currency, amount per point, and the qualifying threshold (default 25 points, USD 0.75 a point).

## Quotes

- One quote per agent per period. Generating again refreshes a draft; an approved quote is final (409).
- A quote snapshots its lines, rate and currency, so later rule changes never change it.
- Numbers are per workspace from INC-1001. The drawer is addressable at `/workspaces/:id/quotes/inc-1001`.
- Writes are audited: `incentive.create`, `incentive.refresh`, `incentive.update`, `incentive.approve`, `incentive.delete`, `finance.rules`.

## API

`GET /api/tenants/:id/finance/points[/YYYY-MM-DD~YYYY-MM-DD]` (default: last 30 days), `GET|POST /finance/quotes` (`{ agentId, from, to }` or `{ all: true, from, to }`), `GET /finance/quotes/inc-1001`, `PATCH /finance/quotes/:uuid` (`{ note }`, `{ status: 'approved' }`), `DELETE /finance/quotes/:uuid` (drafts), `GET|PUT /finance/rules`.

## Later

Payout export, agent self-view of their own points, tiered or capped rules, a plan module for Finance, HR links (pay groups).
