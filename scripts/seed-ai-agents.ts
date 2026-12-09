// Sample assistants for the demo workspaces (docs/13-ai-layer.md), each with a nickname. Safe to run on every
// deploy (scripts/vercel-db.ts), and it never brings back an agent an admin deleted:
// - The first four (round 1) go only into a workspace that has never had an agent (no agents, no agent audit entries).
// - Later samples (round 2) go into any demo workspace once: an audit entry `ai_agent.sample:<key>` records it, so a
//   deleted sample is not added again. They use only the data tools that exist (there is no HR data tool yet).
// - The Gatekeeper sample also becomes the workspace's default inbound agent (voice_settings.inbound_agent_id), and
//   is skipped where the workspace already has a Gatekeeper, so a deploy never adds a second inbound agent.
import type pg from 'pg';

const samples = [
  { tenant: 'northstar', admin: 'ns-admin', name: 'Campaign analyst', nickname: 'Cara', tools: ['list_campaigns', 'list_leads', 'call_floor'], delegate: true,
    purpose: 'Reviews inbound and outbound campaigns: contact progress, connect rates, call results and the leads they produce.',
    instructions: 'Lead with the campaign that needs attention most and why. Compare connect rate and leads produced across campaigns. Flag any campaign that is paused, has no callable contacts left, or has a connect rate under 20%.' },
  { tenant: 'northstar', admin: 'ns-admin', name: 'QA reviewer', nickname: 'Quinn', tools: ['quality_scorecards', 'team_performance'], delegate: false, roles: ['admin', 'manager', 'quality'],
    purpose: 'Looks at quality scorecards and agent performance to find coaching opportunities and conversations waiting for review.',
    instructions: 'Group findings by agent. Name the weakest scorecard area for each agent and one concrete coaching point. Mention how many closed conversations are still waiting to be scored.' },
  { tenant: 'northstar', admin: 'ns-admin', name: 'Floor monitor', nickname: 'Max', tools: ['call_floor', 'workload_overview', 'list_conversations'], delegate: false,
    purpose: 'Watches the live call floor and the conversation queues: waiting callers, service level, abandoned calls and agent states.',
    instructions: 'Start with anything breaching target: longest wait, abandoned calls, queues under their service level. Then summarize human and AI agent states.' },
  { tenant: 'beacon', admin: 'beacon-admin', name: 'Pipeline analyst', nickname: 'Piper', tools: ['list_leads', 'list_contacts', 'list_prospect_lists'], delegate: false,
    purpose: 'Summarizes the CRM pipeline: leads by status and source, prospect lists and how many people on them are callable.',
    instructions: 'Report leads by status, then the best performing source. Keep it to five bullet points.' },
  // Round 2: agents with their own roles.
  { round: 2, key: 'hr-coordinator', tenant: 'northstar', admin: 'ns-admin', name: 'HR coordinator', nickname: 'Hana', delegate: false,
    tools: ['team_performance', 'workload_overview'], roles: ['admin', 'manager', 'hr'],
    purpose: 'Helps HR and team leads with staffing: who is carrying the workload, performance trends and coaching follow-ups.',
    instructions: 'Answer as an HR coordinator. Start with staffing risks: people overloaded or under target. Suggest one fair, concrete next step per person. Never share pay or personal details; for schedules and contracts point to the HR pages.' },
  { round: 2, key: 'operations-audit', tenant: 'northstar', admin: 'ns-admin', name: 'Operations audit', nickname: 'Oscar', delegate: true,
    tools: ['call_floor', 'workload_overview', 'list_campaigns', 'quality_scorecards', 'list_conversations'], roles: ['admin', 'manager', 'supervisor'],
    purpose: 'Audits the operation: service-level breaches, abandoned calls, stalled campaigns and conversations waiting too long or unscored.',
    instructions: 'Report findings as an audit: each finding with its evidence (the figure) and an owner to act. Order by risk. End with a one-line overall rating: on track, at risk or off track.' },
  { round: 2, key: 'lead-qualifier', tenant: 'northstar', admin: 'ns-admin', name: 'Lead qualifier', nickname: 'Leo', delegate: false,
    tools: ['list_leads', 'list_contacts', 'list_prospect_lists'], roles: ['admin', 'manager', 'supervisor', 'agent'],
    purpose: 'Sorts leads by how ready they are to buy and says who to call next and why.',
    instructions: 'Rank the top leads to call next with one reason each. Flag leads with no contact in over a week. Never invent contact details.' },
  { round: 2, key: 'customer-care-advisor', tenant: 'northstar', admin: 'ns-admin', name: 'Customer care advisor', nickname: 'Sofia', delegate: false,
    tools: ['list_conversations', 'workload_overview', 'quality_scorecards'], roles: [],
    purpose: 'Helps agents with open customer conversations: what is waiting, what is urgent and how to reply well.',
    instructions: 'Point to the oldest and most urgent open conversations first. Suggest a short, warm reply approach for each. Keep it practical for an agent mid-shift.' },
  // An outbound calling agent with its own voice profile: outbound campaigns can pick it, and an admin can link it to a
  // Vapi assistant (its Voice Adapter) so its calls run on Vapi with this prompt and the campaign's setup.
  { round: 2, key: 'outbound-caller', tenant: 'northstar', admin: 'ns-admin', name: 'Outbound caller', nickname: 'Olivia', delegate: false,
    tools: ['list_leads', 'list_campaigns'], roles: ['admin', 'manager', 'supervisor'],
    purpose: 'Places outbound campaign calls: introduces the offer, asks the qualifying questions, handles objections and books the next step.',
    instructions: 'You make outbound calls for the campaign you are given. Introduce yourself and the reason for the call in one sentence, then ask if it is a good time. Follow the campaign script in your own words, one question at a time. If they are not interested, thank them and end politely. If they ask not to be called again, confirm they will not be, and end the call. Book a concrete next step (a callback time or a meeting) before you finish.',
    voice: { direction: 'outbound', profile: { schema: 'cc.voice-agent/v1', talkProvider: 'workspace',
      identity: { name: 'Olivia', role: 'an outbound caller for Northstar Contact Solutions' }, language: 'English', tone: 'friendly',
      disclosure: 'You’re speaking with an AI assistant from Northstar. This call may be recorded.',
      inbound: { greeting: '' },
      outbound: { opening: 'Hi, this is Olivia calling from Northstar Contact Solutions. Is now a good time for a quick question?', voicemail: 'leave_message',
        voicemailMessage: 'Hi, this is Olivia from Northstar Contact Solutions. Sorry we missed you. We will try again soon, or call us back at your convenience.' },
      limits: { maxCallMinutes: 8 }, models: { stt: null, llm: null, tts: null, voice: null } } } },
  // The workspace Gatekeeper (docs/15-voice-agent.md): the default inbound agent that answers every inbound call
  // without a voice agent of its own. Same name as Assistants' one-click New Gatekeeper, with Northstar's prompt.
  { round: 2, key: 'gatekeeper', gatekeeper: true, tenant: 'northstar', admin: 'ns-admin', name: 'Inbound Agent (Gatekeeper)', nickname: 'Ava', delegate: false,
    tools: [], roles: ['admin', 'manager', 'supervisor'],
    purpose: 'Answers every inbound call first: finds out what the caller needs, then helps, routes or hands off.',
    instructions: 'You answer inbound calls for Northstar Contact Solutions. Greet the caller, then find out in one or two questions why they are calling. Answer simple questions about the call yourself. For billing, orders, technical problems or a complaint, say who will help and hand the call to a person. If the caller asks for a person at any time, hand off at once. Never ask for card numbers, passwords or one-time codes. Confirm the caller’s name and a callback number before you hand off, and keep every answer short.',
    voice: { direction: 'inbound', profile: { schema: 'cc.voice-agent/v1', talkProvider: 'workspace',
      identity: { name: 'Ava', role: 'the front desk that answers every inbound call for Northstar Contact Solutions' }, language: 'English', tone: 'friendly',
      disclosure: 'You’re speaking with an AI assistant from Northstar. This call may be recorded.',
      inbound: { greeting: 'Thank you for calling Northstar Contact Solutions. This is Ava. How can I help you today?' },
      outbound: { opening: '', voicemail: 'hang_up', voicemailMessage: '' },
      limits: { maxCallMinutes: 10 }, models: { stt: null, llm: null, tts: null, voice: null } } } },
  { round: 2, key: 'operations-audit', tenant: 'beacon', admin: 'beacon-admin', name: 'Operations audit', nickname: 'Oscar', delegate: false,
    tools: ['workload_overview', 'list_conversations'], roles: ['admin', 'manager'],
    purpose: 'Audits the queues: waiting conversations, workload and anything breaching target.',
    instructions: 'List each finding with its figure and who should act, ordered by risk.' },
];

export async function seedAiAgents(db: pg.Client | pg.PoolClient) {
  let added = 0;
  for (const sample of samples) {
    const { rows: [target] } = await db.query(`SELECT t.id AS tenant, m.user_id AS admin FROM dashboard.tenants t
      JOIN dashboard.memberships m ON m.tenant_id = t.id JOIN dashboard.users u ON u.id = m.user_id AND u.subject = $2
      WHERE t.slug = $1`, [sample.tenant, sample.admin]);
    if (!target) continue;
    const marker = 'key' in sample ? `ai_agent.sample:${sample.key}` : '';
    const { rows: [state] } = await db.query(`SELECT
        EXISTS (SELECT 1 FROM dashboard.ai_layer_agents WHERE tenant_id = $1 AND name = $2) AS present,
        EXISTS (SELECT 1 FROM dashboard.audit WHERE tenant_id = $1 AND action LIKE 'ai_agent.%') AS touched,
        EXISTS (SELECT 1 FROM dashboard.audit WHERE tenant_id = $1 AND action = $3) AS seeded,
        (SELECT count(*)::int FROM dashboard.ai_layer_agents WHERE tenant_id = $1) AS agents,
        EXISTS (SELECT 1 FROM dashboard.voice_settings WHERE tenant_id = $1 AND inbound_agent_id IS NOT NULL) AS has_gatekeeper`, [target.tenant, sample.name, marker]);
    if (state.present || ('round' in sample ? state.seeded || state.agents >= 20 : state.touched)) continue;
    // A workspace that already has a Gatekeeper keeps it; the sample is not marked, so nothing changes there.
    if ('gatekeeper' in sample && state.has_gatekeeper) continue;
    // The nickname only when still free in the workspace (an admin may have used it).
    const { rows: [{ taken }] } = await db.query('SELECT EXISTS (SELECT 1 FROM dashboard.ai_layer_agents WHERE tenant_id = $1 AND lower(nickname) = lower($2)) AS taken',
      [target.tenant, sample.nickname]);
    const voice = 'voice' in sample ? sample.voice : undefined;
    const { rows: [row] } = await db.query(`INSERT INTO dashboard.ai_layer_agents (tenant_id, name, purpose, instructions, tools, allowed_roles, can_delegate, nickname,
        voice_direction, voice_profile, voice_version, created_by, updated_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12) RETURNING id`,
      [target.tenant, sample.name, sample.purpose, sample.instructions, sample.tools, sample.roles ?? [], sample.delegate, taken ? null : sample.nickname,
        voice?.direction ?? null, voice ? JSON.stringify(voice.profile) : null, voice ? 1 : 0, target.admin]);
    // Make it the Gatekeeper, as New Gatekeeper does (server/voice.ts createGatekeeper), keeping any voice backend set.
    if ('gatekeeper' in sample) await db.query(`INSERT INTO dashboard.voice_settings (tenant_id, inbound_agent_id, updated_by) VALUES ($1, $2, $3)
      ON CONFLICT (tenant_id) DO UPDATE SET inbound_agent_id = excluded.inbound_agent_id, updated_by = excluded.updated_by, updated_at = now()
      WHERE voice_settings.inbound_agent_id IS NULL`, [target.tenant, row.id, target.admin]);
    if (marker) await db.query(`INSERT INTO dashboard.audit (actor_id, tenant_id, action, outcome, correlation_id, target_id)
      VALUES ($1, $2, $3, 'success', gen_random_uuid(), $4)`, [target.admin, target.tenant, marker, row.id]);
    added++;
  }
  return added;
}
