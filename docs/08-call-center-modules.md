# Call center modules

Northstar Contact Solutions is a fictional call center company on Enterprise plan version 2. That version adds three modules. Plan versions are immutable, so Beacon CX stays on version 1 until a subscription administrator assigns the plan again, which always picks the latest version.

| Module | Depends on | What it shows |
| --- | --- | --- |
| Call dashboard (`calls`) | Conversations | Live calls with direction (inbound or outbound), queue, the human or AI agent on the call, status and time. Also shows agent states, queue waiting, longest wait, service level (answered within 20 seconds), AI share and abandon rate for the last 12 hours. |
| Quality (`quality`) | Conversations | Scorecards on closed, assigned conversations. Each scorecard rates greeting, accuracy, compliance, empathy and resolution from 1 to 5 and adds notes. A conversation gets one scorecard, and nobody scores their own work. |
| Team performance (`performance`) | Analytics, Quality | Handled volume, resolution rate, average handle time and average quality score for each agent. |

## Roles

| Role | Call dashboard | Quality | Team performance | Other |
| --- | --- | --- | --- | --- |
| Admin | View all | View all, score | View | Members, assignment, exports |
| Manager | View all | View all, score | View | Assignment, exports. Reads the roster but cannot change memberships. |
| Supervisor | View all | View all | | Exports |
| Quality analyst | View all | View all, score | | Reads every conversation. Cannot update them. |
| Agent | Own calls only, plus agent and queue state. Sets their own status. | Own scorecards only | | Updates assigned conversations |
| Viewer | | | | Unchanged |

An agent's status is one of Available, Break, Training or Offline. On a call and Wrap-up come from the agent's live calls and are not stored. The dashboard refreshes every 5 seconds while open.

## Demo activity

Calls are synthetic, and customer numbers use the fictional 555 range, stored already masked. With `DEMO_SIMULATION=1`, the API process moves calls through queued, ringing, talking, hold, wrap-up and ended, roughly every 4 seconds. It does this for tenants whose plan includes the Call dashboard, under the tenant-scoped database role. It routes calls only to humans who set themselves Available and to idle AI agents, and it never changes a person's own status. Without the flag, the seeded calls stay as a static snapshot.

Seeded accounts: `ns-admin`, `ns-manager`, `ns-quality` and `ns-agent`. The colleagues `maya.reyes`, `leo.tan` and `ana.cruz` and the AI agents Aria, Orion and Iris fill out the floor. The colleagues cannot sign in.

There is no live voice or telephony integration. Live voice remains Milestone 4.
