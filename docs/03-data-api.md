# Data and API contracts

Proposed greenfield default is Vue 3, Vite, TypeScript and Tailwind for the web app, a TypeScript API on Node.js with PostgreSQL for the dashboard, and a separate LiveKit integration if voice is enabled. The existing CONNECT. FastAPI token service can inform voice integration. Confirm runtime, identity provider, hosting and database migration tooling before implementation. Use managed identity or a vetted authentication library and secure cookie sessions with CSRF protection for cookie-authenticated writes.

| Entity | Key fields and invariants |
| --- | --- |
| User | Stable internal ID linked to verified identity-provider issuer and subject |
| Platform grant | User ID, role, status, granted by |
| Tenant | Immutable ID, unique slug, display name, lifecycle status |
| Membership | Unique tenant and user pair, tenant role, status, audit timestamps |
| Invitation | Tenant, verified invitee binding, role, expiry, status, hashed token, issuer |
| Plan version | Plan key, version, modules, limits, immutable after publication |
| Subscription | Tenant, plan version, status, revision, effective timestamp |
| Queue and conversation | Tenant key, tenant-scoped reference IDs, assignment, synthetic data |
| Voice session and export job | Tenant, requester, current state, expiry and idempotency key |
| Audit event | Actor, scope, action, target, outcome, correlation ID, timestamp |

Keep membership and subscription writes transactional with their authorization checks and audit records. Serialize seat-limit admission, voice quota reservation, final-admin changes and subscription transitions on the tenant's relevant lock or equivalent storage primitive. Count active voice reservations atomically, expire stale reservations, and release them on completion or dispatch failure. Scope idempotency by operation, tenant where applicable and caller. Reject conflicting reuse with a different payload.

## Proposed API

| Endpoint | Contract |
| --- | --- |
| GET /api/me | Return session identity and allowed platform capabilities |
| GET /api/me/tenants | List only active memberships and tenant availability |
| GET /api/tenants/{tenantId}/context | Return active role, effective modules, permissions and limits for the tenant |
| POST /api/platform/tenants | Create pending tenant with idempotent provisioning |
| POST /api/platform/tenants/{tenantId}/bootstrap-invitations | Issue initial admin invitation for an eligible tenant |
| POST /api/invitations/accept | Verify invitee and consume invitation atomically |
| PUT /api/platform/tenants/{tenantId}/subscription | Assign plan or change subscription status using expected revision |
| GET /api/tenants/{tenantId}/overview | Return tenant-scoped queue and conversation summaries (feeds the Command Center figures and the assistant's Workload source; there is no Overview page) |
| GET, PATCH /api/tenants/{tenantId}/conversations/{id} | Read or update a scoped conversation subject to assignment policy |
| GET /api/tenants/{tenantId}/analytics | Return tenant-scoped analytics |
| POST /api/tenants/{tenantId}/voice/sessions | Reserve quota and return a short-lived tenant-room join grant |
| POST /api/tenants/{tenantId}/exports | Queue an authorized report with an idempotency key |
| GET /api/tenants/{tenantId}/exports/{id}/download | Stream a ready artifact after fresh authorization |

Use tenant-prefixed collection routes for conversations and tenant membership administration. Use 401 for missing or expired authentication, 404 for resources outside the accessible tenant scope, 403 for known-scope authorization failures, and 409 for seat conflicts, stale writes and conflicting idempotency keys. Use 429 for temporary voice capacity or rate limits, with retry timing when known. Return stable error codes with correlation IDs and sanitized public messages.
