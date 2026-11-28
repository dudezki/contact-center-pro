# Dashboard behavior and handover

The dashboard follows the global UI engineering requirements and this project's product scope. It uses semantic HTML controls, visible focus, responsive navigation, a neutral palette with one accent, and no application animation.

| Surface | Loading | Empty or restricted | Recovery |
| --- | --- | --- | --- |
| Sign-in | Submit acknowledges sign-in and blocks duplicate requests. The demo account picker opens downward, or upward when the space below is short, and supports arrow keys, Home, End, Enter and Escape. It fills only the username. | Expired sessions clear protected views. | Re-enter credentials and continue to the requested route. |
| Workspace selection | Membership and identity load before workspace content. | No-membership accounts see invitation acceptance and any granted platform actions. | Select a current membership or accept an invitation. |
| Workspace modules | A navigation aborts the preceding requests and clears old content. | Empty sections explain the missing data. Denied or suspended routes show a neutral page. | Retry or switch to a workspace that is available. |
| Conversations | Status and assignment changes wait for server confirmation. | Agents see only assigned conversations. Read-only roles see plain status text. | Retry failed changes. |
| Reports | Reports show queued, ready or canceled. | Only a currently authorized requester can download an artifact. | Refresh the list for status. A fresh request is required after cancellation. |
| Administrative forms | Pending writes block repeat submission. | Restricted actions are also denied by the API. | Keep input on failure, refresh stale subscription revisions and confirm before discarding edits. |

The workspace URL is per tab. The app checks current access on navigation, every eight seconds while the workspace is open, and on document visibility changes. PostgreSQL and the API enforce committed policy changes on each new protected request. The browser check measures foreground behavior. Offline and background tabs depend on browser scheduling and connectivity. There are no managed voice sessions or live dashboard streams in this release.

The export worker runs in the local API process. A downgrade, suspension, role change or deactivation cancels affected jobs and removes affected published artifacts in the same tenant transaction. Each new download is reauthorized. The worker resumes queued jobs after an app restart. Report artifacts remain in private database storage and expire from the download interface after one day.

Setup, reset, the demo walkthrough and rollback are in the [root README](../README.md).

## Acceptance evidence

| Path | Status | Evidence |
| --- | --- | --- |
| Happy | Verified | PostgreSQL and API checks cover provisioning, invitations, conversation edits and CSV generation. Chrome covers sign-in and workspace navigation. |
| Error | Partial | Direct links, signed-out sessions, permission errors and stale revisions are covered. A full offline and timeout walkthrough remains open. |
| Empty | Verified for the demo | API checks exercise an empty workspace and platform-only identities. A newly activated workspace has no seeded conversations. |
| Loading | Verified for switching | Chrome delays a Beacon response and verifies that it does not render after switching to Atlas. |
| Permission | Verified for the demo | SQL covers row security and context reset. API covers cross-tenant access, role, plan, assignment and revocation. Chrome covers foreground access removal. Independent source review confirmed the changes addressing tenant lock order and durable export invalidation. |
| Mobile | Verified for the walkthrough | Chrome checks workspace navigation and conversations at 375 px without page overflow. |
| Accessibility | Partial | Chrome verifies focus after workspace navigation and runs the walkthrough with reduced motion. A manual screen-reader audit remains open. |
| Recovery | Partial | Tests cover bootstrap retry and cancellation, seat contention, revocation and invitation-based reactivation. A deployment rollback drill and background-tab timing remain open. |

Live voice and managed-session termination require a separate Milestone 4 run. The demo has local synthetic authentication and no production deployment.
