// Demo campaigns for the Northstar workspace, added once (docs/10-campaign-setup.md, "Demo campaigns"):
// - four outbound debt collection campaigns run for bank clients (RCBC, EastWest, Security Bank, Maya Credit), each
//   running, with its own synthetic list of accounts, an AI collections dialer and a few calls already on the line;
// - six inbound campaigns of the kinds most contact centers run (card care, lost cards, order support, travel
//   changes, mobile and broadband support, claims intake), each on its own queue, with a call history.
// The DEMO_SIMULATION call simulator (server/simulator.ts) keeps them live: it dials the outbound lists at each
// campaign's pace and routes new callers to the inbound queues. The four collections campaigns are flagged demo_loop
// (migration 039): when their list is worked, the simulator starts it over instead of completing the campaign.
//
// Synthetic data only: invented names, numbers in the fictional 555-01xx range, example.com addresses. The bank names
// are campaign labels for the demo; nothing here is a bank's real script, product terms or contact details.
//
// Runs from scripts/seed.ts on a fresh database and from scripts/vercel-db.ts on one already seeded. It adds nothing
// a second time: the audit marker below records that it ran, so renamed or archived campaigns are not re-created.
import type pg from 'pg';

const marker = 'campaign.sample:round-1';
// Flags the collections campaigns of a database seeded before demo_loop existed, and restarts any that completed.
const loopMarker = 'campaign.sample:loop-1';

type Debt = { key: string; name: string; client: string; product: string; mode: 'ai' | 'blended'; pacing: number; list: string; areas: number[] };
const collections: Debt[] = [
  { key: 'rcbc', name: 'RCBC credit card collections', client: 'RCBC', product: 'credit card', mode: 'blended', pacing: 3, list: 'RCBC cards 30–90 days past due', areas: [212, 213] },
  { key: 'eastwest', name: 'EastWest personal loan collections', client: 'EastWest', product: 'personal loan', mode: 'ai', pacing: 2, list: 'EastWest personal loans past due', areas: [312, 314] },
  { key: 'security-bank', name: 'Security Bank auto loan collections', client: 'Security Bank', product: 'auto loan', mode: 'blended', pacing: 2, list: 'Security Bank auto loans past due', areas: [415, 418] },
  { key: 'maya', name: 'Maya Credit collections', client: 'Maya', product: 'Maya Credit line', mode: 'ai', pacing: 2, list: 'Maya Credit overdue balances', areas: [617, 619] }
];

type Inbound = { name: string; queue: string; number: string; mode: 'ai' | 'human' | 'blended'; status: 'active' | 'paused' | 'draft'; staff: string[]; calls: number };
const inbound: Inbound[] = [
  { name: 'Credit card customer care', queue: 'Card services', number: '+1 (555) 010-2510', mode: 'blended', status: 'active', staff: ['maya.reyes', 'leo.tan'], calls: 34 },
  { name: 'Lost and stolen card hotline', queue: 'Fraud and lost cards', number: '+1 (555) 010-2520', mode: 'blended', status: 'active', staff: [], calls: 22 },
  { name: 'Order status and returns', queue: 'Order support', number: '+1 (555) 010-2530', mode: 'ai', status: 'active', staff: [], calls: 41 },
  { name: 'Flight changes and rebooking', queue: 'Travel desk', number: '+1 (555) 010-2540', mode: 'human', status: 'active', staff: ['leo.tan', 'ana.cruz'], calls: 18 },
  { name: 'Mobile and broadband support', queue: 'Tech support line', number: '+1 (555) 010-2550', mode: 'blended', status: 'active', staff: [], calls: 29 },
  { name: 'Insurance claims intake', queue: 'Claims intake', number: '+1 (555) 010-2560', mode: 'human', status: 'paused', staff: ['maya.reyes'], calls: 9 }
];

const firsts = ['Andrea', 'Benjie', 'Carmela', 'Danilo', 'Elaine', 'Fernando', 'Gemma', 'Hector', 'Irene', 'Jomar', 'Katrina', 'Leonardo',
  'Marites', 'Nestor', 'Odette', 'Paolo', 'Queenie', 'Ramon', 'Shiela', 'Teodoro', 'Ursula', 'Vicente', 'Wilma', 'Ysabel'];
const lasts = ['Bautista', 'Castillo', 'Dizon', 'Evangelista', 'Fernandez', 'Galang', 'Hernandez', 'Ilagan', 'Javier', 'Lacson',
  'Mendoza', 'Navarro', 'Ocampo', 'Pascual', 'Quiambao', 'Reyes', 'Salazar', 'Tolentino', 'Villanueva', 'Zamora'];
const perList = 40;

export async function seedCampaigns(db: pg.Client | pg.PoolClient) {
  const { rows: [tenant] } = await db.query("SELECT id FROM dashboard.tenants WHERE slug = 'northstar'");
  if (!tenant) return 0;
  const ns = tenant.id as string;
  const { rows: [state] } = await db.query(`SELECT
      EXISTS (SELECT 1 FROM dashboard.audit WHERE tenant_id = $1 AND action = $2) AS seeded,
      EXISTS (SELECT 1 FROM dashboard.queues WHERE tenant_id = $1) AS ready`, [ns, marker]);
  // Before the base demo exists (no queues yet) there is nothing to do; after round 1 ran, only the loop step may be left.
  if (!state.ready) return 0;
  if (state.seeded) {
    await keepCollectionsLive(db, ns);
    return 0;
  }
  const { rows: members } = await db.query(`SELECT u.subject, u.id FROM dashboard.users u
    JOIN dashboard.memberships m ON m.user_id = u.id AND m.tenant_id = $1 AND m.active`, [ns]);
  const users = Object.fromEntries(members.map((row) => [row.subject as string, row.id as string]));
  const admin = users['ns-admin'], manager = users['ns-manager'] ?? admin;
  if (!admin) return 0;

  let seed = 2026;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const masked = (area: number) => `+1 (${area}) •••-${String(Math.floor(random() * 10000)).padStart(4, '0')}`;
  const queueId = async (name: string) => {
    const { rows: [found] } = await db.query('SELECT id FROM dashboard.queues WHERE tenant_id = $1 AND name = $2 LIMIT 1', [ns, name]);
    if (found) return found.id as string;
    return (await db.query('INSERT INTO dashboard.queues (tenant_id, name) VALUES ($1, $2) RETURNING id', [ns, name])).rows[0].id as string;
  };
  const team = async (name: string, people: string[]) => {
    const { rows: [found] } = await db.query('SELECT id FROM dashboard.teams WHERE tenant_id = $1 AND name = $2 LIMIT 1', [ns, name]);
    if (found) return found.id as string;
    const { rows: [created] } = await db.query('INSERT INTO dashboard.teams (tenant_id, name) VALUES ($1, $2) RETURNING id', [ns, name]);
    const ids = people.map((user) => users[user]).filter(Boolean);
    if (ids.length) await db.query('INSERT INTO dashboard.team_members (tenant_id, team_id, user_id) SELECT $1, $2, unnest($3::uuid[])', [ns, created.id, ids]);
    return created.id as string;
  };
  const humans = ['ns-agent', 'maya.reyes', 'leo.tan', 'ana.cruz'].map((user) => users[user]).filter(Boolean);
  let added = 0;

  // The AI dialer for the collection lists (a call-floor bot, as in scripts/seed.ts).
  const { rows: [existingBot] } = await db.query("SELECT id FROM dashboard.ai_agents WHERE tenant_id = $1 AND name = 'Remy' LIMIT 1", [ns]);
  const remy = existingBot?.id as string ?? (await db.query(`INSERT INTO dashboard.ai_agents (tenant_id, name, purpose, owner_id)
    VALUES ($1, 'Remy', 'Collections reminders and payment promises', $2) RETURNING id`, [ns, admin])).rows[0].id as string;
  // Inbound AI calls are answered by the billing voice assistant from the base demo when it is there.
  const { rows: [aria] } = await db.query("SELECT id FROM dashboard.ai_agents WHERE tenant_id = $1 AND name = 'Aria' LIMIT 1", [ns]);
  const answerer = (aria?.id as string | undefined) ?? remy;
  const collectionsQueue = await queueId('Collections line');
  const collectionsTeam = await team('Collections desk', ['ns-agent', 'maya.reyes', 'leo.tan']);

  for (const [index, debt] of collections.entries()) {
    // Account holders: synthetic people in the CRM, on a prospect list of their own.
    const people: string[] = [];
    for (let i = 0; i < perList; i++) {
      const n = index * perList + i;
      const name = `${firsts[(n * 7 + index) % firsts.length]} ${lasts[(n * 3 + Math.floor(n / firsts.length)) % lasts.length]}`;
      const phone = `+1 (${debt.areas[i % 2]}) 555-01${String((n * 13) % 100).padStart(2, '0')}`;
      const email = `${name.toLowerCase().replace(' ', '.')}.${debt.key}${i}@example.com`;
      const { rows: [person] } = await db.query(`INSERT INTO dashboard.people (tenant_id, full_name, phone, email, segment, do_not_call, source, owner_id, created_at)
        VALUES ($1, $2, $3, $4, 'consumer', $5, 'import', $6, now() - make_interval(days => $7::int))
        ON CONFLICT DO NOTHING RETURNING id`,
        [ns, name, phone, email, i % 19 === 7, manager, 3 + (i % 20)]);
      // A number someone already added to the CRM by hand is skipped (phone digits are unique per workspace).
      if (person) people.push(person.id);
    }
    const { rows: [list] } = await db.query(`INSERT INTO dashboard.prospect_lists (tenant_id, name, created_by, created_at)
      VALUES ($1, $2, $3, now() - interval '2 days') RETURNING id`, [ns, debt.list, manager]);
    await db.query('INSERT INTO dashboard.prospect_list_members (tenant_id, list_id, person_id) SELECT $1, $2, unnest($3::uuid[])', [ns, list.id, people]);
    const { rows: [campaign] } = await db.query(`INSERT INTO dashboard.campaigns (tenant_id, name, direction, status, queue_id, agent_mode, ai_agent_id, pacing,
        prospect_list_id, created_by, manager_id, demo_loop, created_at)
      VALUES ($1, $2, 'outbound', 'active', $3, $4, $5, $6, $7, $8, $9, true, now() - interval '1 day') RETURNING id`,
      [ns, debt.name, collectionsQueue, debt.mode, remy, debt.pacing, list.id, admin, manager]);
    await db.query(`INSERT INTO dashboard.campaign_contacts (tenant_id, campaign_id, person_id)
      SELECT m.tenant_id, $2, m.person_id FROM dashboard.prospect_list_members m JOIN dashboard.people p ON (p.tenant_id, p.id) = (m.tenant_id, m.person_id)
      WHERE m.tenant_id = $1 AND m.list_id = $3 AND NOT p.do_not_call ORDER BY p.created_at DESC, p.id`, [ns, campaign.id, list.id]);
    if (debt.mode === 'blended') await db.query('INSERT INTO dashboard.campaign_teams (tenant_id, campaign_id, team_id) VALUES ($1, $2, $3)', [ns, campaign.id, collectionsTeam]);
    await db.query(`INSERT INTO dashboard.campaign_setups (tenant_id, campaign_id, objective, opening, script, questions, objections, closing, disclosure,
        persona_name, persona_tone, persona_language, persona_instructions, guardrails, handoff, updated_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, 'Remy', 'empathetic', 'English', $10, $11, $12, $13)`,
      [ns, campaign.id,
        `Reach ${debt.client} ${debt.product} holders with a past-due balance, confirm the amount, and agree a payment date or a hardship review.`,
        `Good day, this is Remy from Northstar, calling on behalf of ${debt.client}. May I speak with the account holder?`,
        'Confirm you are speaking with the account holder before sharing any detail. If not, leave only a callback request.\n\n'
          + 'Give the disclosure, then state the past-due amount and how many days it is overdue.\n\n'
          + 'Ask whether they can pay in full by a date they choose. If not, offer a partial payment now and a date for the rest.\n\n'
          + 'If they describe hardship (job loss, illness), offer a hardship review with a specialist instead of pressing for a date.',
        ['Can you confirm your date of birth for verification?', 'Is the past-due amount what you expected?', 'Which date can you make the payment?'],
        JSON.stringify([
          { objection: 'I already paid.', response: 'Thank them, ask for the date and channel, and say the payment will be checked before any further call.' },
          { objection: 'I cannot pay right now.', response: 'Acknowledge it, ask about a smaller amount now, or offer a hardship review.' },
          { objection: 'Stop calling me.', response: 'Confirm the request, record it, and end the call politely.' }
        ]),
        'Repeat the agreed amount and date, give the reference number, and thank them for their time.',
        `This call is from Northstar Contact Solutions on behalf of ${debt.client} about an outstanding ${debt.product} balance. It may be recorded for quality and compliance.`,
        `You are Remy, a collections specialist. Be calm, respectful and brief. Never threaten, shame or pressure. Verify identity before discussing the account.`,
        'Never discuss the account with anyone but the account holder. Never ask for full card numbers, PINs or one-time codes. No threats of legal action. Respect a request to stop calling.',
        'The caller disputes the debt, describes hardship, asks for a person, mentions a lawyer, or becomes distressed.', admin]);

    // Earlier today: part of the list already dialed, some reached, some not.
    const { rows: contacts } = await db.query(`SELECT k.id, k.person_id FROM dashboard.campaign_contacts k WHERE k.tenant_id = $1 AND k.campaign_id = $2
      ORDER BY k.id`, [ns, campaign.id]);
    for (const [i, contact] of contacts.slice(0, 8).entries()) {
      const answered = random() < 0.55;
      const started = 30 + Math.floor(random() * 300), talk = answered ? 70 + Math.floor(random() * 260) : 0;
      const human = debt.mode === 'blended' && answered && i % 2 === 0 && humans.length ? humans[i % humans.length] : null;
      const { rows: [call] } = await db.query(`INSERT INTO dashboard.calls (tenant_id, queue_id, direction, status, agent_kind, human_id, ai_agent_id, customer,
          campaign_id, person_id, created_at, answered_at, ended_at)
        VALUES ($1, $2, 'outbound', 'ended', $3, $4, $5, $6, $7, $8, now() - make_interval(mins => $9::int),
          CASE WHEN $10::boolean THEN now() - make_interval(mins => $9::int) + interval '6 seconds' END,
          now() - make_interval(mins => $9::int) + make_interval(secs => 6 + $11::int)) RETURNING id`,
        [ns, collectionsQueue, human ? 'human' : 'ai', human, human ? null : remy, masked(debt.areas[0]), campaign.id, contact.person_id, started, answered, talk]);
      await db.query(`UPDATE dashboard.campaign_contacts SET status = $3, attempts = 1, call_id = $4, updated_at = now() - make_interval(mins => $5::int)
        WHERE tenant_id = $1 AND id = $2`, [ns, contact.id, answered ? 'connected' : 'pending', call.id, started]);
    }
    // On the line now: the AI dialer is talking to the next accounts (the simulator moves these on).
    for (const [i, contact] of contacts.slice(8, 8 + Math.min(2, debt.pacing)).entries()) {
      const age = 20 + Math.floor(random() * 150);
      const { rows: [call] } = await db.query(`INSERT INTO dashboard.calls (tenant_id, queue_id, direction, status, agent_kind, ai_agent_id, customer,
          campaign_id, person_id, created_at, answered_at)
        VALUES ($1, $2, 'outbound', $3, 'ai', $4, $5, $6, $7, now() - make_interval(secs => $8::int),
          CASE WHEN $3::text = 'active' THEN now() - make_interval(secs => $8::int - 7) END) RETURNING id`,
        [ns, collectionsQueue, i === 0 ? 'active' : 'ringing', remy, masked(debt.areas[1]), campaign.id, contact.person_id, age]);
      await db.query(`UPDATE dashboard.campaign_contacts SET status = 'dialing', attempts = 1, call_id = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
        [ns, contact.id, call.id]);
    }
    added++;
  }

  const cardTeam = await team('Card care', ['maya.reyes', 'leo.tan', 'ana.cruz']);
  for (const [index, item] of inbound.entries()) {
    const queue = await queueId(item.queue);
    // A queue answers for one running inbound campaign at a time: a busy queue keeps its campaign and this one waits paused.
    const { rowCount: busy } = await db.query(`SELECT 1 FROM dashboard.campaigns WHERE tenant_id = $1 AND queue_id = $2
      AND direction = 'inbound' AND status = 'active'`, [ns, queue]);
    const status = item.status === 'active' && busy ? 'paused' : item.status;
    const { rows: [campaign] } = await db.query(`INSERT INTO dashboard.campaigns (tenant_id, name, direction, status, queue_id, agent_mode, number,
        created_by, manager_id, created_at)
      VALUES ($1, $2, 'inbound', $3, $4, $5, $6, $7, $8, now() - make_interval(days => $9::int)) RETURNING id`,
      [ns, item.name, status, queue, item.mode, item.number, admin, manager, 3 + index]);
    const staff = item.staff.map((user) => users[user]).filter(Boolean);
    if (index === 0) await db.query('INSERT INTO dashboard.campaign_teams (tenant_id, campaign_id, team_id) VALUES ($1, $2, $3)', [ns, campaign.id, cardTeam]);
    else if (staff.length) await db.query('INSERT INTO dashboard.campaign_agents (tenant_id, campaign_id, user_id) SELECT $1, $2, unnest($3::uuid[])', [ns, campaign.id, staff]);
    const pool = staff.length ? staff : humans;
    // The last ten hours of calls: most answered after a short wait, a few abandoned.
    for (let i = 0; i < item.calls; i++) {
      const started = 5 + Math.floor(random() * 595);
      const abandoned = random() < 0.07;
      const ai = !abandoned && (item.mode === 'ai' || !pool.length || (item.mode === 'blended' && random() < 0.45));
      const wait = Math.floor(random() < 0.8 ? 4 + random() * 25 : 30 + random() * 110), talk = 90 + Math.floor(random() * 480);
      await db.query(`INSERT INTO dashboard.calls (tenant_id, queue_id, direction, status, agent_kind, human_id, ai_agent_id, customer, campaign_id,
          created_at, answered_at, ended_at)
        VALUES ($1, $2, 'inbound', $3, $4, $5, $6, $7, $8, now() - make_interval(mins => $9::int),
          CASE WHEN $3::text = 'abandoned' THEN NULL ELSE now() - make_interval(mins => $9::int) + make_interval(secs => $10::int) END,
          now() - make_interval(mins => $9::int) + make_interval(secs => $10::int + $11::int))`,
        [ns, queue, abandoned ? 'abandoned' : 'ended', abandoned ? null : ai ? 'ai' : 'human',
          abandoned || ai || !pool.length ? null : pool[i % pool.length], ai ? answerer : null, masked(555), campaign.id,
          started, wait, abandoned ? 0 : talk]);
    }
    // Two running lines have a caller on now; the simulator routes more as they arrive.
    if (status === 'active' && index < 3) {
      const age = 25 + Math.floor(random() * 200);
      await db.query(`INSERT INTO dashboard.calls (tenant_id, queue_id, direction, status, agent_kind, ai_agent_id, customer, campaign_id, created_at, answered_at)
        VALUES ($1, $2, 'inbound', 'active', 'ai', $3, $4, $5, now() - make_interval(secs => $6::int), now() - make_interval(secs => $6::int - 9))`,
        [ns, queue, answerer, masked(555), campaign.id, age]);
    }
    added++;
  }

  await db.query(`INSERT INTO dashboard.audit (actor_id, tenant_id, action, outcome, correlation_id, target_id)
    VALUES ($1, $2, $3, 'success', gen_random_uuid(), NULL)`, [admin, ns, marker]);
  await keepCollectionsLive(db, ns);
  return added;
}

// Once per database (loopMarker): flags the collections campaigns found by name (a renamed or archived one is left
// alone) and restarts any the simulator already completed, with its list started over.
async function keepCollectionsLive(db: pg.Client | pg.PoolClient, ns: string) {
  const { rows: [done] } = await db.query('SELECT EXISTS (SELECT 1 FROM dashboard.audit WHERE tenant_id = $1 AND action = $2) AS done', [ns, loopMarker]);
  if (done.done) return;
  const { rows } = await db.query(`UPDATE dashboard.campaigns SET demo_loop = true, updated_at = now(),
      status = CASE WHEN status = 'completed' THEN 'active' ELSE status END
    WHERE tenant_id = $1 AND direction = 'outbound' AND archived_at IS NULL AND name = ANY($2::text[]) RETURNING id`,
    [ns, collections.map((debt) => debt.name)]);
  await db.query(`UPDATE dashboard.campaign_contacts k SET status = 'pending', attempts = 0, updated_at = now()
    WHERE k.tenant_id = $1 AND k.campaign_id = ANY($2::uuid[]) AND k.status IN ('connected', 'no_answer')
      AND NOT EXISTS (SELECT FROM dashboard.campaign_contacts o WHERE (o.tenant_id, o.campaign_id) = (k.tenant_id, k.campaign_id)
        AND o.status IN ('pending', 'dialing'))`, [ns, rows.map((row) => row.id)]);
  await db.query(`INSERT INTO dashboard.audit (actor_id, tenant_id, action, outcome, correlation_id, target_id)
    SELECT m.user_id, $1, $2, 'success', gen_random_uuid(), NULL FROM dashboard.memberships m
    JOIN dashboard.users u ON u.id = m.user_id AND u.subject = 'ns-admin' WHERE m.tenant_id = $1`, [ns, loopMarker]);
}
