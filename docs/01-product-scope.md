# Product scope

## Demo outcomes

- A platform provisioner creates a tenant and issues a bootstrap invitation for its first administrator. Their platform role grants provisioning only. Any tenant operation requires a separately assigned tenant membership and role.
- A platform subscription administrator assigns or changes a tenant plan. A tenant administrator manages operations and memberships within their assigned tenant and can view its plan.
- A shared operator signs in once, selects an assigned tenant, and sees its role, modules and synthetic operational data. Switching tenant updates all three. An operator is a member of each tenant they can operate, including when they also hold a platform role.
- A tenant-only user lands directly in their assigned tenant. An account without memberships sees a no-workspace state and any platform console actions it explicitly holds.

## Proposed plan catalog

| Plan | Modules | Active member limit | Concurrent voice sessions |
| --- | --- | ---: | ---: |
| Starter | Command Center, Conversations | 5 | 0 |
| Professional | Starter modules plus Analytics and Voice Sandbox | 20 | 2 |
| Enterprise | Professional modules plus Exports | 50 | 5 |

Voice Sandbox depends on Conversations. Exports depends on Analytics. Validate dependencies when publishing a plan and resolve effective module availability on the server. Plan versions are immutable. A tenant's subscription points to a specific version. v1 excludes add-on overrides, real billing and payment collection.

An active subscription enables plan modules. Suspension blocks tenant operations. Platform staff with the appropriate permission can restore the subscription. A downgrade hides unavailable navigation and blocks API calls and jobs for affected modules. Keep existing data under the same tenant scope. If headcount exceeds a new limit, retain existing memberships and reject additions or reactivations until capacity is available. Reduced voice capacity blocks new admissions at or above the new limit. Disabling Voice or suspending the tenant ends affected managed demo sessions under the revocation rules.

## Demo walkthrough

Seed fictional Atlas Support on Starter and Beacon CX on Enterprise. Give Jordan an Agent role in Atlas and a Supervisor role in Beacon, a separate tenant admin in each, and a tenant creation-only user with zero memberships. Include tenant-distinct conversations, queues and metrics. Demonstrate different menus, data, and actions for Jordan. Test a previously copied Beacon link while signed in as an Atlas-only user and test an Enterprise export after Beacon moves to Starter.

## Interface behavior

Show the current tenant and effective role in the header. List active memberships in the switcher, with a clear empty state for accounts without workspace access. The URL represents tenant context per browser tab. A switch cancels outstanding requests and subscriptions, clears tenant-specific screen state, and loads the next tenant's capabilities before showing its data. Discard responses tagged with an older switch request. Warn before abandoning unsaved changes. An active voice session in the current tab must finish or be ended before switching.

Handle loading, empty data, expired login, suspended access, network errors and denied deep links. If a switch fails, keep the previous tenant only when its access can still be verified. Otherwise show a neutral workspace selection or sign-in state. Support mobile layouts, keyboard switching, visible focus and screen-reader announcements.

Use synthetic contacts, transcripts and metrics. Live calls, if included, use fake scenarios and require explicit microphone activation. Exclude PSTN, real customer data, production retention commitments, tenant-controlled prompt execution and cross-tenant analytics from v1.
