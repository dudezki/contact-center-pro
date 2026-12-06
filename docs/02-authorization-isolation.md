# Authorization and tenant isolation

## Permission model

| Scope | Role | Allowed actions |
| --- | --- | --- |
| Platform | Tenant Provisioner | Create tenant, issue initial administrator invitation for an eligible pending tenant |
| Platform | Subscription Administrator | Read minimum tenant catalog metadata, assign plan, suspend or restore subscription |
| Platform | Platform Administrator | Manage platform grants and authorized platform console actions |
| Tenant | Tenant Administrator | Manage memberships and tenant settings, view subscription, operate entitled modules |
| Tenant | Supervisor | View tenant conversations and their team's analytics, start sandbox sessions, request exports where entitled |
| Tenant | Agent | Use the Command Center, view their own analytics, view and update assigned conversations, start sandbox sessions where entitled |
| Tenant | Viewer | Use the Command Center, view permitted read-only conversations, and analytics as workspace totals only |

A platform grant never satisfies a tenant permission. A tenant membership never satisfies a platform permission. Use explicit permission keys and one role per membership in v1. Tenant admins may grant supported tenant roles in their own tenant. Keep at least one active tenant admin on an operational tenant. Prevent a provisioner from directly granting themselves tenant access or routing the bootstrap invitation to their own account. Bind an expiring, single-use invitation to the tenant, intended verified identity and initial role. Creation, retry, acceptance and cancellation must be audited.

For tenant requests the API verifies authentication, active tenant membership, tenant and subscription status, required role permission, module and dependency entitlements, resource ownership and operation limits. Apply any narrower resource rule such as agent assignment. Deny by default. Gate platform routes independently by specific platform permission and restrict them to platform metadata. The UI renders effective capabilities supplied by the API. Every protected API action evaluates policy again.

## Isolation controls

- Derive actor identity from the verified session. Resolve the tenant from the API route and evaluate membership against the database. Treat request body IDs, headers, token metadata and cached UI capabilities as untrusted inputs.
- Use shared PostgreSQL with a tenant key on tenant-owned rows. Tenant-facing data access explicitly filters by tenant, including joins, search, counts and mutations. Tenant-aware foreign keys prevent linking objects across tenants. Use row-level security as defense in depth with a restricted application database role and transaction-local tenant context. Verify defaults with missing context and pooled connection reuse. Separate platform catalog and migration privileges from runtime tenant access.
- Include tenant and authorization context in private caches. Prefer private non-cacheable responses for sensitive data. Tag events, jobs and artifacts with tenant scope. Recheck current access and entitlement before executing queued exports and again at download. Authorize object access before streaming through the application and keep storage private.
- Use a separate authenticated tenant voice token route. Derive room, persona and permissions from authorized server state. Issue short-lived, room-scoped tokens with least required media permission. A grant for the existing public demo must never authorize a tenant room. Validate worker assignments against server-issued tenant call records. Sanitize metadata and keep transcript persistence disabled by default.
- Membership revocation, role changes and subscription changes take effect on the next protected request after commit. Avoid long-lived authorization snapshots. Disconnect affected active subscriptions and managed voice participants. Use a durable control action committed with the policy change, retry failures, and reconcile stale sessions. Block new access immediately and target active disconnection within 30 seconds in acceptance testing. Surface failures operationally and use a bounded server-side call lifetime.
- Audit tenant creation, plan and status changes, platform grants, membership changes, exports, voice admissions and significant authorization denials. Record actor, scope, effective action, outcome, timestamp and correlation ID. Restrict access to audit records and omit secrets, tokens and conversation content.

Use synthetic data throughout the demo. Verify the isolation of prompts, credentials, transcripts, recordings, logs and generated artifacts before enabling any feature that touches those resources.
