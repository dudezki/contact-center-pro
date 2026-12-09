# Assistants

Every plan includes Assistants. A workspace's admins set up agents there, and the Command Center hands tasks to
them, agent to agent, on the workspace's own language model providers (BYOK, Settings, Integrations).

Code: `server/agents.ts` (API and runtime), the hand-off tool in `server/assistant.ts`, `web/AiLayer.vue` (page),
`web/Handoffs.vue` (sub-threads in the chat). Migration `014_ai_layer.sql`.

## Provider-neutral execution contract

`server/agent-contract.ts` defines the canonical execution request, normalized events and response types, modality
inputs, and the adapter capability registry. The contract carries tenant, user, agent-version, deployment,
conversation and session identity, plus instructions, tools, knowledge and memory context, messages, normalized
runtime parameters and modality-specific input. Provider credentials and provider payloads do not belong in it.
Adapters declare capabilities; resolving an execution that requires an unsupported capability fails explicitly.

Assistant hand-off chat now enters `server/llm.ts` through this contract and the `language-model` adapter.
The adapter receives the already-authorized connection as server-side state, maps normalized prompts, messages,
tools and attachments to the current model client, and reports normalized usage. The Command Center's built-in
assistant and the LiveKit/Vapi voice paths have not yet moved behind this boundary. Legacy chat executions have no
deployment row yet, so the contract represents their deployment and conversation ids as nullable during migration.

The contract registry also holds the `ollama` adapter (`server/ollama.ts`) when the workspace uses its Ollama
connection as the agent chat backend; the request's `deployment.adapterKey` names which adapter runs it. See
"Chat backends" below.

The next steps are to wrap the voice paths, add versioned deployment records, and migrate chat and voice history
into a tenant-scoped conversation event store before enabling cross-channel memory. Public customer chat and
customer identity resolution are outside the first migration scope; staff chat and existing voice/campaign flows
remain the compatibility boundary.

## Chat backends

`server/chat-backends.ts` decides which model answers an agent chat (the simulator's typed turns and Command Center
hand-offs). The primary models are the agent's own model list, or the Command Center's provider when the list is
empty. A workspace admin can add its Ollama connection as the agent chat backend in Settings, Integrations:

- **Default**: Ollama first, then the primary models.
- **Fallback**: the primary models, then Ollama.
- **Not used**: the primary models only.

A model hands over to the next only when its first request fails with a provider problem (unreachable, rate limited,
rejected key or model, server error). Any other error stops the chat, and once a model has answered or called a tool
the run stays on it, so no tool call or hand-off runs twice. A hand-off records the models it skipped
(`skipped`, as before); the simulator withdraws anything a failed model streamed and returns the `model` that
answered. An Ollama entry in the agent's own list with the same model as the backend is tried once.

### Context a chat carries

Chat agents get the same context as voice agents, from the same compiler (`compileProfile` in
`server/voice-profile.ts`, with `modality: 'chat'`, which only changes the medium lines: no phone or voicemail rules).

- **Simulator**: an assistant with a voice profile gets the compiled `cc.voice-agent/v1` profile for the call
  direction, with the campaign's script, knowledge and documents in a campaign simulation, and the opening line. An
  assistant without one (chat only) is simulated with `channel: 'chat'`: the chat profile, no direction, no opening
  line, and the person writes first. The browser sends the whole transcript each turn, typed turns and call lines
  alike, with a side's neighbouring lines joined and the latest 40 kept (`mergeTurns`), so every model, including a
  fallback, sees the conversation so far.
- **Hand-offs**: an agent with a voice profile gets its compiled chat profile (shared instruction, identity, tone,
  opening line) plus the campaign context of up to three campaigns it works (not archived), the same
  `campaignContext` a call gets, when the person asking may see campaigns. Agents without a voice profile keep their
  plain instruction. Every hand-off also carries the Command Center conversation before the question (the last
  eight turns, text only, each cut at 1,500 characters) and, for a nested hand-off, the task of the agent that
  handed it over. All of it is context in the prompt, not instructions, and the agent still reads data only through
  the asking person's tools.

## Agents

| Field | Meaning |
| --- | --- |
| Name, slug | The slug comes from the name on create and never changes. The Command Center's model names the agent by it. |
| Purpose | One sentence. The Command Center reads it to decide when to hand the agent a task. |
| Instructions | Up to 40,000 characters from the admin: the single shared provider-independent behavior instruction for every deployment and modality. |
| Data tools | Picked from the Command Center's read-only catalog (overview, conversations, call floor, campaigns, contacts, prospecting, leads, quality, team performance). |
| Who can use it | Roles that may invoke it. None ticked means every role. |
| Current language-model route | Legacy agent-level ordered list of up to 4 `{ provider, model }` entries. This provider-specific routing is transitional and must move to deployment records; an empty list uses the Command Center default. |
| Can hand tasks to other agents | Lets the agent call other agents itself. |
| Active | Off means the Command Center never offers it. |

A workspace has at most 20 agents. The demo seeds three for Northstar (Campaign analyst, QA reviewer, Floor
monitor) and one for Beacon CX (Pipeline analyst), once, only in a workspace that never had agents
(`scripts/seed-ai-agents.ts`, also run on every Vercel build).

The voice AI agents on the call floor (`dashboard.ai_agents`, migration 006) are a different thing: they take
calls. Assistants live in `dashboard.ai_layer_agents`.

## Page and controls

The Assistants table has the usual control column. The magnifier (and the agent's name) opens the agent's profile
at `/workspaces/:id/agents/:slug` (Assistants itself is `/workspaces/:id/agents`; old `/ai` and `/ai/:slug`
links redirect there). The profile opens on its General tab, the canonical Agent view: identity, purpose, shared general instructions,
authorized tools, audience, and hand-offs. Admins also see the current knowledge/memory implementation status,
voice behavior settings, simulator, last change and usage. Activity and usage are separate from modalities.

It is one list of agents. Voice agents are ordinary rows with a call chip ("Takes calls", "Makes calls", or a tinted
"Gatekeeper" for the workspace's default inbound agent); there is no separate voice block. Admins get *New agent*
at the top, plus *New Gatekeeper* while the workspace has none. Any agent with an inbound voice can be made the
Gatekeeper, or stop being it, from the Voice box on its profile (`PUT /voice/settings { inboundAgentId }`).

The canonical agent currently stores its name, purpose, one shared instruction, tools, allowed roles, delegation flag
and active status. These are provider-independent identity and behavior fields. The profile displays the saved shared
instruction directly; it is not split into Chat and Talk instructions. Voice-specific behavior is an expandable
section within the Agent view, not a modality tab. Provider connections and credentials belong in Settings →
Integrations.

The existing model fallback list and voice profile are still legacy agent/workspace fields; they are not yet
independently addressable deployments. Editable prompt templates, knowledge-base sources, and persistent short- or
long-term memory are also not implemented. The execution contract has knowledge and memory context slots, but the
current agent chat runtime supplies empty context arrays. The UI states these limits instead of presenting fake
configuration controls.

Incremental architecture work still required:

1. Version the canonical agent definition and add provider-neutral prompt-template, knowledge-reference and memory
   policy fields.
2. Add tenant-scoped knowledge and conversation/memory services, including retrieval, event ordering, deduplication
   and isolation tests.
3. Add tenant-scoped deployment and integration-connection records; migrate the legacy model/voice configuration
   additively and preserve existing routes while both representations coexist.
4. Route chat and voice through the canonical runtime and bidirectional adapters, then prove continuity, provider
   switching, concurrency, capability rejection and recovery with automated tests.

The profile's controls follow the viewer's privilege, from the `access` the server returns with it:

| Viewer | Sees | Controls |
| --- | --- | --- |
| A member whose role the agent allows, agent on | Purpose, what it reads for them, who can use it, hand-offs | None (read only) |
| Any other member, or the agent is off | Nothing: 404, "not found" page | None |
| Workspace admin (`ai_manage`) | Everything, any agent | Edit agent fields directly on its profile, Save/Discard, Delete, voice profile, simulator |

The pencil in the table opens the editor drawer (`web/AgentEditor.vue`). On the profile, admins edit the displayed
identity, shared system prompt, tools, audience and model route directly in place; there is no separate details/edit
view. The model route leads, followed by the single system prompt and the agent's identity and capabilities. The
General, Logs and Traffic tabs separate configuration from history and usage, not from chat or voice modalities.
Save and Discard stay with those fields, and pending changes participate in the app's unsaved-change guard. Every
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
- Per workspace per day: a token cap (default 2,000,000, admins change it on the Assistants page), counted across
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

The profile keeps the agent's canonical configuration together in the Agent view, with data tools and linked records in
the adjacent connections region. There are no Chat/Talk profile tabs. Admins also get Activity and Usage by day.
Simulate opens the shared right-side drawer (`web/AgentSimulator.vue`) with one conversation and one pinned composer:
send typed text or use its microphone for a live voice session. Both modalities appear in the same transcript, with the
caller on the right and agent on the left; typed replies stream into the transcript, and voice transcript segments
update in place. There are no chat/voice mode tabs in the simulator. The microphone uses the configured LiveKit or
Vapi path, with call controls in the drawer; the drawer title identifies the voice provider. Chat and voice are one
conversation: starting a call sends the transcript so far as `history` (stored on the voice session, migration 044),
and the LiveKit worker or the Vapi assistant gets it in its instructions and greets as someone picking up
(`continueConversation`); typing after a call sends the call's lines with the typed turns. A chat-only assistant
(no voice profile) is not locked out: it is simulated as a text chat, titled *Chat simulation*, with no Call button
and a link to set up voice. The conversation lives in the drawer: closing it or starting a new conversation ends it,
and real customer conversations do not yet carry over between a chat and a call. An agent that takes both
directions can be simulated as either a caller or the person the agent rings. Edit and Delete stay available in the
drawer header while it is open. Unsaved settings disable simulation until saved. The same drawer is available from
Campaign Setup for the selected agent or inbound Gatekeeper; campaign simulations use the saved campaign script and
customer profile. On phones the drawer fills the screen and the profile columns stack.

The Logs tab reads the unified AI and platform log (`dashboard.runs`, [System Logs](21-system-logs.md)): the agent's
hand-offs as agent runs that open into their model calls and data tool reads, its setup events (created, edited
with field names and version but never the text, voice profile saved, campaign assigned or removed) and, for admins,
its test and phone calls. Admins see every entry; other members see setup changes and only their own hand-offs.
`dashboard.ai_layer_agent_events` (migration 023) is still written and feeds the log through a trigger.

## Nicknames and avatars

- **Nickname** (migration 033): a short first name people call an agent by, such as "Cara" for the Campaign analyst. It
  starts with a letter and has up to 30 letters, spaces, apostrophes, dots or hyphens, and is unique in the workspace
  ignoring case (`nickname_taken`). The Command Center's hand-off tool lists each agent with its nickname, so "ask
  Cara…" reaches the right agent, and the agent's own prompt says what people call it. Admins set it on the profile
  (Agent identity) or in the editor drawer; a save without the field keeps it. The migration named existing agents:
  the demo agents their usual names, a voice agent its voice name, others the next free name from a fixed list.
- **Avatar** (migration 032, `server/agent-avatars.ts`): an optional picture, shown in the Assistants list, on the profile,
  in the campaign voice agent picker, the campaign header and the simulator; `web/AgentAvatar.vue` shows initials
  without one. Admins click the profile picture to upload; the browser crops and scales it to 256×256 WebP (PNG as a
  fallback). The server accepts only PNG, JPEG or WebP by content (never SVG), up to 256 KB, and serves it with a
  sandbox CSP and nosniff. The URL carries the picture's hash, so a new picture is fetched at once.
- **Sample agents** (`scripts/seed-ai-agents.ts`): besides the first four, the demo adds an HR coordinator (Hana),
  Operations audit (Oscar), Lead qualifier (Leo) and Customer care advisor (Sofia) to Northstar, and Operations audit
  to Beacon, once each (an `ai_agent.sample:<key>` audit entry records it, so a deleted sample is not re-added). They
  use the existing data tools; there is no HR data tool yet. Northstar also gets Olivia, an outbound caller, and its
  **Gatekeeper**, "Inbound Agent (Gatekeeper)" (Ava, with a Northstar greeting and front-desk instructions), set as the
  workspace's default inbound agent. The Gatekeeper sample is skipped where a workspace already has a Gatekeeper, so a
  deploy never adds a second one. Demo-request copies get the agent but not the Gatekeeper role: `voice_settings` is
  not in `create_demo_tenant`'s copy list.
