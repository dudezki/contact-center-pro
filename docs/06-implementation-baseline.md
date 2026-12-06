# Milestone 0 implementation baseline

This document resolves implementation choices for the first synthetic demo build. Product requirements and acceptance scenarios remain in the original specification package.

## Stack and delivery scope

- Use Vue 3, Vite, TypeScript and Tailwind for the dashboard, a Node.js TypeScript API and PostgreSQL 16 for persistence. Serve the browser and API from one origin. Keep schema migrations versioned and run them with a database role separate from application runtime roles.
- Use a vetted identity integration with secure server-side sessions. Key identities by verified issuer and subject. Choose the identity provider and hosting target before implementing real sign-in. No production account or service is assumed.
- Seed Atlas Support and Beacon CX with the proposed catalog and synthetic personas. Defer live voice for the first dashboard release. Keep the proposed plan versions intact and suppress Voice Sandbox in effective capabilities while the integration is disabled. Report voice acceptance separately.
- Use CONNECT. as a read-only reference. Its public token endpoint and grants stay outside the tenant authorization boundary. Review any reusable code for ownership, dependencies and tenant isolation before incorporating it.

## Tenant lifecycle

1. A provisioner creates a pending tenant and issues an invitation to a verified identity other than their own. Provisioning retries return the original tenant for the same request. Pending invitations can be canceled or replaced with audit events.
2. The invitee accepts once. Acceptance creates the first active Tenant Administrator membership in the same transaction. An assigned, active subscription and an active administrator are both required for activation. Whichever transaction satisfies the second prerequisite activates the tenant under the same tenant lock.
3. Subscription suspension blocks tenant operations, including tenant-plane settings and plan reads. A user with an active membership can see that the workspace is suspended and how to recover. A Subscription Administrator can restore the subscription through the platform console.
4. Serialize membership and subscription changes with tenant activation and seat admission. Reject changes that remove the last active administrator from a tenant that has been activated, including during suspension.

## Initial action policy

| Action | Roles | Scope and conditions |
| --- | --- | --- |
| Create tenant and issue or cancel a bootstrap invitation | Tenant Provisioner | Platform route. Invitations require a pending tenant without an active administrator. |
| Assign, suspend or restore a subscription | Subscription Administrator | Platform route. Require the expected subscription revision on changes. |
| Manage platform grants | Platform Administrator | Platform route. Additional platform actions require explicit grants. |
| View plan and manage tenant settings or memberships | Tenant Administrator | Active tenant and subscription. Apply seat and final-admin rules to membership changes. |
| Read overview | Every tenant role | Overview module: the base workspace access behind the Command Center and its figures (there is no Overview page). Agent aggregates use only conversations visible to the Agent. |
| Read conversations | Tenant Administrator, Supervisor, Agent, Viewer | Conversations module. Agents can read only their assigned conversations. |
| Update conversations | Tenant Administrator, Agent | Conversations module. Agents can update status on their assigned conversations. Tenant Administrators may also change assignment within the tenant. |
| Read analytics | Every tenant role except HR and Finance | Analytics module. Aggregate only data inside the requested tenant, levelled by role in SQL: admin the workspace, manager and supervisor their team, quality scorecards, agent their own work, viewer totals (docs/25-analytics.md). An out-of-scope campaign or agent filter is a 404. |
| Request or download an export | Tenant Administrator, Supervisor | Exports and Analytics modules. Downloads are limited to the requester with current access. |

Tenant role rows require an active membership. Return 404 when the tenant or object is outside the caller's accessible scope, including an unassigned conversation requested by an Agent. Return 403 when the caller has access to the tenant but lacks the action permission or entitlement.

Add tenant-scoped membership list, invitation, role-change and deactivation routes before the Milestone 1 exit gate. Add a platform bootstrap cancellation route alongside invitation creation. Bind invitation acceptance to a verified identity and record consumption, membership creation and activation atomically.

## Jobs and revocation

Persist revocation events in the same transaction as policy changes. Deliver them through a durable worker and reconcile interrupted sessions. Measure the 30-second acceptance target from the policy transaction commit to receipt of the disconnect by the affected client or managed participant.

Check export access when enqueueing, before generation and before publishing the artifact. Serialize the publication transition with policy changes, store intermediate output privately and discard it if current policy denies publication. Reauthorize downloads against current policy. Exercise revocation between generation and publication in an integration test.

## Dashboard UI baseline

Apply the global UI engineering requirements for keyboard access, focus visibility, responsive layouts, reduced motion and explicit loading, empty, denied, suspended and recovery states. Keep the selected tenant and effective role visible. The URL owns the workspace context per tab. On switch, clear tenant-specific content and keep late responses from rendering under the new tenant. Confirm before abandoning unsaved changes.

Confirm the source of the user's standard UI specs before committing visual tokens or layouts. The CONNECT. reference has a documented design system whose dashboard applicability remains to be confirmed.

## Verification status

The local environment has Node.js 24.13.0, npm 11.8.0 and PostgreSQL 16.13 executables. PostgreSQL did not respond on the default local socket during inventory. There is no Git repository in this workspace. Application, database, browser and independent authorization checks are pending implementation.
