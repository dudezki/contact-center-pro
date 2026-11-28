import { randomBytes } from 'node:crypto';
import { passwordHash } from '../server/auth.ts';
import { pool } from '../server/db.ts';

const identities = ['jordan', 'atlas-agent', 'atlas-admin', 'beacon-admin', 'provisioner', 'subscription-admin', 'platform-admin', 'invitee',
  'ns-admin', 'ns-manager', 'ns-quality', 'ns-agent'];
// Synthetic floor colleagues for the call center tenant. They have no credentials and cannot sign in.
const colleagues = ['maya.reyes', 'leo.tan', 'ana.cruz'];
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
    // Campaigns: an inbound hotline on the billing queue, an AI renewal drive that is dialing, and a human draft.
    const campaign = async (name: string, direction: string, status: string, queue: string, mode: string, number: string | null, bot: string | null, pacing: number | null, by: string) =>
      (await db.query(`INSERT INTO dashboard.campaigns (tenant_id,name,direction,status,queue_id,agent_mode,number,ai_agent_id,pacing,created_by,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()-interval '2 days') RETURNING id`, [ns,name,direction,status,queue,mode,number,bot,pacing,users[by]])).rows[0].id as string;
    const hotline = await campaign('Billing hotline','inbound','active',queueIds[0],'blended','+1 (555) 010-2400',null,null,'ns-manager');
    await campaign('After-hours tech line','inbound','paused',queueIds[2],'ai','+1 (555) 010-2477',null,null,'ns-manager');
    const renewals = await campaign('Plan renewal reminders','outbound','active',queueIds[1],'ai',null,bots[1],4,'ns-admin');
    const winback = await campaign('Win-back follow-ups','outbound','draft',queueIds[1],'human',null,null,2,'ns-manager');
    await db.query(`UPDATE dashboard.calls SET campaign_id=$2 WHERE tenant_id=$1 AND queue_id=$3 AND direction='inbound'`, [ns,hotline,queueIds[0]]);
    await db.query(`UPDATE dashboard.calls SET campaign_id=$2 WHERE tenant_id=$1 AND direction='outbound' AND ai_agent_id=$3`, [ns,renewals,bots[1]]);
    const { rows: renewalCalls } = await db.query(`SELECT id, customer, status, answered_at IS NOT NULL AS answered FROM dashboard.calls
      WHERE tenant_id=$1 AND campaign_id=$2`, [ns,renewals]);
    for (const call of renewalCalls) {
      await db.query(`INSERT INTO dashboard.campaign_contacts (tenant_id,campaign_id,phone,status,attempts,call_id) VALUES ($1,$2,$3,$4,1,$5)`,
        [ns,renewals,call.customer,call.status === 'active' || call.status === 'ringing' ? 'dialing' : call.answered ? 'connected' : 'no_answer',call.id]);
    }
    for (let i = 0; i < 5; i++) {
      await db.query(`INSERT INTO dashboard.campaign_contacts (tenant_id,campaign_id,phone,status,attempts) VALUES ($1,$2,$3,'no_answer',2)`,
        [ns,renewals,`•••-•••-${String(Math.floor(random() * 10000)).padStart(4,'0')}`]);
    }
    for (const [id,count] of [[renewals,24],[winback,18]] as const) {
      for (let i = 0; i < count; i++) {
        await db.query('INSERT INTO dashboard.campaign_contacts (tenant_id,campaign_id,phone) VALUES ($1,$2,$3)', [ns,id,`•••-•••-${String(Math.floor(random() * 10000)).padStart(4,'0')}`]);
      }
    }
  }
  await db.query('COMMIT');
  console.log(JSON.stringify(credentials, null, 2));
} catch (error) {
  await db.query('ROLLBACK');
  throw error;
} finally {
  db.release();
  await pool.end();
}
