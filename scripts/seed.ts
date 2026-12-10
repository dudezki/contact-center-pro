import { randomBytes } from 'node:crypto';
import { passwordHash } from '../server/auth.ts';
import pg from 'pg';
import { maskSql } from '../server/crm.ts';
import { seedDataHub } from './seed-data-hub.ts';
import { seedAiAgents } from './seed-ai-agents.ts';
import { seedFinance } from './seed-finance.ts';
import { seedHr } from './seed-hr.ts';
import { seedAttendance } from './seed-attendance.ts';
import { seedCampaigns } from './seed-campaigns.ts';
import { seedNames } from './seed-names.ts';
import { seedIcp } from './seed-icp.ts';
import { seedApprovals } from './seed-approvals.ts';
import { seedOrg } from './seed-org.ts';

const identities = ['jordan', 'atlas-agent', 'atlas-admin', 'beacon-admin', 'provisioner', 'subscription-admin', 'platform-admin', 'invitee',
  'ns-admin', 'ns-manager', 'ns-quality', 'ns-agent'];
// Synthetic floor colleagues for the call center tenant. They have no credentials and cannot sign in.
const colleagues = ['maya.reyes', 'leo.tan', 'ana.cruz'];
// Seed as the database owner. Unset, pg falls back to the PG* variables, as scripts/check-local.sh uses.
const pool = new pg.Pool({ connectionString: process.env.DATABASE_ADMIN_URL });
const db = await pool.connect();
const credentials: { user: string; password: string }[] = [];
try {
  await db.query('BEGIN');
  const users: Record<string,string> = {};
  for (const user of identities) {
    const { rows: [account] } = await db.query(`INSERT INTO dashboard.users (issuer,subject)
      VALUES ('local-synthetic',$1) ON CONFLICT (issuer,subject)
      DO UPDATE SET subject=excluded.subject RETURNING id`, [user]);
    users[user] = account.id;
    const password = randomBytes(12).toString('base64url');
    const salt = randomBytes(16).toString('hex');
    await db.query(`INSERT INTO dashboard.demo_credentials VALUES ($1,$2,$3)
      ON CONFLICT (user_id) DO UPDATE SET salt=excluded.salt,password_hash=excluded.password_hash`,
      [account.id,salt,await passwordHash(password,salt)]);
    credentials.push({ user,password });
  }
  await db.query('DELETE FROM dashboard.sessions WHERE user_id=ANY($1::uuid[])', [Object.values(users)]);
  for (const [user,role] of [['provisioner','provisioner'],['subscription-admin','subscription_admin'],['platform-admin','platform_admin']]) {
    await db.query('INSERT INTO dashboard.platform_grants VALUES ($1,$2,true) ON CONFLICT DO NOTHING', [users[user],role]);
  }
  for (const [slug,name,plan,admin,role] of [
    ['atlas','Atlas Support','starter','atlas-admin','agent'],
    ['beacon','Beacon CX','enterprise','beacon-admin','supervisor']
  ]) {
    const { rows: [tenant] } = await db.query(`
      INSERT INTO dashboard.tenants (slug,display_name,status) VALUES ($1,$2,'operational')
      ON CONFLICT (slug) DO UPDATE SET display_name=excluded.display_name RETURNING id`, [slug,name]);
    await db.query("INSERT INTO dashboard.subscriptions VALUES ($1,$2,1,'active',1) ON CONFLICT DO NOTHING", [tenant.id,plan]);
    await db.query(`INSERT INTO dashboard.memberships VALUES ($1,$2,'admin',true),($1,$3,$4,true) ON CONFLICT DO NOTHING`,
      [tenant.id,users[admin],users.jordan,role]);
    if (slug === 'atlas') await db.query("INSERT INTO dashboard.memberships VALUES ($1,$2,'agent',true) ON CONFLICT DO NOTHING", [tenant.id,users['atlas-agent']]);
    const existing = await db.query('SELECT 1 FROM dashboard.queues WHERE tenant_id=$1 LIMIT 1', [tenant.id]);
    if (!existing.rowCount) {
      for (const queue of slug === 'atlas' ? ['Account support','Order support'] : ['Priority care','Technical support']) {
        const { rows: [created] } = await db.query('INSERT INTO dashboard.queues (tenant_id,name) VALUES ($1,$2) RETURNING id', [tenant.id,queue]);
        const subjects: Record<string, string[]> = {
          'Account support': ['Update notification preferences','Reset a demo account','Review account access','Change a billing address'],
          'Order support': ['Check shipment progress','Replace a missing item','Review a return request','Confirm a delivery window'],
          'Priority care': ['Review an escalated case','Coordinate a scheduled callback','Resolve a service credit','Follow up on a renewal'],
          'Technical support': ['Troubleshoot a headset','Resolve a portal error','Check a failed sync','Restore an integration']
        };
        for (const [i,status] of ['open','open','pending','closed'].entries()) {
          await db.query(`INSERT INTO dashboard.conversations (tenant_id,queue_id,assigned_user_id,status,subject,opened_at) VALUES ($1,$2,$3,$4,$5,now()-make_interval(hours=>$6))`,
            [tenant.id,created.id,i % 2 ? (slug === 'atlas' ? users['atlas-agent'] : null) : users.jordan,status,subjects[queue][i],(i + 1) * (slug === 'atlas' ? 3 : 2)]);
        }
      }
    }
  }

  // Northstar Contact Solutions: a call center company on Enterprise version 2 with the call center modules.
  for (const user of colleagues) {
    const { rows: [account] } = await db.query(`INSERT INTO dashboard.users (issuer,subject) VALUES ('local-synthetic',$1)
      ON CONFLICT (issuer,subject) DO UPDATE SET subject=excluded.subject RETURNING id`, [user]);
    users[user] = account.id;
  }
  const { rows: [northstar] } = await db.query(`
    INSERT INTO dashboard.tenants (slug,display_name,status) VALUES ('northstar','Northstar Contact Solutions','operational')
    ON CONFLICT (slug) DO UPDATE SET display_name=excluded.display_name RETURNING id`);
  const ns = northstar.id;
  await db.query("INSERT INTO dashboard.subscriptions VALUES ($1,'enterprise',2,'active',1) ON CONFLICT DO NOTHING", [ns]);
  for (const [user,role] of [['ns-admin','admin'],['ns-manager','manager'],['ns-quality','quality'],['ns-agent','agent'],
    ['maya.reyes','agent'],['leo.tan','agent'],['ana.cruz','agent']]) {
    await db.query('INSERT INTO dashboard.memberships VALUES ($1,$2,$3,true) ON CONFLICT DO NOTHING', [ns,users[user],role]);
  }
  const seeded = await db.query('SELECT 1 FROM dashboard.queues WHERE tenant_id=$1 LIMIT 1', [ns]);
  if (!seeded.rowCount) {
    let seed = 42;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const choose = <T>(items: T[]) => items[Math.floor(random() * items.length)];
    const agents = ['ns-agent','maya.reyes','leo.tan','ana.cruz'];
    for (const [user,state] of [['ns-agent','available'],['maya.reyes','available'],['leo.tan','available'],['ana.cruz','break']]) {
      await db.query('INSERT INTO dashboard.agent_states (tenant_id,user_id,state) VALUES ($1,$2,$3)', [ns,users[user],state]);
    }
    // Reporting lines decide who may barge: ns-manager leads three agents; ana.cruz reports to ns-admin.
    for (const [user,lead] of [['ns-agent','ns-manager'],['maya.reyes','ns-manager'],['leo.tan','ns-manager'],['ana.cruz','ns-admin']]) {
      await db.query('UPDATE dashboard.memberships SET reports_to=$3 WHERE tenant_id=$1 AND user_id=$2', [ns,users[user],users[lead]]);
    }
    const bots: string[] = [];
    for (const [name,purpose,owner] of [['Aria','Billing voice assistant','ns-manager'],['Orion','Outbound payment reminders','ns-admin'],['Iris','Technical triage','ns-manager']]) {
      const { rows: [bot] } = await db.query('INSERT INTO dashboard.ai_agents (tenant_id,name,purpose,owner_id) VALUES ($1,$2,$3,$4) RETURNING id', [ns,name,purpose,users[owner]]);
      bots.push(bot.id);
    }
    const queueIds: string[] = [];
    const topics: Record<string,string[]> = {
      'Billing line': ['Dispute a late fee','Update a payment card','Explain a prorated charge','Set up autopay','Request a refund'],
      'Sales line': ['Upgrade a service plan','Quote a business line','Add a second device','Compare plan options'],
      'Tech support line': ['Restore dropped calls','Reset voicemail access','Fix a SIM activation','Troubleshoot slow data','Port a number in']
    };
    for (const queue of Object.keys(topics)) {
      const { rows: [created] } = await db.query('INSERT INTO dashboard.queues (tenant_id,name) VALUES ($1,$2) RETURNING id', [ns,queue]);
      queueIds.push(created.id);
      for (const [i,subject] of topics[queue].entries()) {
        const status = i < 3 ? 'closed' : i === 3 ? 'pending' : 'open';
        await db.query(`INSERT INTO dashboard.conversations (tenant_id,queue_id,assigned_user_id,status,subject,opened_at,channel,handle_seconds)
          VALUES ($1,$2,$3,$4,$5,now()-make_interval(mins=>$6),$7,$8) RETURNING id`,
          [ns,created.id,users[agents[(i + queueIds.length) % agents.length]],status,subject,30 + Math.floor(random() * 500),
           random() < 0.75 ? 'voice' : choose(['chat','email']),status === 'closed' ? 180 + Math.floor(random() * 420) : null]);
      }
    }
    // Score most closed conversations so Quality and Team performance have history.
    const { rows: closed } = await db.query(`SELECT id, assigned_user_id FROM dashboard.conversations
      WHERE tenant_id=$1 AND status='closed' ORDER BY opened_at`, [ns]);
    const remarks = ['Clear verification and a confident close.','Missed the recap before ending the call.',
      'Good empathy on a frustrated caller.','Quoted the policy accurately.','Hold was longer than needed.'];
    for (const conversation of closed.slice(0, -2)) {
      const score = () => 3 + Math.floor(random() * 3);
      await db.query(`INSERT INTO dashboard.evaluations (tenant_id,conversation_id,agent_id,reviewer_id,greeting,accuracy,compliance,empathy,resolution,notes,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()-make_interval(mins=>$11))`,
        [ns,conversation.id,conversation.assigned_user_id,users['ns-quality'],score(),score(),score(),score(),score(),choose(remarks),Math.floor(random() * 300)]);
    }
    // Ten hours of finished calls, then a few live ones.
    const customer = () => `+1 (555) •••-${String(Math.floor(random() * 10000)).padStart(4,'0')}`;
    for (let i = 0; i < 120; i++) {
      const started = 5 + Math.floor(random() * 595);
      const outbound = random() < 0.3;
      const abandoned = !outbound && random() < 0.06;
      const ai = !abandoned && random() < 0.4;
      const wait = outbound ? 3 : Math.floor(random() < 0.8 ? random() * 20 : 20 + random() * 120);
      const talk = 60 + Math.floor(random() * 420);
      await db.query(`INSERT INTO dashboard.calls (tenant_id,queue_id,direction,status,agent_kind,human_id,ai_agent_id,customer,created_at,answered_at,ended_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now()-make_interval(mins=>$9::int),
          CASE WHEN $4::text='abandoned' THEN NULL ELSE now()-make_interval(mins=>$9::int)+make_interval(secs=>$10::int) END,
          now()-make_interval(mins=>$9::int)+make_interval(secs=>$10::int+$11::int))`,
        [ns,choose(queueIds),outbound ? 'outbound' : 'inbound',abandoned ? 'abandoned' : 'ended',
         abandoned ? null : ai ? 'ai' : 'human',abandoned || ai ? null : users[choose(agents)],ai ? choose(bots) : null,
         customer(),started,wait,abandoned ? 0 : talk]);
    }
    const liveCalls: [string,string,string,string|null,string|null,number][] = [
      ['inbound','active','human',users['maya.reyes'],null,240],['inbound','hold','human',users['leo.tan'],null,410],
      ['inbound','active','human',users['ana.cruz'],null,180],
      ['inbound','active','ai',null,bots[0],95],['outbound','active','ai',null,bots[1],50],
      ['inbound','queued','',null,null,35],['inbound','queued','',null,null,12]
    ];
    for (const [direction,status,kind,human,bot,age] of liveCalls) {
      await db.query(`INSERT INTO dashboard.calls (tenant_id,queue_id,direction,status,agent_kind,human_id,ai_agent_id,customer,created_at,answered_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now()-make_interval(secs=>$9::int),CASE WHEN $4::text='queued' THEN NULL ELSE now()-make_interval(secs=>$9::int-8) END)`,
        [ns,choose(queueIds),direction,status,kind || null,human,bot,customer(),age]);
    }
    // CRM people: synthetic names, fictional numbers in the reserved 555-01xx range, example.com addresses.
    const firsts = ['Amara','Ben','Carla','Dev','Elena','Felix','Grace','Hiro','Ines','Jonah','Kira','Luis','Mina','Noah','Olga','Priya','Quinn','Rafael','Sana','Tomas','Uma','Victor','Wen','Yara'];
    const lasts = ['Okafor','Lindqvist','Moreau','Patel','Santos','Kim','Novak','Haddad','Larsen','Ito','Mensah','Rossi'];
    const firms: [string,string][] = [['Harbor Dental','small_business'],['Kestrel Logistics','enterprise'],['Bluefin Cafe','small_business'],['Orbit Freight','enterprise'],['Maple Fitness','small_business'],['Ridgeway Clinics','enterprise'],['','consumer'],['','consumer'],['','consumer']];
    const titles = ['Owner','Office manager','Operations lead','IT director','Procurement lead'];
    const people: { id: string; segment: string }[] = [];
    for (let i = 0; i < 48; i++) {
      const name = `${firsts[i % firsts.length]} ${lasts[(i * 5 + Math.floor(i / firsts.length) * 7) % lasts.length]}`;
      const [company, segment] = firms[i % firms.length];
      const phone = `+1 (${201 + (i % 7) * 101}) 555-01${String(i).padStart(2,'0')}`;
      const email = `${name.toLowerCase().replace(' ', '.')}@example.com`;
      const { rows: [person] } = await db.query(`INSERT INTO dashboard.people (tenant_id,full_name,phone,email,company,title,segment,do_not_call,source,owner_id,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()-make_interval(days=>$11::int)) RETURNING id`,
        [ns,name,phone,email,company || null,company ? titles[i % titles.length] : null,segment,i % 17 === 5,
         ['import','manual','referral','inbound_call'][i % 4],users[i % 3 ? 'ns-manager' : 'ns-admin'],1 + (i % 40)]);
      people.push({ id: person.id, segment });
    }
    const list = async (name: string, members: { id: string }[], by: string) => {
      const { rows: [created] } = await db.query(`INSERT INTO dashboard.prospect_lists (tenant_id,name,created_by,created_at)
        VALUES ($1,$2,$3,now()-interval '3 days') RETURNING id`, [ns,name,users[by]]);
      await db.query('INSERT INTO dashboard.prospect_list_members (tenant_id,list_id,person_id) SELECT $1,$2,unnest($3::uuid[])', [ns,created.id,members.map((m) => m.id)]);
      return created.id as string;
    };
    const businessList = await list('Business renewals Q4', people.filter((p) => p.segment !== 'consumer'), 'ns-admin');
    const consumerList = await list('Lapsed home customers', people.filter((p) => p.segment === 'consumer'), 'ns-manager');
    await list('Clinic referrals', people.filter((_, i) => i % 9 === 5 || i % 9 === 2).slice(0, 8), 'ns-manager');

    // Campaigns: an inbound hotline on the billing queue, an AI renewal drive that is dialing, and a human draft.
    const campaign = async (name: string, direction: string, status: string, queue: string, mode: string, number: string | null, bot: string | null, pacing: number | null, prospects: string | null, by: string) =>
      (await db.query(`INSERT INTO dashboard.campaigns (tenant_id,name,direction,status,queue_id,agent_mode,number,ai_agent_id,pacing,prospect_list_id,created_by,manager_id,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,now()-interval '2 days') RETURNING id`, [ns,name,direction,status,queue,mode,number,bot,pacing,prospects,users[by]])).rows[0].id as string;
    const hotline = await campaign('Billing hotline','inbound','active',queueIds[0],'blended','+1 (555) 010-2400',null,null,null,'ns-manager');
    await campaign('After-hours tech line','inbound','paused',queueIds[2],'ai','+1 (555) 010-2477',null,null,null,'ns-manager');
    const renewals = await campaign('Plan renewal reminders','outbound','active',queueIds[1],'ai',null,bots[1],4,businessList,'ns-admin');
    const winback = await campaign('Win-back follow-ups','outbound','draft',queueIds[1],'human',null,null,2,consumerList,'ns-manager');
    for (const [id,prospects] of [[renewals,businessList],[winback,consumerList]]) {
      await db.query(`INSERT INTO dashboard.campaign_contacts (tenant_id,campaign_id,person_id)
        SELECT m.tenant_id,$2,m.person_id FROM dashboard.prospect_list_members m JOIN dashboard.people p ON (p.tenant_id,p.id)=(m.tenant_id,m.person_id)
        WHERE m.tenant_id=$1 AND m.list_id=$3 AND NOT p.do_not_call ORDER BY p.created_at`, [ns,id,prospects]);
    }
    await db.query(`UPDATE dashboard.calls SET campaign_id=$2 WHERE tenant_id=$1 AND queue_id=$3 AND direction='inbound'`, [ns,hotline,queueIds[0]]);
    // Staffing: two teams, a team on each running campaign, and named agents on the draft.
    const team = async (name: string, members: string[]) => {
      const { rows: [created] } = await db.query('INSERT INTO dashboard.teams (tenant_id,name) VALUES ($1,$2) RETURNING id', [ns,name]);
      await db.query('INSERT INTO dashboard.team_members (tenant_id,team_id,user_id) SELECT $1,$2,unnest($3::uuid[])', [ns,created.id,members.map((user) => users[user])]);
      return created.id as string;
    };
    const renewalsTeam = await team('Renewals squad', ['ns-agent','maya.reyes']);
    const billingTeam = await team('Billing desk', ['leo.tan','ana.cruz']);
    await db.query('INSERT INTO dashboard.campaign_teams (tenant_id,campaign_id,team_id) VALUES ($1,$2,$3),($1,$4,$5)', [ns,hotline,billingTeam,renewals,renewalsTeam]);
    await db.query('INSERT INTO dashboard.campaign_agents (tenant_id,campaign_id,user_id) VALUES ($1,$2,$3),($1,$2,$4)', [ns,winback,users['ns-agent'],users['maya.reyes']]);
    // Setup: the renewal drive has a full script, AI persona and ICP; the hotline has a script for its agents.
    await db.query(`INSERT INTO dashboard.campaign_setups (tenant_id,campaign_id,objective,opening,script,questions,objections,closing,disclosure,
        persona_name,persona_tone,persona_language,persona_instructions,guardrails,handoff,industries,company_sizes,regions,job_titles,
        pain_points,value_proposition,disqualifiers,updated_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,'consultative','English',$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
      [ns,renewals,'Renew business plans due in the next 60 days and book a review call for accounts with open issues.',
        'Hi, this is Ava calling from Northstar about your support plan. Do you have two minutes?',
        'Confirm you are speaking with the account owner, or ask who handles renewals.\n\nExplain that the plan renews soon and ask how support has been this year.\n\nIf they are happy, confirm the renewal and the billing contact. If not, offer a review call with their account manager.\n\nSummarize the next step and thank them.',
        ['Are you the person who handles your support plan?','How many people on your team contact support each month?','Is anything about the current plan not working for you?'],
        JSON.stringify([{ objection: 'We are thinking of switching providers.', response: 'Ask what prompted it, then offer a review call before the plan lapses so nothing is lost.' },
          { objection: 'Send me an email instead.', response: 'Agree, confirm the address, and ask for a good time to follow up by phone.' }]),
        'Book the review call in the account manager calendar, or confirm the renewal and the billing email.',
        'This call may be recorded for quality and training.',
        'Ava',
        'You are Ava, a renewals specialist at Northstar. Be brief and respectful of the caller time. Know the plan tiers and renewal dates on the account. Keep to the script steps in order.',
        'Never quote discounts that are not in the script. Never ask for card numbers or passwords. Do not argue with a caller who declines.',
        'The caller asks for a person, wants to cancel, mentions a complaint or legal matter, or sounds upset.',
        ['Healthcare','Professional services','Retail'],['11-50','51-200','201-1000'],['North America'],['Operations manager','Office manager','IT lead'],
        'Missed renewals that interrupt support, unclear plan usage, slow answers during busy periods.',
        'Keep priority support without a gap, with a usage review to right-size the plan.',
        'Accounts already in a cancellation request; fewer than 5 seats.',users['ns-admin']]);
    await db.query(`INSERT INTO dashboard.campaign_setups (tenant_id,campaign_id,objective,opening,script,questions,closing,disclosure,updated_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [ns,hotline,'Resolve billing questions on the first call.','Thanks for calling Northstar billing, this is {agent}. Can I have the account email?',
        'Verify the account with the email and the last four digits of the invoice number.\n\nListen to the question in full before answering.\n\nFor refunds over $200, open a ticket for the billing lead.',
        ['What invoice or charge is this about?','Has anything changed on the account recently?'],
        'Confirm the fix, give the ticket number if one was opened, and ask if anything else is needed.',
        'This call may be recorded for quality and training.',users['ns-manager']]);
    // The renewal drive has already dialed part of its list: link its calls to the first contacts.
    const { rows: renewalCalls } = await db.query(`SELECT id, status, answered_at IS NOT NULL AS answered FROM dashboard.calls
      WHERE tenant_id=$1 AND direction='outbound' AND ai_agent_id=$2 ORDER BY created_at`, [ns,bots[1]]);
    const { rows: renewalContacts } = await db.query(`SELECT k.id, k.person_id, ${maskSql('p.phone')} AS phone FROM dashboard.campaign_contacts k
      JOIN dashboard.people p ON (p.tenant_id,p.id)=(k.tenant_id,k.person_id) WHERE k.tenant_id=$1 AND k.campaign_id=$2 ORDER BY k.id`, [ns,renewals]);
    for (const [index,call] of renewalCalls.slice(0, renewalContacts.length - 6).entries()) {
      const contact = renewalContacts[index];
      const live = call.status === 'active' || call.status === 'ringing';
      const missed = !live && index % 5 === 4;
      await db.query(`UPDATE dashboard.calls SET campaign_id=$3, customer=$4, person_id=$6,
          answered_at=CASE WHEN $5 THEN NULL ELSE answered_at END WHERE tenant_id=$1 AND id=$2`, [ns,call.id,renewals,contact.phone,missed,contact.person_id]);
      await db.query(`UPDATE dashboard.campaign_contacts SET status=$3, attempts=$4, call_id=$5 WHERE tenant_id=$1 AND id=$2`,
        [ns,contact.id,live ? 'dialing' : missed ? 'no_answer' : 'connected',missed ? 2 : 1,call.id]);
      if (!live && !missed) {
        await db.query(`INSERT INTO dashboard.leads (tenant_id,person_id,status,source,campaign_id,owner_id,created_at,updated_at)
          VALUES ($1,$2,$3,'outbound_campaign',$4,$5,now()-interval '1 day',now()-make_interval(mins=>$6::int))`,
          [ns,contact.person_id,['contacted','qualified','converted','contacted','lost','qualified'][index % 6],renewals,index % 2 ? users['ns-manager'] : null,index * 17]);
      }
    }
    // Leads from prospecting and manual entry.
    for (const [index,person] of people.filter((p) => p.segment === 'consumer').slice(0, 5).entries()) {
      await db.query(`INSERT INTO dashboard.leads (tenant_id,person_id,status,source,owner_id,created_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,now()-make_interval(hours=>$6::int),now()-make_interval(hours=>$6::int))`,
        [ns,person.id,index < 3 ? 'new' : 'qualified',index === 4 ? 'manual' : 'prospecting',users['ns-manager'],2 + index * 5]);
    }
    // The stages those leads reached (MQL, SQL, Won), credited as migration 035 does for existing data.
    await db.query(`SELECT dashboard.record_lead_stages(tenant_id, id, status, NULL, updated_at) FROM dashboard.leads
      WHERE tenant_id = $1 AND status IN ('mql', 'qualified', 'converted')`, [ns]);
    // Contact activity: some conversations and inbound calls were with known contacts, and managers left notes.
    const { rows: known } = await db.query(`SELECT id, ${maskSql('phone')} AS phone FROM dashboard.people
      WHERE tenant_id=$1 ORDER BY full_name LIMIT 16`, [ns]);
    const { rows: talks } = await db.query(`SELECT id FROM dashboard.conversations WHERE tenant_id=$1 ORDER BY opened_at DESC`, [ns]);
    for (const [index,talk] of talks.entries()) {
      await db.query('UPDATE dashboard.conversations SET person_id=$3 WHERE tenant_id=$1 AND id=$2', [ns,talk.id,known[(index * 3) % known.length].id]);
    }
    const { rows: inbound } = await db.query(`SELECT id FROM dashboard.calls WHERE tenant_id=$1 AND direction='inbound'
      AND status='ended' AND person_id IS NULL ORDER BY created_at DESC LIMIT 32`, [ns]);
    for (const [index,call] of inbound.entries()) {
      const person = known[index % known.length];
      await db.query('UPDATE dashboard.calls SET person_id=$3, customer=$4 WHERE tenant_id=$1 AND id=$2', [ns,call.id,person.id,person.phone]);
    }
    const remarks2 = ['Prefers a call after 2 PM. Asked us not to email invoices.','Interested in the business plan once their contract ends in March.',
      'Disputed last month\'s late fee; refund approved, follow up to confirm it posted.','Wants a quote for three more lines. Decision maker is the owner.',
      'Moved offices; confirm the new billing address on the next call.'];
    for (const [index,person] of known.slice(0, 10).entries()) {
      for (let n = 0; n <= index % 2; n++) {
        await db.query(`INSERT INTO dashboard.contact_notes (tenant_id,person_id,author_id,body,created_at)
          VALUES ($1,$2,$3,$4,now()-make_interval(hours=>$5::int))`,
          [ns,person.id,users[(index + n) % 2 ? 'ns-admin' : 'ns-manager'],remarks2[(index + n * 2) % remarks2.length],3 + index * 7 + n * 30]);
      }
    }
  }
  await seedDataHub(db);
  await seedAiAgents(db);
  credentials.push(...await seedFinance(db));
  credentials.push(...(await seedHr(db)).credentials);
  await seedAttendance(db);
  await seedCampaigns(db);
  await seedNames(db);
  // The demo contacts' company names become companies, linked as each contact's primary one (migration 043).
  await db.query('SELECT dashboard.companies_from_contacts()');
  await seedIcp(db);
  await seedApprovals(db);
  await seedOrg(db);
  await db.query('SELECT dashboard.link_call_samples()');
  await db.query('COMMIT');
  console.log(JSON.stringify(credentials, null, 2));
} catch (error) {
  await db.query('ROLLBACK');
  throw error;
} finally {
  db.release();
  await pool.end();
}
