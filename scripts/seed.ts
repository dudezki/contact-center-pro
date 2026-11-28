import { randomBytes } from 'node:crypto';
import { passwordHash } from '../server/auth.ts';
import { pool } from '../server/db.ts';

const identities = ['jordan', 'atlas-agent', 'atlas-admin', 'beacon-admin', 'provisioner', 'subscription-admin', 'platform-admin', 'invitee'];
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
  await db.query('COMMIT');
  console.log(JSON.stringify(credentials, null, 2));
} catch (error) {
  await db.query('ROLLBACK');
  throw error;
} finally {
  db.release();
  await pool.end();
}
