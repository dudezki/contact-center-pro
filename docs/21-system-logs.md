# System Logs: the unified AI and platform log

One append-only log, `dashboard.runs` (migration 030), records what the AI and the platform did in a workspace. It is
shaped like a LangSmith/LangGraph trace, without depending on LangChain: every row is a **run** with a `trace_id` and
a `parent_id`, so one Command Center question reads as a tree of steps. Field names follow LangSmith's run model
(type, name, inputs, outputs, error, start/end, tokens, tags, metadata), so the log can later be exported to
LangSmith, Langfuse or an OpenTelemetry collector without reshaping it.

## Run types

| Type | What it is | Written by |
|---|---|---|
| `chain` | One Command Center question (the root of its trace) | `server/assistant.ts` via `server/traces.ts` |
| `llm` | One model request: provider, model, input/output tokens, what came back (answer, tool calls, refusal) | same |
| `tool` | One data tool read, as the person who asked | same, and `server/agents.ts` for agents' reads |
| `agent` | A hand-off to an AI Layer agent, with its own `llm` and `tool` steps and nested hand-offs under it | `server/agents.ts` |
| `voice` | A test or phone call (LiveKit or Vapi): running while up, then success or error | trigger on `voice_sessions` |
| `event` | A platform or setup action | triggers on `audit` and `ai_layer_agent_events` |

The trace id of a question is the request's correlation id, which its audit entries share, so platform actions taken
in the same request join the same trace. A call's trace id is its voice session id.

Triggers mirror the existing tables, so every current write path feeds the log unchanged. The audit trigger skips
actions the log already has in more detail: `assistant.ask` and `assistant.ask_basic` (the chain run),
`ai_agent.invoke` (the agent run) and `ai_agent.create`, `ai_agent.update` and `ai_agent.voice` (the agent event).
Hand-off agent events are skipped too; the tracer writes those runs with their steps. Audit entries without a
workspace (platform-level denials) stay only in `dashboard.audit`.

## Privacy and retention

- Inputs and outputs are kept as a **200-character preview** (whitespace collapsed), never whole prompts, replies,
  attachments or tool results. Errors are short codes. Metadata is capped at 4 KB per run.
- A trace keeps at most 400 runs; more steps are counted in the root's `unloggedSteps`.
- Runs older than **90 days** are deleted by `dashboard.prune_runs()` (security definer, current workspace only),
  which the tracer calls each time it saves a trace. A workspace with no AI activity keeps old platform events until
  its next question.
- Saving a trace never fails the answer: a failed save logs `trace_save_failed` with the correlation id.

## Access

- Tenant RLS; the application may only `SELECT` and `INSERT`. The control role has no access
  (`db/tests/runs_isolation.sql`).
- **Settings → System Logs** (`web/SystemLogs.vue`, `GET /api/tenants/:id/logs?type=&status=&q=&before=`): workspace
  admins (`settings`). Top-level runs, newest first, 50 per page, with step counts and total tokens; filter by type and
  status and search names and previews.
- **An agent's Logs tab** (`web/AgentPage.vue`, the profile's `logs`): its hand-offs, setup events and calls. Admins
  see everything; other members see setup events and their own hand-offs.
- **A trace** (`GET /api/tenants/:id/logs/:trace`): workspace and AI Layer admins any trace; anyone else only a trace
  that is entirely theirs; otherwise 404.

Both views use `web/RunLog.vue`: a row per run that opens into its run tree, each step showing type, status, model,
duration, tokens and its input/output previews.

## Not yet covered

- Per-turn model calls inside voice calls (the LiveKit worker and Vapi report the call, not each turn).
- Export to LangSmith/OTLP; the columns are ready for it.
- Old hand-offs (before migration 030) were backfilled as agent runs without steps.
