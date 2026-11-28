import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseContacts } from '../server/campaigns.ts';

const origin = process.env.CHECK_URL ?? 'http://127.0.0.1:4173';
if (!process.env.TEST_CREDENTIALS) throw new Error('Use scripts/check-local.sh to create disposable demo credentials');
const credentials = JSON.parse(await readFile(process.env.TEST_CREDENTIALS, 'utf8')) as { user: string; password: string }[];

async function call(path: string, cookie = '', method = 'GET', body = {}, csrf = true) {
  const res = await fetch(origin + '/api' + path, {
    method,
    headers: { cookie, ...(method === 'GET' ? {} : {
      'content-type': 'application/json', origin, ...(csrf ? {'x-dashboard-action': '1'} : {})
    }) },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body) })
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
}

async function signIn(user: string) {
  const account = credentials.find((item) => item.user === user);
  assert.ok(account);
  const result = await call('/sign-in', '', 'POST', account);
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.match(result.cookie, /^cc_session=/);
  return result.cookie;
}

test('workspace permissions, isolation, provisioning, and export revocation', async () => {
  assert.equal((await call('/me')).status, 401);
  const jordan = await signIn('jordan');
  const atlasOnly = await signIn('atlas-agent');
  const atlasAdmin = await signIn('atlas-admin');
  const provisioner = await signIn('provisioner');
  const subscriber = await signIn('subscription-admin');
  const platformAdmin = await signIn('platform-admin');
  const invitee = await signIn('invitee');
  const memberships = await call('/me/tenants', jordan);
  assert.equal(memberships.status, 200, JSON.stringify(memberships.data));
  const [atlas, beacon] = memberships.data;
  assert.deepEqual([atlas.displayName, beacon.displayName], ['Atlas Support','Beacon CX']);
  const A = '/tenants/' + atlas.id;
  const B = '/tenants/' + beacon.id;
  assert.equal((await call(A + '/context', jordan)).data.role, 'agent');
  assert.equal((await call(B + '/context', jordan)).data.role, 'supervisor');
  assert.deepEqual((await call(A + '/context', jordan)).data.modules, ['overview','conversations']);
  assert.deepEqual((await call(B + '/context', jordan)).data.modules, ['overview','conversations','analytics','exports']);
  for (const cookie of [atlasOnly, provisioner, platformAdmin, subscriber]) {
    assert.equal((await call(B + '/overview', cookie)).status, 404);
  }
  assert.equal((await call(A + '/analytics', jordan)).status, 403);
  assert.equal((await call('/platform/grants', platformAdmin)).status, 200);
  assert.equal((await call('/platform/grants', provisioner)).status, 403);
  const mine = await call(A + '/conversations', jordan);
  const theirs = await call(A + '/conversations', atlasOnly);
  assert.equal(mine.data.length, 4);
  assert.equal(theirs.data.length, 4);
  assert.equal((await call(A + '/conversations/' + theirs.data[0].id, jordan)).status, 404);
  assert.equal((await call(A + '/conversations/' + theirs.data[0].id, jordan,'PATCH',{ status: 'closed' })).status, 404);
  assert.equal((await call(A + '/conversations/' + mine.data[0].id, jordan,'PATCH',{ status: 'closed' },false)).status, 403);
  assert.equal((await call(A + '/conversations/' + mine.data[0].id, jordan,'PATCH',{ status: 'closed' })).data.status, 'closed');

  const admin = (await call('/me',atlasAdmin)).data;
  assert.equal((await call(A + '/conversations/' + mine.data[0].id,jordan,'PATCH',{ assignedUserId: admin.id })).status,403);
  const foreignMember = (await call('/me',await signIn('beacon-admin'))).data.id;
  assert.equal((await call(A + '/conversations/' + mine.data[0].id,atlasAdmin,'PATCH',{ assignedUserId: foreignMember })).status,404);
  assert.equal((await call(A + '/conversations/' + mine.data[0].id,atlasAdmin,'PATCH',{ assignedUserId: admin.id })).data.assignedUserId,admin.id);
  assert.equal((await call(A + '/conversations/' + mine.data[0].id,jordan)).status,404);
  assert.equal((await call(A + '/members/' + admin.id, atlasAdmin,'PATCH',{ role: 'viewer',active: true })).status, 409);
  const jordanId = (await call('/me',jordan)).data.id;
  assert.equal((await call(A + '/members/' + jordanId, atlasAdmin,'PATCH',{ role: 'agent',active: false })).status, 200);
  assert.equal((await call(A + '/overview',jordan)).status, 404);
  assert.equal((await call(B + '/overview',jordan)).status, 200);
  assert.equal((await call(A + '/invitations',atlasAdmin,'POST',{ invitee:'jordan',role:'agent' })).status, 200);

  const request = { name: 'Cedar Desk', slug: 'cedar-desk', requestKey: randomUUID() };
  const [first, retry] = await Promise.all([
    call('/platform/tenants', provisioner,'POST',request), call('/platform/tenants', provisioner,'POST',request)
  ]);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.deepEqual(first.data, retry.data);
  const id = first.data.id;
  const P = '/platform/tenants/' + id;
  assert.equal((await call('/platform/tenants',provisioner,'POST',{ ...request, name: 'Other' })).status, 409);
  assert.equal((await call(P + '/bootstrap-invitations',provisioner,'POST',{ invitee:'provisioner' })).status, 400);
  const canceled = await call(P + '/bootstrap-invitations',provisioner,'POST',{ invitee:'invitee' });
  assert.equal(canceled.status, 200);
  assert.equal((await call(P + '/bootstrap-invitations/' + canceled.data.id,provisioner,'DELETE')).status, 200);
  assert.equal((await call('/invitations/accept',invitee,'POST',{ token: canceled.data.token })).status, 404);
  const invitation = await call(P + '/bootstrap-invitations',provisioner,'POST',{ invitee:'invitee' });
  assert.equal(invitation.status, 200);
  assert.equal((await call('/invitations/accept',jordan,'POST',{ token: invitation.data.token })).status, 404);
  assert.equal((await call('/invitations/accept',invitee,'POST',{ token: invitation.data.token })).status, 200);
  assert.equal((await call('/invitations/accept',invitee,'POST',{ token: invitation.data.token })).status, 404);
  assert.equal((await call('/tenants/' + id + '/overview',invitee)).status, 403);
  assert.equal((await call(P + '/subscription',subscriber,'PUT',{ plan:'starter',status:'active',revision:0 })).status, 200);
  assert.equal((await call('/tenants/' + id + '/overview',invitee)).status, 200);
  assert.equal((await call('/tenants/' + id + '/overview',provisioner)).status, 404);
  assert.equal((await call(P + '/subscription',subscriber,'PUT',{ plan:'starter',status:'suspended',revision:0 })).status, 409);
  const T = '/tenants/' + id;
  for (const [user,cookie] of [['atlas-agent',atlasOnly],['atlas-admin',atlasAdmin],['provisioner',provisioner]]) {
    const offered = await call(T + '/invitations',invitee,'POST',{ invitee:user,role:'agent' });
    assert.equal(offered.status,200);
    assert.equal((await call('/invitations/accept',cookie,'POST',{ token:offered.data.token })).status,200);
  }
  const contenders = await Promise.all([['jordan',jordan],['platform-admin',platformAdmin]].map(async ([user,cookie]) => {
    const offered = await call(T + '/invitations',invitee,'POST',{ invitee:user,role:'viewer' });
    assert.equal(offered.status,200);
    return call('/invitations/accept',cookie,'POST',{ token:offered.data.token });
  }));
  assert.deepEqual(contenders.map((result) => result.status).sort(),[200,409]);
  assert.equal(contenders.find((result) => result.status === 409)?.data.code,'seat_limit');
  assert.equal((await call(T + '/members',invitee)).data.length,5);

  const key = randomUUID();
  const queued = await call(B + '/exports',jordan,'POST',{ requestKey:key });
  assert.equal(queued.status, 200, JSON.stringify(queued.data));
  assert.equal((await call(B + '/exports',jordan,'POST',{ requestKey:key })).data.id, queued.data.id);
  const artifact = B + '/exports/' + queued.data.id + '/download';
  let ready;
  for (let i = 0; i < 25; i++) {
    ready = await call(artifact,jordan);
    if (ready.status === 200) break;
    await new Promise((resolve) => setTimeout(resolve,100));
  }
  assert.equal(ready?.status, 200, JSON.stringify(ready?.data));
  assert.match(ready?.data, /^status,count\n/);
  assert.equal((await call(A + '/exports/' + queued.data.id + '/download',atlasOnly)).status, 403);
  const waiting = await call(B + '/exports',jordan,'POST',{ requestKey:randomUUID() });
  assert.equal(waiting.status, 200);
  const beaconSubscription = '/platform/tenants/' + beacon.id + '/subscription';
  assert.equal((await call(beaconSubscription,subscriber,'PUT',{ plan:'starter',status:'active',revision:1 })).status, 200);
  assert.equal((await call(artifact,jordan)).status, 403);
  assert.equal((await call(beaconSubscription,subscriber,'PUT',{ plan:'enterprise',status:'active',revision:2 })).status, 200);
  assert.equal((await call(artifact,jordan)).status, 404);
  assert.equal((await call(B + '/exports',jordan)).data.find((job: { id:string }) => job.id === waiting.data.id).status,'canceled');
  assert.equal((await call('/sign-out',jordan,'POST')).status, 200);
  assert.equal((await call('/me',jordan)).status, 401);
});

test('call center modules, roles and isolation', async () => {
  const manager = await signIn('ns-manager');
  const quality = await signIn('ns-quality');
  const agent = await signIn('ns-agent');
  const admin = await signIn('ns-admin');
  const jordan = await signIn('jordan');
  const atlasOnly = await signIn('atlas-agent');
  const [northstar] = (await call('/me/tenants', manager)).data;
  assert.equal(northstar.displayName, 'Northstar Contact Solutions');
  const N = '/tenants/' + northstar.id;
  const beacon = (await call('/me/tenants', jordan)).data.find((item: { displayName: string }) => item.displayName === 'Beacon CX');
  const B = '/tenants/' + beacon.id;

  assert.deepEqual((await call(N + '/context', manager)).data.modules,
    ['overview','conversations','analytics','exports','calls','campaigns','quality','performance']);
  assert.deepEqual((await call(N + '/context', quality)).data.modules, ['overview','conversations','calls','quality']);
  assert.deepEqual((await call(N + '/context', agent)).data.modules, ['overview','conversations','calls','quality']);
  // Plans without the call center modules deny them even to a role that holds the permission.
  const atlas = (await call('/me/tenants', atlasOnly)).data.find((item: { displayName: string }) => item.displayName === 'Atlas Support');
  assert.ok(!(await call('/tenants/' + atlas.id + '/context', atlasOnly)).data.planModules.includes('calls'));
  assert.equal((await call('/tenants/' + atlas.id + '/calls', atlasOnly)).status, 403);
  for (const [path, cookie] of [[N + '/calls', atlasOnly], [N + '/quality', jordan], [N + '/performance', jordan]] as const) {
    assert.equal((await call(path, cookie)).status, 404);
  }

  const floor = (await call(N + '/calls', manager)).data;
  assert.equal(floor.me, null);
  assert.ok(floor.agents.some((item: { kind: string }) => item.kind === 'ai'));
  assert.ok(floor.agents.some((item: { name: string }) => item.name === 'ns-agent'));
  assert.ok(floor.calls.length > 0 && floor.queues.length === 3);
  // Barge follows the reporting line: a manager joins their own reports' calls and the AI agents they own.
  type LiveCall = { id: string; agent: string; status: string; canBarge: boolean; barging: boolean; bargedBy: string | null };
  const live = (name: string) => floor.calls.find((item: LiveCall) => item.agent === name) as LiveCall;
  for (const name of ['maya.reyes', 'Aria']) assert.equal(live(name).canBarge, true, name);
  for (const name of ['ana.cruz', 'Orion']) assert.equal(live(name).canBarge, false, name);
  assert.equal((await call(N + '/calls/' + live('ana.cruz').id + '/barge', manager, 'POST')).status, 403);
  assert.equal((await call(N + '/calls/' + live('Orion').id + '/barge', manager, 'POST')).status, 403);
  assert.equal((await call(N + '/calls/' + live('maya.reyes').id + '/barge', quality, 'POST')).status, 403);
  assert.equal((await call(N + '/calls/' + live('maya.reyes').id + '/barge', agent, 'POST')).status, 403);
  assert.equal((await call(N + '/calls/' + live('Aria').id + '/barge', manager, 'DELETE')).status, 409);
  assert.equal((await call(N + '/calls/' + live('Aria').id + '/barge', manager, 'POST')).status, 200);
  assert.equal((await call(N + '/calls/' + live('Aria').id + '/barge', manager, 'POST')).status, 200, 'joining twice is idempotent');
  const joined = ((await call(N + '/calls', manager)).data.calls as LiveCall[]).find((item) => item.id === live('Aria').id)!;
  assert.equal(joined.barging, true);
  assert.equal(joined.bargedBy, 'ns-manager');
  assert.equal((await call(N + '/calls/' + live('Aria').id + '/barge', manager, 'DELETE')).status, 200);
  assert.equal((await call(N + '/calls/' + live('Orion').id + '/barge', admin, 'POST')).status, 200);
  // Another tenant's call id never resolves, whatever the caller's role there.
  assert.ok([403, 404].includes((await call(B + '/calls/' + live('Aria').id + '/barge', jordan, 'POST')).status));
  assert.equal((await call(N + '/calls/' + live('Aria').id + '/barge', jordan, 'POST')).status, 404);
  // Campaigns: managers create and run them, supervisors read them, agents and quality analysts have no access.
  assert.equal((await call(N + '/campaigns', quality)).status, 403);
  assert.equal((await call(N + '/campaigns', agent)).status, 403);
  assert.ok(!(await call(N + '/context', agent)).data.modules.includes('campaigns'));
  const plan = (await call(N + '/campaigns', manager)).data;
  assert.equal(plan.canManage, true);
  assert.ok(plan.campaigns.some((item: { direction: string; status: string }) => item.direction === 'inbound' && item.status === 'active'));
  const renewal = plan.campaigns.find((item: { name: string }) => item.name === 'Plan renewal reminders');
  assert.equal(renewal.agentMode, 'ai');
  assert.ok(renewal.contacts > renewal.pending && renewal.live >= 1);
  const tech = plan.queues.find((queue: { name: string }) => queue.name === 'Tech support line').id;
  const billing = plan.queues.find((queue: { name: string }) => queue.name === 'Billing line').id;
  const bot = plan.aiAgents[0].id;
  const outbound = { name: 'Survey', direction: 'outbound', queueId: tech, agentMode: 'blended', aiAgentId: bot, pacing: 2,
    contacts: '+1 555 010 3311\n(555) 010-3312\n+1 555 010 3311' };
  for (const bad of [{ ...outbound, name: ' ' }, { ...outbound, pacing: 40 }, { ...outbound, contacts: '12ab' }, { ...outbound, aiAgentId: undefined },
    { ...outbound, direction: 'sideways' }, { name: 'Line', direction: 'inbound', queueId: tech, agentMode: 'ai', number: 'call us' }]) {
    assert.equal((await call(N + '/campaigns', manager, 'POST', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call(N + '/campaigns', quality, 'POST', outbound)).status, 403);
  const created = (await call(N + '/campaigns', manager, 'POST', outbound)).data;
  assert.equal(created.contacts, 2, 'duplicate numbers are dropped');
  const saved = (await call(N + '/campaigns', manager)).data.campaigns.find((item: { id: string }) => item.id === created.id);
  assert.equal(saved.status, 'draft');
  assert.equal((await call(N + '/campaigns/' + created.id, manager, 'PATCH', { status: 'paused' })).status, 409);
  assert.equal((await call(N + '/campaigns/' + created.id, manager, 'PATCH', { status: 'active' })).data.status, 'active');
  assert.equal((await call(N + '/campaigns/' + created.id, manager, 'PATCH', { status: 'completed' })).data.status, 'completed');
  assert.equal((await call(N + '/campaigns/' + created.id, manager, 'PATCH', { status: 'active' })).status, 409);
  const empty = (await call(N + '/campaigns', manager, 'POST', { ...outbound, agentMode: 'human', contacts: '' })).data;
  assert.equal((await call(N + '/campaigns/' + empty.id, manager, 'PATCH', { status: 'active' })).status, 409, 'no contacts to dial');
  // One live inbound campaign per queue.
  const line = (await call(N + '/campaigns', manager, 'POST', { name: 'Second billing line', direction: 'inbound', queueId: billing, agentMode: 'human', number: '+1 (555) 010-2401' })).data;
  assert.equal((await call(N + '/campaigns/' + line.id, manager, 'PATCH', { status: 'active' })).status, 409);
  assert.equal((await call(N + '/campaigns/' + line.id, admin, 'PATCH', { status: 'completed' })).status, 200);
  // Stored numbers keep only their last four digits, and other tenants cannot see or change campaigns.
  assert.deepEqual(parseContacts('+1 555 010 3311\n555-010-9900'), ['+1 •••-•••-3311', '•••-•••-9900']);
  assert.ok([403, 404].includes((await call(B + '/campaigns/' + created.id, jordan, 'PATCH', { status: 'paused' })).status));
  assert.equal((await call(N + '/campaigns', jordan)).status, 404);
  const own = (await call(N + '/calls', agent)).data;
  assert.equal(own.me.state, 'available');
  assert.ok(own.calls.every((item: { agent: string }) => item.agent === 'ns-agent'));
  assert.equal((await call(N + '/calls/state', agent, 'PUT', { state: 'break' })).data.state, 'break');
  assert.equal((await call(N + '/calls/state', agent, 'PUT', { state: 'on_call' })).status, 400);
  assert.equal((await call(N + '/calls/state', manager, 'PUT', { state: 'available' })).status, 403);

  assert.equal((await call(N + '/performance', quality)).status, 403);
  assert.equal((await call(N + '/performance', agent)).status, 403);
  const team = (await call(N + '/performance', manager)).data;
  assert.ok(team.find((row: { subject: string }) => row.subject === 'ns-agent'));

  const agentId = (await call('/me', agent)).data.id;
  const mine = (await call(N + '/quality', agent)).data;
  assert.equal(mine.pending.length, 0);
  assert.ok(mine.evaluations.every((item: { agentId: string }) => item.agentId === agentId));
  const review = (await call(N + '/quality', quality)).data;
  assert.ok(review.pending.length > 0);
  const target = review.pending[0];
  const scores = { greeting: 5, accuracy: 4, compliance: 5, empathy: 4, resolution: 5 };
  assert.equal((await call(N + '/quality', agent, 'POST', { conversationId: target.id, scores })).status, 403);
  assert.equal((await call(N + '/quality', quality, 'POST', { conversationId: target.id, scores: { ...scores, empathy: 7 } })).status, 400);
  assert.equal((await call(N + '/quality', quality, 'POST', { conversationId: target.id, scores, notes: 'Clear close.' })).status, 200);
  assert.equal((await call(N + '/quality', manager, 'POST', { conversationId: target.id, scores })).status, 409);
  const open = (await call(N + '/conversations', manager)).data.find((item: { status: string }) => item.status === 'open');
  assert.equal((await call(N + '/quality', quality, 'POST', { conversationId: open.id, scores })).status, 409);
  assert.equal((await call(N + '/quality', quality, 'POST', { conversationId: (await call(B + '/conversations', jordan)).data[0].id, scores })).status, 404);

  // Managers assign work and read the roster; only admins change memberships.
  assert.equal((await call(N + '/members', manager)).status, 200);
  assert.equal((await call(N + '/conversations/' + open.id, manager, 'PATCH', { assignedUserId: agentId })).data.assignedUserId, agentId);
  assert.equal((await call(N + '/conversations/' + open.id, quality, 'PATCH', { status: 'closed' })).status, 403);
  const qualityId = (await call('/me', quality)).data.id;
  assert.equal((await call(N + '/members/' + qualityId, manager, 'PATCH', { role: 'quality', active: true })).status, 403);
  assert.equal((await call(N + '/members/' + qualityId, admin, 'PATCH', { role: 'quality', active: true })).status, 200);
});
