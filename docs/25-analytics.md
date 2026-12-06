# Analytics

The workspace Analytics page (`/workspaces/<id>/analytics`) shows live figures for calls, campaigns, leads, quality scorecards and conversations. What a person sees depends on their role. The server decides it, not the page.

Code: `server/analytics.ts` (endpoint), `web/Analytics.vue` (page), `web/AnalyticsChart.vue` (calls chart), tests in `tests/dashboard.test.ts` ("analytics is levelled by role…").

## Why it changed

Before December 2026 the page read the Overview endpoint. It counted only the seeded conversations by status and queue, so it ignored the calls, campaigns, lead stages and scorecards that the simulator, dialer, voice worker and people write all day. Its numbers did not move. It was also open to every role with the module, including roles that should only see their own work.

## Overview page retired

Analytics replaced the separate Overview page. Its open, pending and closed counts and queue workload are the "Conversations now" section here, and the Command Center shows the same live counts to every role, including plans and roles without Analytics. The sidebar no longer lists Overview, and `/workspaces/<id>/overview` redirects to Analytics, or to the Command Center when the role or plan has no Analytics (`retiredPage()` in `web/App.vue`). The `overview` permission and endpoint stay (docs/10-navigation-by-role.md).

## Endpoint

`GET /api/tenants/:tenant/analytics?range=&campaign=&agent=`

| Parameter | Values | Default |
| --- | --- | --- |
| `range` | `today`, `7d`, `30d`, `90d`. Anything else is a **400** (`invalid_range`). | `7d` |
| `campaign` | A campaign slug inside the caller's scope | All campaigns in scope |
| `agent` | A member slug inside the caller's scope | All agents in scope |

The period runs from the start of the UTC day `N` days ago until now. Each figure is compared with the period of the same length right before it. Buckets are UTC hours for `today` and UTC days otherwise; the chart labels them in UTC.

Every number is aggregated per request from the live rows: `calls`, `campaigns`, `campaign_agents`, `campaign_teams`/`team_members`, `leads`/`lead_stage_events`, `evaluations` and `conversations`. Nothing is a stored snapshot, and no migration was needed.

The response always carries `level`, `range`, `from`, `to`, `generatedAt`, the filter `options` and the applied `filters`, plus a short `scope` description. Each section (`calls`, `leads`, `quality`, `conversations`, `campaigns`, `people`) is `null` when the level or the plan leaves it out.

## Levels by role

Checked with `context(db, tenant, actor, 'analytics')`: an active membership, an active tenant and subscription, the `analytics` permission and the Analytics plan module. Then the scope is applied in SQL.

| Role | Level | Sees |
| --- | --- | --- |
| Admin | `workspace` | Everything in the workspace; filter by any campaign or agent |
| Manager, Supervisor | `team` | Campaigns they manage (`campaigns.manager_id`), and agents who report to them (`reports_to`) or staff those campaigns (directly or through a team) |
| Quality analyst | `quality` | Scorecards across the workspace, with a per-agent score table. No calls, leads, campaigns or conversations |
| Agent | `self` | Their own calls, scorecards and credited lead stages, and the campaigns they staff. AI-handled calls are not theirs, so "Handled by AI" becomes "Quality score" |
| Viewer | `summary` | Workspace totals only. No campaign or agent tables and no filters |

Errors:

- **404** when the workspace is outside the caller's memberships, or a `campaign`/`agent` filter names something outside their scope (for example a manager filtering by another manager's campaign, an agent filtering by a colleague). A viewer's or quality analyst's drill-down is also a 404, because there is nothing at that level to drill into.
- **403** when the caller is in the workspace but lacks the `analytics` permission (HR, Finance) or the plan has no Analytics module.

A manager or supervisor with nobody reporting to them and no managed campaigns sees an empty team, with a notice that explains why. Before this change they saw every conversation in the workspace.

## Sections and plan modules

Each section also needs its own plan module, so a plan without the Call dashboard still gets the conversation figures it had before.

| Section | Needs | Not shown to |
| --- | --- | --- |
| Call figures and the calls chart | `calls` | Quality |
| Campaigns table | `campaigns` | Quality, Viewer |
| Leads | `crm` | Quality |
| Quality | `quality` | |
| Conversations now | `conversations` | Quality |
| Agents table | | Agent, Viewer (Quality sees a score-only version) |

Definitions:

- **Answered**: calls with `answered_at`. **Service level**: inbound calls answered within 20 seconds, out of inbound calls. **Average wait**: inbound ring-to-answer. **Average talk**: answered calls.
- **Handled by AI**: answered calls whose `agent_kind` is `ai`.
- **Leads**: leads created in the period by the stage they are at now (the bar), and stages reached in the period from `lead_stage_events` (the figures). For an agent, only stages credited to them.
- **Quality score**: the scorecard total as a percentage (`(greeting + accuracy + compliance + empathy + resolution) × 4`), with bands at 85% and 70% (`band()` in `web/labels.ts`).
- **Conversations now**: open, pending and closed as they stand, not by period.

## Page

- Filters in one row above the figures: Period, Campaign and Agent (only when the level has options), and Reset. They live in the URL (`?range=&campaign=&agent=`) with `history.replaceState`, so a link opens the same view. Clicking a campaign or agent name in a table drills into it.
- If a filter in the URL is outside the caller's scope, the page shows "That campaign or agent is not one you can see here." with a **Show everything I can see** button that clears the filters.
- The subtitle names the scope ("The whole workspace", "Your team: 14 campaigns you manage, 4 agents", "Your own calls, scorecards and campaigns") and the dates.
- The page re-reads every 60 seconds while the tab is visible, keeping the current figures on screen during the read. The "Updated" time shows when the figures were computed.

### Calls chart

Stacked columns, inbound under outbound, following the dataviz rules: columns at most 24px wide with a 4px rounded top and a 2px gap between the parts, a hairline grid with clean ticks, a legend, and a tooltip with both series and the answered count. Hover, or focus the chart and use the arrow keys, Home, End and Escape; a live region reads the active bucket. **Table** shows the same numbers as a table, so nothing depends on colour or hover.

Colours are tokens in `web/style.css` (light and dark each): `--viz-inbound`, `--viz-outbound` for the two series and `--viz-seq-1…5`, `--viz-rest` for the lead-stage ramp. The inbound/outbound pair passes the dataviz palette validator in both themes.

## Tests

`tests/dashboard.test.ts`, "analytics is levelled by role, scoped on the server, from live call, campaign, lead and quality rows", runs through `scripts/check-local.sh`. It covers each level's sections, the 404s for out-of-scope campaigns and agents, the 400 for a bad range, the 404 for another workspace, a viewer (by switching a member's role and restoring it), and a supervisor with an empty team. No new table, so no isolation test was added.
