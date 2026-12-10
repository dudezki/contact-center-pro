# Contact Center Demo Dashboard

Specification package for a multi-tenant contact center demo. One identity can belong to several clients and use different roles and subscribed modules in each. Platform provisioning, tenant operations, subscription entitlements and tenant isolation are independent controls.

| Document | Purpose |
| --- | --- |
| [Product scope](01-product-scope.md) | Personas, subscription behavior and demo walkthrough |
| [Authorization and isolation](02-authorization-isolation.md) | Permissions, isolation boundaries and revocation |
| [Data and API contracts](03-data-api.md) | Entities, constraints and interface behavior |
| [Delivery and acceptance](04-delivery-acceptance.md) | Milestones, test matrix and handover |
| [Call center modules](08-call-center-modules.md) | Call dashboard, Quality, Team performance and their roles |
| [Quick view and quick edit](09-quick-view.md) | Magnifier and pencil in every table, slug pages, the shared drawer and their endpoints |
| [Navigation by role](10-navigation-by-role.md) | Landing page after sign-in, and the sidebar for each workspace role and platform grant |
| [Command Center chat](11-command-center-chat.md) | Chat layout, saved chat sessions per person, history drawer and floating chat |
| [Command Center attachments and activity log](13-command-center-files.md) | Attach or paste files for the assistant, storage and safety, streamed steps and reasoning |
| [Light and dark mode](12-dark-mode.md) | Theme switch, stored choice, colour tokens and the pinned chat input |
| [Assistants](13-ai-layer.md) | Workspace agents the Command Center hands tasks to, permission model, limits and timeouts |
| [Model providers](14-model-providers.md) | The platform's registry of language model platforms: JSON definitions, versions, rollback, tests, usage |
| [Voice agent (LiveKit)](15-voice-agent.md) | Real calls to a campaign's AI agent: browser test calls and phone numbers, the worker, tokens, setup steps |
| [Telephony providers](16-telephony.md) | Per-workspace carriers and voice agents (Twilio, Vapi, Telnyx, Vonage, Azure, LiveKit, Sandbox): adapters, credentials, numbers, signed webhooks, isolation |
| [Global dialer](17-dialer.md) | Dialpad on every page, caller IDs, international rules, per-minute rates, credit ledger and its isolation |
| [Run locally](18-run-locally.md) | Docker database, one-command setup, demo sign-ins, reset |
| [Contact enrichment](10-enrichment.md) | Enrich selected contacts from Data Hub or Apollo, field-level review, history, key storage and isolation |
| [Live updates, notifications and messages](11-live-updates.md) | Ably channels, scoped tokens, what pushes instead of polling, the notification bell, direct messages |
| [Chat windows](16-chat-windows.md) | The header's contact list, docked chat windows, online presence, phone layout, and the full-page fallback |
| [UI standards](UI-STANDARDS.md) | Lucky's conventions for tables, mobile cards, navigation, profile pages, drawers, popovers, floating windows and Assistants |
| [Backend specs](BACKEND-SPECS.md) | Provider-agnostic architecture and adapter registries, RBAC, migrations, people model, field audit, realtime, adding a provider |
| [Finance incentives](19-finance-incentives.md) | Agent qualifying points, incentive quotes and point rules |
| [HR basics](19-hr.md) | Directory, onboarding and signing, team signing, weekly schedules, HR profile and the persons model |
| [Attendance and pay periods](28-attendance-payroll.md) | Time clock and DTR, late/undertime/overtime, night differential, corrections and leave with approval, shift templates and rosters (overnight), configurable rules, pay periods and timesheets |
| [Organisation hierarchy](29-org-hierarchy.md) | **Phase 1 built** (the chart, its defaults and Settings › Organisation); later phases planned. CEO → site → department → team chart with assigned heads, chosen layouts with safe changes after confirming, approvals and visibility by branch, My Team page, live status, the subscription estimate and per-unit spend reporting (report-only by decisions 30–35) |
| [Approver resolvers](30-approval-resolvers.md) | **PR A built; PR B and C planned.** "My head" and "Head above" approval steps resolved from the org chart as of the request date, nearest-head defaults for HR request kinds, escalation after a workspace window, and delegation — feeding the existing engine (docs/27) from the chart (docs/29) |
| [Vapi assistants](19-vapi.md) | Vapi assistant linking, shared assistant instructions, bridge setup and webhook security |
| [Public home page and sign-up](22-public-site.md) | Signed-out home page at `/`, `/login`, `/signup?plan=`, public plan copy, what registration still needs |
| [Analytics](25-analytics.md) | Live call, campaign, lead, quality and conversation figures, levelled by role on the server; filters, chart and table view |
| [Companies](24-companies.md) | Company records linked to contacts (many per contact, one primary), the company page, moving free-text names, company enrichment |
| [Self-serve sign-up and trials](23-self-serve-signup.md) | Email accounts, verification, 14-day trial workspaces, password reset (`SELF_SERVE=1`); sales inbox and Stripe billing still to build |
| [Requested demos](26-demo-requests.md) | `DEMO_SITE_MODE=demo` on the public site: visitors request a demo and get emailed logins to a private two-hour copy of Northstar; `dev` keeps the account picker |
| [Approvals](27-approvals.md) | Per-workspace sign-off on chosen changes: rules by module and field, approval profiles with ordered steps, groups, the inbox, record locks, and how modules register their records |
| [System Logs](21-system-logs.md) | The unified AI and platform log: LangSmith-style traces, triggers, retention, privacy |
| [Codex kickoff prompt](05-codex-kickoff.md) | Paste-ready instructions for beginning implementation |

Target directory observed during planning is `/Volumes/MACBAK/Projects/contact-center-pro`. It contained no project files. The separate CONNECT. project at `/Users/dudezkie/Projects/contact-center-demo` documents a Vue 3/Vite/Tailwind frontend, FastAPI token endpoint and LiveKit agent workers. Treat it as a reference and evaluate any reuse before copying. This package makes no changes to either project.

Tenant means a client organization and is the isolation boundary. One client maps to one tenant for v1. Example roles, plan names, limits, and module assignments below are proposed demo defaults. Confirm them during kickoff.
