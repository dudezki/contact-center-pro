# AI Layer

Every plan has an AI Layer. A workspace's admins set up agents there, and the Command Center hands tasks to
them, agent to agent, on the workspace's own language model providers (BYOK, Settings, Integrations).

Code: `server/agents.ts` (API and runtime), the hand-off tool in `server/assistant.ts`, `web/AiLayer.vue` (page),
`web/Handoffs.vue` (sub-threads in the chat). Migration `014_ai_layer.sql`.

## Agents

| Field | Meaning |
| --- | --- |
| Name, slug | The slug comes from the name on create and never changes. The Command Center's model names the agent by it. |
| Purpose | One sentence. The Command Center reads it to decide when to hand the agent a task. |
| Instructions | Up to 8,000 characters from the admin: how the agent works and what its answers look like. |
| Data tools | Picked from the Command Center's read-only catalog (overview, conversations, call floor, campaigns, contacts, prospecting, leads, quality, team performance). |
| Who can use it | Roles that may invoke it. None ticked means every role. |
| Models | An ordered list of up to 4 `{ provider, model }` from the workspace's saved providers (a blank model uses the one saved in Settings, Integrations). The first is used; if it fails on its first request (down, rate limited, rejected key or model) the next takes over. An entry whose provider is removed or turned off is skipped. An empty list, or none left, uses the Command Center's own. |
| Can hand tasks to other agents | Lets the agent call other agents itself. |
| Active | Off means the Command Center never offers it. |

A workspace has at most 20 agents. The demo seeds three for Northstar (Campaign analyst, QA reviewer, Floor
monitor) and one for Beacon CX (Pipeline analyst), once, only in a workspace that never had agents
(`scripts/seed-ai-agents.ts`, also run on every Vercel build).

The voice AI agents on the call floor (`dashboard.ai_agents`, migration 006) are a different thing: they take
calls. AI Layer agents live in `dashboard.ai_layer_agents`.

## Page and controls

The AI Layer table has the usual control column. The magnifier (and the agent's name) opens the agent's profile
at `/workspaces/:id/agents/:slug` (the AI Layer itself is `/workspaces/:id/agents`; old `/ai` and `/ai/:slug`
links redirect there). The profile shows purpose, what the agent reads for the viewer, who can use it, which agents
it hands tasks to, and for admins its models, instructions, voice profile, simulator, last change and usage by day.

It is one list of agents. Voice agents are ordinary rows with a call chip ("Takes calls", "Makes calls", or a tinted
"Gatekeeper" for the workspace's default inbound agent); there is no separate voice block. Admins get *New agent*
at the top, plus *New Gatekeeper* while the workspace has none. Any agent with an inbound voice can be made the
Gatekeeper, or stop being it, from the Voice box on its profile (`PUT /voice/settings { inboundAgentId }`).

The profile's controls follow the viewer's privilege, from the `access` the server returns with it:

| Viewer | Sees | Controls |
| --- | --- | --- |
| A member whose role the agent allows, agent on | Purpose, what it reads for them, who can use it, hand-offs | None (read only) |
| Any other member, or the agent is off | Nothing: 404, "not found" page | None |
| Workspace admin (`ai_manage`) | Everything, any agent | Edit agent (drawer), Delete, voice profile, simulator |

The pencil in the table and Edit agent on the profile open the same editor drawer (`web/AgentEditor.vue`). Every
action is checked again by its own endpoint, so hiding a button is never the only guard.

## Permission model

An agent has no access of its own. It always acts as the person who asked:

- Its tools are its configured tools intersected with the tools the person's role and plan allow.
- Each tool runs the same handler as the dashboard page, as that person, in its own transaction with the tenant's
  row-level security, so an agent never reads more than the person could open, and never another workspace.
- `allowed_roles` only narrows who may invoke an agent. The server checks it again when the model names an agent.
- Contact details and internal ids are withheld from every model, as in the Command Center.
- Only admins (`ai_manage`) create, edit, delete agents or change the token cap. Everyone with the Command Center
  sees the agents they may use and what each reads for them, without instructions or usage.
- Every create, edit, delete and hand-off is in the audit log (`ai_agent.*`, `ai_settings.update`).
- All tools are read-only in this version.

## Orchestration

1. The Command Center's model gets a `delegate_to_agent` tool with an `agent` (enum of the slugs this person may
   invoke) and a `task` in plain words.
2. Each hand-off runs the agent's own tool loop (up to 6 steps) with its instructions, on the first of its models
   that answers. Once an agent has started on a model it stays on it, so no tool call or hand-off runs twice. Hand-offs in
   one turn run in parallel, alongside that turn's data tools.
3. The agent's reply goes back to the Command Center as a tool result, which its prompt treats as data. The
   Command Center writes the answer.
4. An agent set up to hand off may call other agents: at most 2 levels below the Command Center, never an agent
   already in the chain.
5. The answer carries `handoffs` (agent, task, status, reply, sources, tokens, duration, parent hand-off, the
   model that answered and any skipped first), and
   the saved chat turn keeps them, so the chat shows each as a collapsible sub-thread, nested when an agent called
   another, also after reopening the chat from history.

## Limits and cost

- Per question: at most 4 hand-offs in all, a 400k token budget for the run, 6 steps per agent.
- Per workspace per day: a token cap (default 2,000,000, admins change it on the AI Layer page), counted across
  the Command Center and all agents in `dashboard.ai_layer_usage`. From 90% of the cap no agents are offered; at
  the cap the Command Center answers in basic mode and says why.
- The per-person rate limit (10 questions a minute) still applies.
- Usage is recorded per day, agent, provider, model and person. Admins see each agent's runs and tokens, today's
  total against the cap, and 30-day tables by model and by person. Platform admins see totals across workspaces
  (Platform console, AI usage). Rows from before this was tracked show as "Before per-model tracking".
- Costs are not shown yet: they need a price per million tokens per model on the Model providers page.

## Timeouts

The Vercel function allows 300 seconds (`scripts/build-vercel.ts`; needs Fluid compute, on by default for new
projects). A question with agents works to a 240-second budget, without agents 50 seconds. Agents are told to
finish when 30 seconds remain and the Command Center when 15 remain, so an answer always comes back with what
was gathered. Live step-by-step progress over the same request is the Command Center activity log's job.

## API

| Endpoint | Who | Purpose |
| --- | --- | --- |
| `GET /api/tenants/:id/ai-agents` | Command Center users | Agents, catalog, roles, saved providers (admins), limits and usage (admins) |
| `GET /api/tenants/:id/ai-agents/:slug` | Command Center users | One agent's profile; 404 for an agent the caller may not use |
| `POST /api/tenants/:id/ai-agents` | admins | Create |
| `PATCH /api/tenants/:id/ai-agents/:agent` | admins | Update; send the loaded `version`, a stale one is 409 `agent_changed` |
| `DELETE /api/tenants/:id/ai-agents/:agent` | admins | Delete |
| `PUT /api/tenants/:id/ai-agents/settings` | admins | `{ dailyTokenCap }`, 10,000 to 100,000,000 |

## Profile page layout and activity log

The profile uses the contact record layout (`.contact-profile`): basic details on the left (status, who can use it,
models, voice, slug, last change, 30-day usage), the activity log in the middle, and connections on the right (data
tools, voice role and backend, campaigns that use it for calls, agents it hands tasks to and gets tasks from).
Admins get tabs in the middle for Instructions, Voice and Usage by day, and a compact Simulate button in the header opens the simulator (Type or Talk, as a caller or as the person the agent rings) as a floating window like the docked chat windows, with minimize and close (`web/AgentSimulator.vue`). On phones it fills the screen. On phones the columns stack.

The activity log reads `dashboard.ai_layer_agent_events` (migration 023, append only, tenant RLS) and, for admins,
the agent's voice sessions (test and phone calls). Events: created, edited (field names and version, never the
text), voice profile saved, campaign assigned or removed, and each hand-off (task cut to 200 characters, outcome,
model, tokens, time). Admins see every entry; other members see setup changes and only their own hand-offs.
