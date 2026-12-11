# Landing page and sidebar by user level

## Landing page

Signing in, or opening `/`, lands on a Command Center:

1. The Command Center of the workspace this person last opened in this browser, if they still have an available membership there.
2. Otherwise the Command Center of their first available workspace.
3. Platform staff with no workspace membership land on the platform Command Center at `/platform`.
4. Anyone else sees the workspace list.

`/?choose=1` always shows the workspace list. The remembered workspace is stored in `localStorage` as `cc:last-workspace:<user id>` and holds only the opaque workspace id. A failed read or write is ignored, and the fallback is rule 2.

## Workspace sidebar

The sidebar lists only the pages in `sections`, which come from the `context` endpoint's role and plan check (`server/policy.ts`). The server checks every request again, so the sidebar is a convenience and never an access control.

The sidebar is arranged by the work, not by module (December 2026). A few pages are pinned at the top, then groups sit under category labels. `navCategories` in `web/App.vue` is the source of truth:

| Category | Groups and pages |
| --- | --- |
| *(pinned)* | Command Center, Approvals (count of what waits on you), My time |
| Work | Floor (Conversations, Call dashboard, Call records) · Campaigns (Inbound, Outbound) · Customers (Contacts, Companies, Prospecting, Leads) · Assistants |
| Insights | Reports (Analytics, Quality, Team performance, Exports) |
| People | Team (Members, Directory, Teams) · Time & pay (Schedule, Schedule templates, Attendance, Pay periods, HR rules) · Incentives (Agent points, Incentive quotes, Point rules) |
| Admin | Settings (General, Integrations, Approvals, System Logs) |

Every entry is filtered by `sections`. A category shows only when the person has a page in it, and a group left with one page renders as a plain link with that page's name (an agent sees Reports as a single Quality link, for example). So each level sees its own menu:

| Level | Sidebar |
| --- | --- |
| Agent | Command Center, My time; Floor (their own calls), Campaigns (their own), Assistants; Analytics (their own figures) and Quality under Reports |
| Quality analyst | Floor, Reports with Analytics (scorecards only) and Quality |
| Supervisor | Adds Exports and Customers (read only); Analytics covers their team (docs/25-analytics.md) |
| Manager | Adds Customers editing, Team performance |
| Tenant admin | Everything in the plan, Team, Settings and the plan card |

Messages has no sidebar entry: the chat button in the top bar opens it. The workspace row at the top of the sidebar (`web/WorkspaceSwitcher.vue`) switches workspaces and links to the full list; the user menu at the bottom no longer lists them.

Groups are an accordion: one open at a time, the group holding the open page opens on navigation, and the open group is remembered per browser as `cc:nav-open` (a group key only). Motion, tree lines and markers are in docs/UI-STANDARDS.md ("Sidebar groups are an accordion", "Sidebar tree and current page").

There is no Overview page any more (December 2026). The `overview` plan module and permission stay: they are the base workspace access that opens the Command Center and Assistants, and `GET /api/tenants/:id/overview` still feeds the Command Center's figures and the assistant's Workload source. The Command Center's live figures and Analytics (docs/25-analytics.md) replaced the page, so `/workspaces/<id>/overview` redirects to Analytics when the role and plan have it, otherwise to the Command Center. On the plan card and the sign-in page the module is named Command Center.

The plan card (plan name, seats, modules outside the plan) shows only to roles that manage members, because no other role can act on it.

The Campaigns group shows whenever `sections` includes `campaigns`. Its items, Inbound and Outbound, are sub-pages of that one section (`campaigns/inbound`, `campaigns/outbound`), so they behave like any group in the expanded sidebar and in the icon-rail flyout, and the top bar search lists them. A campaign's own page marks the list of its direction, and an approval profile marks Settings › Approvals.

## Platform sidebar

Platform pages use the same shell as workspaces, including the bottom-pinned user menu and the phone drawer. Each page shows only to the grant that uses it:

| Path | Page | Grant |
| --- | --- | --- |
| `/platform` | Command Center: subscription and grant figures for the grants held, workspaces needing attention, and links to the tools | Any platform grant |
| `/platform/workspaces` | Create a workspace and invite its first administrator | `provisioner` |
| `/platform/subscriptions` | Plans and suspension | `subscription_admin` |
| `/platform/grants` | Platform grants | `platform_admin` |

Opening a page the grant does not cover shows "Your platform role does not allow this page." The platform API endpoints check the grant on every request. Staff who also belong to a workspace get a workspace picker at the top of the platform sidebar, and a Platform console link in the workspace sidebar.

The platform Command Center has no assistant, because the assistant reads one workspace's data as the caller and platform grants never open a workspace.
