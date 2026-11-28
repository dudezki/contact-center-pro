# Delivery and acceptance

| Milestone | Deliverables | Exit gate |
| --- | --- | --- |
| 0. Baseline | Confirm target folder, stack, identity, data store, demo catalog and optional voice scope | Record decisions and map any approved CONNECT. reuse |
| 1. Identity and provisioning | Sign-in, grants, tenant lifecycle, invitations, membership and database isolation | Creation-only, provisioning retry and cross-tenant access tests pass |
| 2. Subscription and workspace | Versioned plans, dependency checks, tenant context, switcher and module navigation | One user switches between tenants with different roles and plans |
| 3. Dashboard modules | Synthetic overview, conversations, analytics and exports | Tenant-safe aggregates, writes and downloads verified |
| 4. Voice sandbox | Optional LiveKit room grants, capacity enforcement and termination | Verify isolation with live credentials and synthetic calls if in scope |
| 5. Handover | Local setup, seed and reset instructions, deployment configuration, rollback and demo script | Browser walkthrough, automated checks and independent review of authorization completed |

## Required acceptance scenarios

| Scenario | Expected result |
| --- | --- |
| Jordan switches from Atlas to Beacon | Agent changes to Supervisor. Entitled modules and data update with no transient display of the old tenant's content. |
| Delayed response or two tabs | A stale response cannot render after a switch. Each tab keeps its own tenant while server-side checks still apply. |
| Provisioner and platform admin with no membership | Authorized platform actions succeed. Tenant dashboard and data APIs remain inaccessible. |
| Direct link, object ID or event from another tenant | No cross-tenant data, metadata, counts, download or event payload is disclosed. |
| Correct tenant with wrong role or plan | API denies the operation even if a client calls a hidden module directly. |
| Plan dependencies and downgrade | Invalid plan publication fails. Downgrade removes gated access and queued work cannot generate or deliver a restricted export. |
| Membership revoked in an open browser | The next request is denied. Affected streams and managed sessions disconnect within the specified target. |
| Seats, voice quota and final admin | Concurrent operations respect limits and preserve an active administrator. Failed admissions and provisioning retries leave consistent state. |
| Tenant database context | Tenant scope applies to reads, joins and writes. A pooled connection does not inherit scope across requests. |
| Voice and artifact boundaries | Room grants and export outputs belong to the authorized tenant. Public demo grants and mismatched worker metadata cannot access them. |
| Loading, empty and error states | Keyboard and mobile flows remain usable. Expired login, no workspace and failed switch give clear recovery actions. |

Run type checks, builds, API integration tests against PostgreSQL, and browser tests for switching and permission changes. Review isolation across API, persistence, jobs, cache and voice separately. Record commands, environments, results and skipped checks. If live credentials or voice are deferred, document the resulting acceptance gap and label the demo accordingly. No validation of implementation was performed during specification.
