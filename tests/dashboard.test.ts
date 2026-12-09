import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

// A one-page PDF with a line of text, with a correct cross-reference table, for the knowledge document test.
function tinyPdf(text: string) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${`BT /F1 18 Tf 72 720 Td (${text}) Tj ET`.length} >>\nstream\nBT /F1 18 Tf 72 720 Td (${text}) Tj ET\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, index) => { const at = pdf.length; pdf += `${index + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => String(at).padStart(10, '0') + ' 00000 n \n').join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

const origin = process.env.CHECK_URL ?? 'http://127.0.0.1:4173';
if (!process.env.TEST_CREDENTIALS) throw new Error('Use scripts/check-local.sh to create disposable demo credentials');
const credentials = JSON.parse(await readFile(process.env.TEST_CREDENTIALS, 'utf8')) as { user: string; password: string }[];
// The display names the API shows for demo sign-ins (person records from scripts/seed-hr.ts and scripts/seed-names.ts).
// People are shown by name, never by sign-in name (docs/UI-STANDARDS.md).
const named: Record<string, string> = { 'ns-admin': 'Lucky John Faderon', 'ns-manager': 'Nate Mercer', 'ns-agent': 'Sam Okafor',
  'maya.reyes': 'Maya Reyes', 'ana.cruz': 'Ana Cruz' };
const sharedInstructions = 'Only state that the office is open 9 to 5 on weekdays.';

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
  let result = await call('/sign-in', '', 'POST', account);
  // Every request comes from one loopback address, so a full run can reach the per-address sign-in limit.
  if (result.status === 429) {
    await new Promise((resolve) => setTimeout(resolve, 61_000));
    result = await call('/sign-in', '', 'POST', account);
  }
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.match(result.cookie, /^cc_session=/);
  return result.cookie;
}

// Assistants change which tools the model is offered and add requests to the mock's log. Tests that check
// those turn the workspace's agents off first; Assistants test turns on the ones it needs.
async function setAgents(tenant: string, admin: string, active: (slug: string) => boolean) {
  const view = (await call(`/tenants/${tenant}/ai-agents`, admin)).data;
  for (const agent of view.agents) {
    if (agent.active === active(agent.slug)) continue;
    const result = await call(`/tenants/${tenant}/ai-agents/${agent.id}`, admin, 'PATCH', { ...agent, active: active(agent.slug) });
    assert.equal(result.status, 200, JSON.stringify(result.data));
  }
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
    ['overview','conversations','analytics','exports','crm','calls','campaigns','quality','performance']);
  assert.deepEqual((await call(N + '/context', quality)).data.modules, ['overview','conversations','analytics','calls','quality']);
  assert.deepEqual((await call(N + '/context', agent)).data.modules, ['overview','conversations','analytics','calls','campaigns','quality']);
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
  assert.ok(floor.agents.some((item: { name: string }) => item.name === named['ns-agent']));
  // The base demo's three queues, plus the demo campaigns' own queues (scripts/seed-campaigns.ts).
  const queueNames = floor.queues.map((item: { name: string }) => item.name);
  assert.ok(floor.calls.length > 0 && ['Billing line', 'Sales line', 'Tech support line'].every((name) => queueNames.includes(name)), JSON.stringify(queueNames));
  // Barge follows the reporting line: a manager joins their own reports' calls and the AI agents they own.
  type LiveCall = { id: string; agent: string; status: string; canBarge: boolean; barging: boolean; bargedBy: string | null };
  const live = (name: string) => floor.calls.find((item: LiveCall) => item.agent === name) as LiveCall;
  for (const name of [named['maya.reyes'], 'Aria']) assert.equal(live(name).canBarge, true, name);
  for (const name of [named['ana.cruz'], 'Orion']) assert.equal(live(name).canBarge, false, name);
  assert.equal((await call(N + '/calls/' + live(named['ana.cruz']).id + '/barge', manager, 'POST')).status, 403);
  assert.equal((await call(N + '/calls/' + live('Orion').id + '/barge', manager, 'POST')).status, 403);
  assert.equal((await call(N + '/calls/' + live(named['maya.reyes']).id + '/barge', quality, 'POST')).status, 403);
  assert.equal((await call(N + '/calls/' + live(named['maya.reyes']).id + '/barge', agent, 'POST')).status, 403);
  assert.equal((await call(N + '/calls/' + live('Aria').id + '/barge', manager, 'DELETE')).status, 409);
  assert.equal((await call(N + '/calls/' + live('Aria').id + '/barge', manager, 'POST')).status, 200);
  assert.equal((await call(N + '/calls/' + live('Aria').id + '/barge', manager, 'POST')).status, 200, 'joining twice is idempotent');
  const joined = ((await call(N + '/calls', manager)).data.calls as LiveCall[]).find((item) => item.id === live('Aria').id)!;
  assert.equal(joined.barging, true);
  assert.equal(joined.bargedBy, named['ns-manager']);
  // The barge panel shows the call and its transcript only to the person on it.
  const panel = await call(N + '/calls/' + live('Aria').id + '/barge', manager);
  assert.equal(panel.status, 200, JSON.stringify(panel.data));
  assert.equal(panel.data.call.agent, 'Aria');
  assert.equal(panel.data.call.live, true);
  assert.ok(panel.data.transcript.length >= 1 && panel.data.transcript.every((line: { speaker: string }) => ['agent', 'caller'].includes(line.speaker)));
  assert.equal((await call(N + '/calls/' + live('Aria').id + '/barge', admin)).status, 403);
  assert.equal((await call(N + '/calls/' + live('Aria').id + '/barge', quality)).status, 403);
  assert.equal((await call(N + '/calls/' + live('Aria').id + '/barge', jordan)).status, 404);
  // Call audio (hold to speak) is for the person on the call, and only on a real voice-agent call: simulated calls have none.
  const audio = await call(N + '/calls/' + live('Aria').id + '/barge-audio', manager, 'POST');
  assert.equal(audio.status, 409);
  assert.equal(audio.data.code, 'call_has_no_audio');
  assert.equal((await call(N + '/calls/' + live('Aria').id + '/barge-audio', admin, 'POST')).status, 403);
  assert.equal((await call(N + '/calls/' + live('Aria').id + '/barge-audio', jordan, 'POST')).status, 404);

  // Call records (CDR): the workspace for managers, only their own calls for agents; export needs the exports permission.
  type CallRecordPage = { records: { id: string; agent: string | null; agentKind: string | null; direction: string; outcome: string; customer: string; from: string; to: string }[];
    totals: { calls: number; answered: number }; next: string | null; scope: string; canExport: boolean };
  const cdr = (await call(N + '/call-records?range=7d', manager)).data as CallRecordPage;
  assert.equal(cdr.scope, 'workspace');
  assert.equal(cdr.canExport, true);
  assert.ok(cdr.totals.calls >= cdr.records.length && cdr.records.length > 0);
  assert.ok(cdr.records.every((row) => !/\d{5,}/.test(row.customer)), 'customer numbers stay masked');
  const inbound = (await call(N + '/call-records?range=7d&direction=inbound&outcome=answered', manager)).data as CallRecordPage;
  assert.ok(inbound.records.every((row) => row.direction === 'inbound' && row.outcome === 'answered'));
  const ownCalls = (await call(N + '/call-records?range=30d', agent)).data as CallRecordPage;
  assert.equal(ownCalls.scope, 'own');
  assert.equal(ownCalls.canExport, false);
  assert.ok(ownCalls.records.every((row) => row.agent === named['ns-agent'] && row.agentKind === 'human'));
  assert.equal((await call(N + '/call-records?range=1y', manager)).data.code, 'invalid_range');
  assert.equal((await call(N + '/call-records?before=yesterday', manager)).data.code, 'invalid_cursor');
  assert.equal((await call(N + '/call-records', jordan)).status, 404);
  assert.equal((await call(N + '/call-records/export?range=7d', agent)).status, 403);
  const exported = await call(N + '/call-records/export?range=7d', manager);
  assert.equal(exported.status, 200);
  assert.match(exported.data as string, /^\ufeff?Started,Answered,Ended,Direction,Outcome,From,To,Agent/);
  assert.doesNotMatch(exported.data as string, /NaN/);
  if (cdr.next) {
    const older = (await call(N + '/call-records?range=7d&before=' + encodeURIComponent(cdr.next), manager)).data as CallRecordPage;
    assert.ok(older.records.every((row) => !cdr.records.some((seen) => seen.id === row.id)), 'pages do not overlap');
  }
  assert.equal((await call(N + '/calls/' + live('Aria').id + '/barge', manager, 'DELETE')).status, 200);
  assert.equal((await call(N + '/calls/' + live('Aria').id + '/barge', manager)).status, 409);
  assert.equal((await call(N + '/calls/' + live('Orion').id + '/barge', admin, 'POST')).status, 200);
  // Another tenant's call id never resolves, whatever the caller's role there.
  assert.ok([403, 404].includes((await call(B + '/calls/' + live('Aria').id + '/barge', jordan, 'POST')).status));
  assert.equal((await call(N + '/calls/' + live('Aria').id + '/barge', jordan, 'POST')).status, 404);
  // Campaigns: admins change any campaign, managers the ones they manage, agents see only the ones they work.
  assert.equal((await call(N + '/campaigns', quality)).status, 403);
  const mine2 = (await call(N + '/campaigns', agent)).data;
  assert.equal(mine2.canManage, false);
  // ns-agent works the base demo's two outbound campaigns and, from scripts/seed-campaigns.ts, the blended collections
  // through the Collections desk team. Nothing else.
  assert.deepEqual(mine2.campaigns.map((item: { name: string }) => item.name).sort(),
    ['Plan renewal reminders', 'RCBC credit card collections', 'Security Bank auto loan collections', 'Win-back follow-ups']);
  assert.equal(mine2.prospectLists.length, 0, 'agents get no CRM list names');
  const plan = (await call(N + '/campaigns', manager)).data;
  assert.equal(plan.canManage, true);
  assert.ok(plan.campaigns.some((item: { direction: string; status: string }) => item.direction === 'inbound' && item.status === 'active'));
  // The Inbound and Outbound pages each read one direction; any other value is refused, and roles still apply.
  for (const direction of ['inbound', 'outbound']) {
    const one = (await call(N + '/campaigns?direction=' + direction, manager)).data.campaigns;
    assert.ok(one.length && one.every((item: { direction: string }) => item.direction === direction), direction);
    assert.equal(one.length, plan.campaigns.filter((item: { direction: string }) => item.direction === direction).length);
  }
  assert.deepEqual((await call(N + '/campaigns?direction=inbound', agent)).data.campaigns, [], 'agents work only outbound campaigns here');
  assert.equal((await call(N + '/campaigns?direction=sideways', manager)).status, 400);
  assert.equal((await call(N + '/campaigns?direction=inbound', quality)).status, 403);
  const renewal = plan.campaigns.find((item: { name: string }) => item.name === 'Plan renewal reminders');
  const hotlineRow = plan.campaigns.find((item: { name: string }) => item.name === 'Billing hotline');
  assert.equal(renewal.canEdit, false, 'ns-admin manages the renewal drive');
  assert.equal(hotlineRow.canEdit, true);
  assert.equal((await call(N + '/campaigns/' + renewal.id, manager, 'PATCH', { status: 'paused' })).status, 403);
  assert.equal((await call(N + '/campaigns/' + hotlineRow.slug, agent)).status, 404, 'agents cannot open campaigns they do not work');
  const renewalDetail = (await call(N + '/campaigns/' + renewal.slug, agent)).data;
  assert.equal(renewalDetail.canEdit, false);
  assert.ok(renewalDetail.contacts.every((item: { phone: string }) => /^•••-•••-\d{4}$/.test(item.phone)));
  // Campaign setup: agents who work a campaign read its script and knowledge; only its manager or an admin changes it.
  assert.equal(renewalDetail.setup.version, 1);
  assert.deepEqual(renewalDetail.setup.documents, []);
  assert.ok(renewalDetail.setup.companySizes.includes('51-200'));
  const setupOf = (detail: { setup: Record<string, unknown> }) => { const { updatedBy: _b, updatedAt: _a, ...rest } = detail.setup; return rest; };
  const renewalSetup = setupOf(renewalDetail);
  assert.equal((await call(N + '/campaigns/' + renewal.id + '/setup', agent, 'PUT', renewalSetup)).status, 403);
  assert.equal((await call(N + '/campaigns/' + renewal.id + '/setup', quality, 'PUT', renewalSetup)).status, 403);
  assert.equal((await call(N + '/campaigns/' + renewal.id + '/setup', manager, 'PUT', renewalSetup)).status, 403, 'not their campaign');
  const hotlineSetup = setupOf((await call(N + '/campaigns/' + hotlineRow.slug, manager)).data);
  const setupPath = N + '/campaigns/' + hotlineRow.id + '/setup';
  for (const bad of [{ knowledge: { website: 'ftp://northstar.example' } }, { knowledge: { faqs: [{ question: 'Hours?', answer: '' }] } },
    { knowledge: { products: 'x'.repeat(4001) } }, { knowledge: 'Northstar' }, { script: 'x'.repeat(8001) }, { companySizes: ['2-3'] }, { industries: 'Retail' },
    { objections: [{ objection: 'Too expensive', response: '' }] }, { questions: Array(13).fill('Why?') }, { version: '1' }]) {
    assert.equal((await call(setupPath, manager, 'PUT', { ...hotlineSetup, ...bad })).status, 400, JSON.stringify(bad).slice(0, 80));
  }
  assert.equal((await call(setupPath, manager, 'PUT', { ...hotlineSetup, version: 0 })).status, 409, 'stale version is refused');
  // The campaign's knowledge saves with the setup; the old persona fields are no longer written, whatever is sent.
  const savedSetup = (await call(setupPath, manager, 'PUT', { ...hotlineSetup, personaName: '  Billie ', industries: ['Retail', 'Retail', ' '],
    knowledge: { companyName: '  Northstar Telecom ', website: 'https://northstar.example', pricing: 'Basic plan: $20 a month.',
      faqs: [{ question: 'Can I keep my number?', answer: 'Yes, porting takes a day.' }, { question: '', answer: '' }] },
    companySizes: ['5000+', '1-10'], objections: [{ objection: 'Too expensive', response: 'Walk through the invoice line by line.' }] })).data;
  assert.equal(savedSetup.version, 2);
  const reread = (await call(N + '/campaigns/' + hotlineRow.slug, manager)).data.setup;
  assert.equal(reread.personaName, hotlineSetup.personaName, 'the persona is not written any more');
  assert.equal(reread.knowledge.companyName, 'Northstar Telecom');
  assert.deepEqual(reread.knowledge.faqs, [{ question: 'Can I keep my number?', answer: 'Yes, porting takes a day.' }]);
  assert.deepEqual(reread.industries, ['Retail']);
  assert.deepEqual(reread.companySizes, ['1-10', '5000+']);
  assert.equal(reread.objections.length, 1);
  assert.equal((await call(setupPath, manager, 'PUT', { ...hotlineSetup, version: 1 })).status, 409, 'someone else saved first');
  assert.ok([403, 404].includes((await call(B + '/campaigns/' + hotlineRow.id + '/setup', jordan, 'PUT', { ...hotlineSetup, version: 2 })).status));

  // Knowledge documents: PDF or UTF-8 text, recognised by content, text extracted on upload; editors add and remove.
  const docs = N + '/campaigns/' + hotlineRow.id + '/documents';
  const upload = (cookie: string, name: string, body: Buffer | string, path = docs) => fetch(origin + '/api' + path, { method: 'POST',
    headers: { cookie, origin, 'x-dashboard-action': '1', 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) }, body });
  const policy = await upload(manager, 'refund policy.txt', 'Refunds: a full refund within 30 days of purchase.\nCancellations: anytime.');
  assert.equal(policy.status, 200, await policy.clone().text());
  const policyDoc = await policy.json();
  assert.deepEqual([policyDoc.name, policyDoc.type], ['refund policy.txt', 'text/plain']);
  const pdf = await upload(manager, 'price sheet.pdf', tinyPdf('Premium plan costs 45 dollars a month'));
  assert.equal(pdf.status, 200, await pdf.clone().text());
  assert.equal((await pdf.json()).pages, 1);
  assert.equal((await upload(manager, 'again.txt', 'Refunds: a full refund within 30 days of purchase.\nCancellations: anytime.')).status, 409, 'the same file twice');
  assert.equal((await upload(manager, 'photo.txt', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).status, 415, 'type comes from the content');
  assert.equal((await upload(manager, 'scan.pdf', '%PDF-1.4 not really a pdf')).status, 422);
  assert.equal((await upload(agent, 'notes.txt', 'Agents cannot add documents.')).status, 403);
  assert.ok([403, 404].includes((await upload(jordan, 'x.txt', 'Other workspace', B + '/campaigns/' + hotlineRow.id + '/documents')).status));
  const listed = (await call(N + '/campaigns/' + hotlineRow.slug, manager)).data.setup.documents;
  assert.deepEqual(listed.map((item: { name: string }) => item.name), ['refund policy.txt', 'price sheet.pdf']);
  assert.ok(!JSON.stringify(listed).includes('Refunds:'), 'the page gets the list, never the text');
  const download = await fetch(origin + '/api' + docs + '/' + policyDoc.id, { headers: { cookie: manager } });
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition') ?? '', /attachment/);
  assert.match(await download.text(), /full refund within 30 days/);
  const extraDoc = await upload(manager, 'extra.md', '# Temporary');
  assert.equal((await call(docs + '/' + (await extraDoc.json()).id, agent, 'DELETE')).status, 403);
  assert.equal((await call(docs + '/' + randomUUID(), manager, 'DELETE')).status, 404);
  assert.equal(renewal.agentMode, 'ai');
  assert.ok(renewal.contacts > renewal.pending && renewal.live >= 1);
  const tech = plan.queues.find((queue: { name: string }) => queue.name === 'Tech support line').id;
  const billing = plan.queues.find((queue: { name: string }) => queue.name === 'Billing line').id;
  const bot = plan.aiAgents[0].id;

  // CRM: contacts, prospect lists and leads. Supervisors read; agents and quality analysts have no access.
  assert.ok((await call(N + '/context', manager)).data.modules.includes('crm'));
  for (const path of ['/contacts', '/prospecting', '/leads']) {
    assert.equal((await call(N + path, agent)).status, 403);
    assert.equal((await call(N + path, quality)).status, 403);
    assert.equal((await call(N + path, jordan)).status, 404);
  }
  const book = (await call(N + '/contacts', manager)).data;
  assert.equal(book.canManage, true);
  assert.ok(book.people.length >= 40 && book.people.some((item: { doNotCall: boolean }) => item.doNotCall));
  const person = { name: 'Rhea Calder', phone: '+1 (303) 555-0177', email: 'rhea.calder@example.com', company: 'Calder Bikes', segment: 'small_business' };
  for (const bad of [{ ...person, name: '' }, { ...person, phone: 'call me' }, { ...person, email: 'nope' }, { ...person, segment: 'vip' }]) {
    assert.equal((await call(N + '/contacts', manager, 'POST', bad)).status, 400, JSON.stringify(bad));
  }
  const rhea = (await call(N + '/contacts', manager, 'POST', person)).data;
  assert.equal((await call(N + '/contacts', manager, 'POST', { ...person, phone: '+1 303 555 0177', name: 'Duplicate' })).status, 409);
  const sam = (await call(N + '/contacts', manager, 'POST', { name: 'Sam Ortiz', phone: '+1 (303) 555-0178' })).data;
  const nia = (await call(N + '/contacts', manager, 'POST', { name: 'Nia Brooks', phone: '+1 (303) 555-0179' })).data;
  assert.equal((await call(N + '/contacts', quality, 'POST', person)).status, 403);
  // Leads: one open lead per person; converted and lost are final.
  const lead = (await call(N + '/leads', manager, 'POST', { personId: rhea.id })).data;
  assert.equal((await call(N + '/leads', manager, 'POST', { personId: rhea.id })).status, 409);
  assert.equal((await call(N + '/leads/' + lead.id, manager, 'PATCH', { status: 'qualified' })).data.status, 'qualified');
  assert.equal((await call(N + '/leads/' + lead.id, manager, 'PATCH', { status: 'maybe' })).status, 400);
  assert.equal((await call(N + '/leads/' + lead.id, manager, 'PATCH', { status: 'converted' })).status, 200);
  assert.equal((await call(N + '/leads/' + lead.id, manager, 'PATCH', { status: 'new' })).status, 409);
  const leadView = (await call(N + '/leads', manager)).data.leads.find((item: { id: string }) => item.id === lead.id);
  assert.match(leadView.phone, /^•••-•••-0177$/, 'lead lists show a masked number');
  // Prospecting: lists hold people from this tenant only, and generate leads for callable people without one.
  const outsider = (await call(B + '/conversations', jordan)).data[0].id;
  assert.equal((await call(N + '/prospecting', manager, 'POST', { name: 'Mixed', personIds: [sam.id, outsider] })).status, 400);
  assert.equal((await call(N + '/prospecting', manager, 'POST', { name: 'Empty', personIds: [] })).status, 400);
  const prospectList = (await call(N + '/prospecting', manager, 'POST', { name: 'Denver walk-ins', personIds: [rhea.id, sam.id, nia.id, sam.id] })).data;
  assert.equal(prospectList.people, 3);
  assert.equal((await call(N + '/contacts/' + nia.id, manager, 'PATCH', { doNotCall: true })).data.doNotCall, true);
  const board2 = (await call(N + '/prospecting', manager)).data;
  assert.ok(!board2.prospects.some((item: { id: string }) => item.id === nia.id), 'do not call people are not prospects');
  assert.equal(board2.lists.find((item: { id: string }) => item.id === prospectList.id).callable, 2);
  assert.equal((await call(N + '/prospecting/' + prospectList.id + '/leads', manager, 'POST')).data.created, 2, 'Rhea and Sam; Nia is do not call');
  assert.equal((await call(N + '/prospecting/' + prospectList.id + '/leads', quality, 'POST')).status, 403);

  const outbound = { name: 'Survey', direction: 'outbound', queueId: tech, agentMode: 'blended', aiAgentId: bot, pacing: 2, prospectListId: prospectList.id };
  for (const bad of [{ ...outbound, name: ' ' }, { ...outbound, pacing: 40 }, { ...outbound, prospectListId: undefined }, { ...outbound, aiAgentId: undefined },
    { ...outbound, direction: 'sideways' }, { name: 'Line', direction: 'inbound', queueId: tech, agentMode: 'ai', number: 'call us' }]) {
    assert.equal((await call(N + '/campaigns', manager, 'POST', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call(N + '/campaigns', quality, 'POST', outbound)).status, 403);
  const created = (await call(N + '/campaigns', manager, 'POST', outbound)).data;
  assert.equal(created.contacts, 2, 'do not call people are left out');
  const saved = (await call(N + '/campaigns', manager)).data.campaigns.find((item: { id: string }) => item.id === created.id);
  assert.equal(saved.status, 'draft');
  assert.equal((await call(N + '/campaigns/' + created.id, manager, 'PATCH', { status: 'paused' })).status, 409);
  assert.equal((await call(N + '/campaigns/' + created.id, manager, 'PATCH', { status: 'active' })).data.status, 'active');
  assert.equal((await call(N + '/campaigns/' + created.id, manager, 'PATCH', { status: 'completed' })).data.status, 'completed');
  assert.equal((await call(N + '/campaigns/' + created.id, manager, 'PATCH', { status: 'active' })).status, 409);
  const dncOnly = (await call(N + '/prospecting', manager, 'POST', { name: 'Opted out', personIds: [nia.id] })).data;
  const empty = (await call(N + '/campaigns', manager, 'POST', { ...outbound, agentMode: 'human', prospectListId: dncOnly.id })).data;
  assert.equal(empty.contacts, 0);
  assert.equal((await call(N + '/campaigns/' + empty.id, manager, 'PATCH', { status: 'active' })).status, 409, 'no contacts to dial');
  // "inbound" and "outbound" are the list pages' addresses, so a campaign never takes them as its slug.
  const reserved = (await call(N + '/campaigns', manager, 'POST', { ...outbound, name: 'Outbound', agentMode: 'human', prospectListId: dncOnly.id })).data;
  assert.equal((await call(N + '/campaigns', manager)).data.campaigns.find((item: { id: string }) => item.id === reserved.id).slug, 'outbound-campaign');
  // Staffing: managers assign agents and teams to their own campaigns; only admins hand a campaign to another manager.
  const staff = (await call(N + '/campaigns/' + hotlineRow.slug, manager)).data;
  const agentRef = staff.options.agents.find((item: { name: string }) => item.name === named['ns-agent']);
  const managerId = (await call('/me', manager)).data.id;
  const adminId = (await call('/me', admin)).data.id;
  const qualityRef = (await call('/me', quality)).data.id;
  assert.equal((await call(N + '/campaigns/' + hotlineRow.id + '/team', manager, 'PUT', { agentIds: [qualityRef], teamIds: [] })).status, 400);
  assert.equal((await call(N + '/campaigns/' + hotlineRow.id + '/team', manager, 'PUT', { managerId: adminId, agentIds: [], teamIds: [] })).status, 403);
  assert.equal((await call(N + '/campaigns/' + renewal.id + '/team', manager, 'PUT', { agentIds: [], teamIds: [] })).status, 403);
  const squad = (await call(N + '/teams', manager, 'POST', { name: 'Overflow crew', memberIds: [agentRef.id] })).data;
  assert.equal((await call(N + '/teams', manager, 'POST', { name: 'overflow CREW', memberIds: [] })).status, 409);
  assert.equal((await call(N + '/teams', agent, 'POST', { name: 'Agents only', memberIds: [] })).status, 403);
  const assigned = (await call(N + '/campaigns/' + hotlineRow.id + '/team', manager, 'PUT', { agentIds: [agentRef.id, agentRef.id], teamIds: [squad.id] })).data;
  assert.deepEqual([assigned.agents, assigned.teams, assigned.managerId], [1, 1, managerId]);
  assert.ok((await call(N + '/campaigns', agent)).data.campaigns.some((item: { id: string }) => item.id === hotlineRow.id), 'assigned agents see the campaign');
  assert.equal((await call(N + '/campaigns/' + hotlineRow.id + '/team', admin, 'PUT', { managerId: adminId, agentIds: [], teamIds: [] })).data.managerId, adminId);
  assert.equal((await call(N + '/campaigns/' + hotlineRow.id, manager, 'PATCH', { status: 'paused' })).status, 403, 'no longer their campaign');
  // Contacts join a campaign from the CRM; do-not-call people and people already on it are skipped.
  const extra = (await call(N + '/contacts', manager, 'POST', { name: 'Ola Berg', phone: '+1 (303) 555-0180' })).data;
  assert.deepEqual((await call(N + '/campaigns/' + created.id + '/contacts', manager, 'POST', { personIds: [extra.id] })).status, 409, 'completed campaigns take no contacts');
  const addTo = (await call(N + '/campaigns', manager, 'POST', { ...outbound, name: 'Add-on drive' })).data;
  const added = (await call(N + '/campaigns/' + addTo.id + '/contacts', manager, 'POST', { personIds: [extra.id, nia.id, sam.id] })).data;
  assert.deepEqual(added, { added: 1, skipped: 2 });
  assert.equal((await call(N + '/campaigns/' + addTo.id + '/contacts', manager, 'POST', { personIds: [outsider] })).status, 400);
  assert.equal((await call(N + '/campaigns/' + hotlineRow.id + '/contacts', admin, 'POST', { personIds: [extra.id] })).status, 409, 'inbound has no list');
  assert.equal((await call(N + '/campaigns/' + renewal.id + '/contacts', manager, 'POST', { personIds: [extra.id] })).status, 403);
  // One live inbound campaign per queue.
  const line = (await call(N + '/campaigns', manager, 'POST', { name: 'Second billing line', direction: 'inbound', queueId: billing, agentMode: 'human', number: '+1 (555) 010-2401' })).data;
  assert.equal((await call(N + '/campaigns/' + line.id, manager, 'PATCH', { status: 'active' })).status, 409);
  assert.equal((await call(N + '/campaigns/' + line.id, admin, 'PATCH', { status: 'completed' })).status, 200);
  // Other tenants cannot see or change campaigns or CRM records.
  assert.ok([403, 404].includes((await call(B + '/contacts/' + sam.id, jordan, 'PATCH', { doNotCall: true })).status));
  assert.ok([403, 404].includes((await call(B + '/leads/' + lead.id, jordan, 'PATCH', { status: 'lost' })).status));
  assert.ok([403, 404].includes((await call(B + '/campaigns/' + created.id, jordan, 'PATCH', { status: 'paused' })).status));
  assert.equal((await call(N + '/campaigns', jordan)).status, 404);

  // Quick view: profile pages open by a readable slug, drawers by id. Each detail endpoint authorizes like its list.
  assert.equal(renewal.slug, 'plan-renewal-reminders');
  assert.equal((await call(N + '/campaigns/' + renewal.id, manager)).status, 404, 'campaign pages open by slug, not id');
  assert.equal((await call(N + '/campaigns/Not_A_Slug', manager)).status, 404);
  const rheaRow = (await call(N + '/contacts', manager)).data.people.find((item: { id: string }) => item.id === rhea.id);
  assert.equal(rheaRow.slug, 'rhea-calder');
  const rheaProfile = (await call(N + '/contacts/rhea-calder', manager)).data;
  assert.equal(rheaProfile.person.phone, person.phone);
  assert.equal(rheaProfile.leads.length, 2, 'the converted lead and the one prospecting opened');
  assert.ok(rheaProfile.lists.some((item: { id: string }) => item.id === prospectList.id));
  assert.equal((await call(N + '/contacts/rhea-calder', agent)).status, 403);
  assert.equal((await call(N + '/contacts/rhea-calder', jordan)).status, 404);
  assert.ok([403, 404].includes((await call(B + '/contacts/rhea-calder', jordan)).status), 'another workspace never resolves the slug');
  // The same name twice gets its own slug; the first keeps the plain one.
  const twin = (await call(N + '/contacts', manager, 'POST', { name: 'Rhéa Calder', phone: '+1 (303) 555-0190' })).data;
  const twinRow = (await call(N + '/contacts', manager)).data.people.find((item: { id: string }) => item.id === twin.id);
  assert.equal(twinRow.slug, 'rhea-calder-2');
  const leadRows = (await call(N + '/leads', manager)).data.leads.filter((item: { personId: string }) => item.personId === rhea.id);
  assert.deepEqual(leadRows.map((item: { slug: string }) => item.slug).sort(), ['rhea-calder', 'rhea-calder-2']);
  const leadPage = (await call(N + '/leads/rhea-calder', manager)).data;
  assert.match(leadPage.lead.phone, /^•••-•••-0177$/, 'lead pages keep the masked number');
  assert.equal(leadPage.history.length, 1);
  assert.ok(leadPage.owners.some((item: { name: string }) => item.name === named['ns-manager']));
  assert.equal((await call(N + '/leads/rhea-calder', quality)).status, 403);
  // Members: admins only.
  const roster = (await call(N + '/members', admin)).data;
  assert.equal(roster.find((item: { subject: string }) => item.subject === 'maya.reyes').slug, 'maya-reyes');
  // The roster carries both: the sign-in name for the Members page's sign-in column, and the name shown everywhere else.
  assert.equal(roster.find((item: { subject: string }) => item.subject === 'ns-agent').name, named['ns-agent']);
  const maya = (await call(N + '/members/maya-reyes', admin)).data;
  assert.equal(maya.reportsTo.slug, 'ns-manager');
  assert.equal((await call(N + '/members/maya-reyes', manager)).status, 403);
  assert.equal((await call(N + '/members/nobody-here', admin)).status, 404);
  const nsManager = (await call(N + '/members/ns-manager', admin)).data;
  assert.ok(nsManager.reports.some((item: { slug: string }) => item.slug === 'maya-reyes'));
  // Drawers: a call, a conversation, a prospect list and an agent's performance.
  const liveFloor = (await call(N + '/calls', manager)).data;
  const anyCall = liveFloor.calls[0];
  const callView = (await call(N + '/calls/' + anyCall.id, manager)).data;
  assert.equal(callView.id, anyCall.id);
  assert.match(callView.customer, /•/, 'callers stay masked');
  const othersCall = liveFloor.calls.find((item: { agent: string | null }) => item.agent && item.agent !== named['ns-agent']);
  assert.equal((await call(N + '/calls/' + othersCall.id, agent)).status, 404, 'agents open only their own calls');
  assert.ok([403, 404].includes((await call(B + '/calls/' + anyCall.id, jordan)).status));
  const managed = (await call(N + '/conversations', manager)).data;
  const convo = (await call(N + '/conversations/' + managed[0].id, manager)).data;
  assert.equal(convo.id, managed[0].id);
  assert.ok('evaluation' in convo && 'assignee' in convo);
  const listView = (await call(N + '/prospecting/' + prospectList.id, manager)).data;
  assert.deepEqual(listView.people.map((item: { slug: string }) => item.slug), ['nia-brooks', 'rhea-calder', 'sam-ortiz']);
  assert.equal((await call(N + '/prospecting/' + prospectList.id, agent)).status, 403);
  const agentsBoard = (await call(N + '/performance', manager)).data;
  const agentView = (await call(N + '/performance/' + agentsBoard[0].id, manager)).data;
  assert.equal(agentView.slug, null, 'only admins get the member profile link');
  assert.ok(Array.isArray(agentView.scorecards));
  assert.equal((await call(N + '/performance/' + agentsBoard[0].id, admin)).data.slug, roster.find((item: { id: string }) => item.id === agentsBoard[0].id).slug);
  assert.equal((await call(N + '/performance/' + managerId, admin)).status, 404, 'only agents have performance drawers');
  assert.equal((await call(N + '/performance/' + agentsBoard[0].id, agent)).status, 403);

  // Quick edit: the same writes the lists use, with every field validated and role-checked on the server.
  assert.equal((await call(N + '/contacts/' + sam.id, manager, 'PATCH', { company: 'Ortiz & Sons', title: 'Owner', segment: 'small_business' })).status, 200);
  const samView = (await call(N + '/contacts/sam-ortiz', manager)).data.person;
  assert.deepEqual([samView.company, samView.title, samView.segment], ['Ortiz & Sons', 'Owner', 'small_business']);
  assert.equal((await call(N + '/contacts/' + sam.id, manager, 'PATCH', { name: 'Samuel Ortiz' })).status, 200);
  assert.equal((await call(N + '/contacts/sam-ortiz', manager)).data.person.name, 'Samuel Ortiz', 'renaming keeps the slug and its links');
  for (const bad of [{ name: ' ' }, { phone: 'nope' }, { email: 'x' }, { segment: 'vip' }, { doNotCall: 'yes' }, {}, { slug: 'taken' }]) {
    assert.equal((await call(N + '/contacts/' + sam.id, manager, 'PATCH', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call(N + '/contacts/' + sam.id, manager, 'PATCH', { phone: '+1 303 555 0177' })).status, 409, 'phone of another contact');
  assert.equal((await call(N + '/contacts/' + sam.id, quality, 'PATCH', { company: 'Nope' })).status, 403, 'quality analysts have no CRM');
  // Companies (docs/24-companies.md): a contact's company is a record of its own, found or added by its name.
  const samPage = (await call(N + '/contacts/sam-ortiz', manager)).data;
  assert.deepEqual(samPage.companies.map((item: { name: string; primary: boolean }) => [item.name, item.primary]), [['Ortiz & Sons', true]]);
  const ortiz = samPage.companies[0] as { id: string; slug: string };
  assert.ok(samPage.companyOptions.some((item: { id: string }) => item.id === ortiz.id), 'editors pick from the workspace’s companies');
  assert.equal((await call(N + '/contacts/' + sam.id, manager, 'PATCH', { company: '  ORTIZ   & sons ' })).status, 200);
  const samAgain = (await call(N + '/contacts/sam-ortiz', manager)).data;
  assert.deepEqual([samAgain.person.company, samAgain.companies.length, samAgain.companies[0].id], ['Ortiz & Sons', 1, ortiz.id], 'the same company in any case');
  assert.equal((await call(N + '/contacts/' + sam.id, manager, 'PATCH', { industry: 'Retail' })).status, 400, 'industry belongs to the company now');
  assert.equal((await call(N + '/companies', quality)).status, 403);
  assert.equal((await call(N + '/companies', agent)).status, 403);
  assert.equal((await call(N + '/companies', jordan)).status, 404);
  assert.equal((await call(N + '/companies/' + ortiz.slug, jordan)).status, 404, 'another workspace never resolves the slug');
  assert.equal((await call(B + '/companies', jordan)).status, 200, 'supervisors read companies');
  assert.equal((await call(B + '/companies', jordan, 'POST', { name: 'Jordan Co' })).status, 403, 'only admins and managers change them');
  const companyBook = (await call(N + '/companies', manager)).data;
  assert.equal(companyBook.canManage, true);
  assert.equal(companyBook.companies.find((item: { id: string }) => item.id === ortiz.id).contacts, 1);
  // Industry: picked from the workspace's own list, matched in any case and spacing, stored in the list's spelling.
  assert.ok(companyBook.industries.includes('Retail'), 'every workspace starts with the standard industries');
  const ortizPath = N + '/companies/' + ortiz.id;
  const ortizPage = async () => (await call(N + '/companies/' + ortiz.slug, manager)).data;
  assert.equal((await call(ortizPath, manager, 'PATCH', { industry: '  retail ' })).status, 200);
  assert.equal((await ortizPage()).company.industry, 'Retail');
  assert.equal((await call(ortizPath, manager, 'PATCH', { industry: 'Kite surfing schools' })).status, 400, 'not on the list');
  for (const bad of [{}, { name: ' ' }, { name: 'x'.repeat(81) }, { name: 7 }]) {
    assert.equal((await call(N + '/industries', manager, 'POST', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call(N + '/industries', quality, 'POST', { name: 'Kite surfing schools' })).status, 403, 'adding needs crm_manage');
  assert.equal((await call(B + '/industries', jordan, 'POST', { name: 'Kite surfing schools' })).status, 403, 'supervisors only pick');
  assert.equal((await call(N + '/industries', jordan, 'POST', { name: 'Kite surfing schools' })).status, 404, 'another workspace');
  assert.deepEqual((await call(N + '/industries', manager, 'POST', { name: '  kite   surfing schools ' })).data, { name: 'Kite surfing schools', created: true },
    'spacing is tidied and the first letter capitalised');
  assert.deepEqual((await call(N + '/industries', admin, 'POST', { name: 'KITE SURFING SCHOOLS' })).data, { name: 'Kite surfing schools', created: false });
  assert.equal((await call(ortizPath, manager, 'PATCH', { industry: 'kite surfing SCHOOLS' })).status, 200);
  assert.equal((await ortizPage()).company.industry, 'Kite surfing schools');
  assert.ok((await ortizPage()).industries.includes('Kite surfing schools'));
  assert.equal((await call(ortizPath, manager, 'PATCH', { industry: null })).status, 200, 'industry can be cleared');
  assert.equal((await ortizPage()).company.industry, null);
  assert.deepEqual((await call(ortizPath + '/history', manager)).data.changes.filter((item: { field: string }) => item.field === 'industry')
    .map((item: { from: string | null; to: string | null }) => [item.from, item.to]), [['Kite surfing schools', null], ['Retail', 'Kite surfing schools'], [null, 'Retail']]);
  for (const bad of [{}, { name: ' ' }, { name: 'x'.repeat(121) }, { companySize: '2-3' }, { website: 'nope' }, { linkedinUrl: 'https://www.linkedin.com/in/sam' }, { location: 'x'.repeat(121) }]) {
    assert.equal((await call(ortizPath, manager, 'PATCH', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call(ortizPath, manager, 'PATCH', { companySize: '11-50', website: 'https://ortiz.example', linkedinUrl: 'https://www.linkedin.com/company/ortiz' })).status, 200);
  assert.equal((await call(ortizPath, quality, 'PATCH', { location: 'Denver' })).status, 403);
  assert.equal((await call(N + '/companies/' + randomUUID(), manager, 'PATCH', { location: 'Denver' })).status, 404);
  // Adding a company, and names stay unique in a workspace whatever the case.
  const northwind = await call(N + '/companies', manager, 'POST', { name: '  Northwind   Traders ', industry: 'retail', website: 'https://northwind.example' });
  assert.equal(northwind.status, 200, JSON.stringify(northwind.data));
  assert.deepEqual([northwind.data.name, northwind.data.slug], ['Northwind Traders', 'northwind-traders']);
  assert.equal((await call(N + '/companies', manager, 'POST', { name: 'NORTHWIND traders' })).status, 409);
  assert.equal((await call(ortizPath, manager, 'PATCH', { name: 'northwind traders' })).status, 409);
  assert.equal((await call(N + '/companies', manager, 'POST', { name: 'Kite Co', industry: 'Unlisted thing' })).status, 400);
  assert.equal((await call(N + '/companies', quality, 'POST', { name: 'Quality Co' })).status, 403);
  // Many companies per contact, one of them primary: that one is the contact's company everywhere.
  const nwLinks = N + '/companies/' + northwind.data.id + '/contacts';
  assert.deepEqual((await call(nwLinks, manager, 'POST', { personId: sam.id })).data, { primary: false }, 'Sam keeps Ortiz & Sons as primary');
  assert.equal((await call(N + '/contacts/sam-ortiz', manager)).data.companies.length, 2);
  assert.deepEqual((await call(nwLinks, manager, 'POST', { personId: sam.id, primary: true })).data, { primary: true });
  const samRow = async () => (await call(N + '/contacts', manager)).data.people.find((item: { id: string }) => item.id === sam.id);
  assert.equal((await samRow()).company, 'Northwind Traders', 'lists show the primary company');
  const nwPage = (await call(N + '/companies/northwind-traders', manager)).data;
  assert.deepEqual(nwPage.contacts.map((item: { id: string; primary: boolean }) => [item.id, item.primary]), [[sam.id, true]]);
  assert.ok(nwPage.people.length > 1 && nwPage.canManage);
  assert.equal((await call(N + '/companies/northwind-traders', jordan)).status, 404);
  assert.equal((await call(B + '/companies', jordan)).data.canManage, false, 'supervisors only read');
  assert.equal((await call(nwLinks, manager, 'POST', { personId: randomUUID() })).status, 400);
  assert.equal((await call(nwLinks, manager, 'POST', { personId: sam.id, primary: 'yes' })).status, 400);
  assert.equal((await call(nwLinks, quality, 'POST', { personId: sam.id })).status, 403);
  assert.equal((await call(nwLinks, manager, 'DELETE', { personId: sam.id })).status, 200);
  assert.equal((await samRow()).company, 'Ortiz & Sons', 'removing the primary company promotes the other one');
  assert.equal((await call(nwLinks, manager, 'DELETE', { personId: sam.id })).status, 404);
  assert.equal((await call(N + '/contacts/' + sam.id, manager, 'PATCH', { company: 'Northwind Traders' })).status, 200);
  assert.deepEqual((await call(N + '/contacts/sam-ortiz', manager)).data.companies.map((item: { name: string }) => item.name), ['Northwind Traders'],
    'setting the company replaces the primary link');
  assert.equal((await call(N + '/contacts/' + sam.id, manager, 'PATCH', { company: 'Ortiz & Sons' })).status, 200);
  // Contact notes and the activity timeline: CRM roles add plain-text notes; the timeline is newest first.
  const noted = await call(N + '/contacts/' + sam.id + '/notes', manager, 'POST', { body: '  Prefers <b>mornings</b>.\r\nCall the office line.  ' });
  assert.equal(noted.status, 200);
  const samActivity = (await call(N + '/contacts/sam-ortiz', manager)).data.activity;
  assert.equal(samActivity[0].kind, 'note');
  assert.equal(samActivity[0].body, 'Prefers <b>mornings</b>.\nCall the office line.', 'kept as plain text, trimmed, newlines normalized');
  // A company's timeline is its contacts' activity, each titled with the contact's name.
  const ortizActivity = (await ortizPage()).activity;
  assert.ok(ortizActivity.some((item: { kind: string; title: string; body?: string }) => item.kind === 'note' && item.body === samActivity[0].body && item.title.includes('Samuel Ortiz')));
  assert.equal(samActivity[0].by, named['ns-manager']);
  assert.ok(samActivity.some((item: { kind: string }) => item.kind === 'created'));
  for (let i = 1; i < samActivity.length; i++) assert.ok(new Date(samActivity[i - 1].at) >= new Date(samActivity[i].at), 'newest first');
  for (const bad of [{}, { body: '   ' }, { body: 'x'.repeat(2001) }, { body: 42 }]) {
    assert.equal((await call(N + '/contacts/' + sam.id + '/notes', manager, 'POST', bad)).status, 400, JSON.stringify(bad).slice(0, 40));
  }
  assert.equal((await call(N + '/contacts/' + sam.id + '/notes', quality, 'POST', { body: 'Nope' })).status, 403, 'notes need the CRM');
  assert.equal((await call(N + '/contacts/' + sam.id + '/notes', agent, 'POST', { body: 'Nope' })).status, 403);
  assert.ok([403, 404].includes((await call(B + '/contacts/' + sam.id + '/notes', jordan, 'POST', { body: 'Nope' })).status), 'another workspace cannot note the contact');
  const openLeadRow = leadRows.find((item: { status: string }) => item.status === 'new');
  assert.equal((await call(N + '/leads/' + openLeadRow.id, manager, 'PATCH', { ownerId: adminId })).status, 200);
  assert.equal((await call(N + '/leads/rhea-calder-2', manager)).data.lead.owner, named['ns-admin']);
  assert.equal((await call(N + '/leads/' + openLeadRow.id, manager, 'PATCH', { ownerId: qualityRef })).status, 400, 'owners need the CRM');
  assert.equal((await call(N + '/leads/' + openLeadRow.id, manager, 'PATCH', { ownerId: null, status: 'contacted' })).data.status, 'contacted');
  assert.equal((await call(N + '/leads/' + openLeadRow.id, manager, 'PATCH', {})).status, 400);
  const own = (await call(N + '/calls', agent)).data;
  assert.equal(own.me.state, 'available');
  assert.ok(own.calls.every((item: { agent: string }) => item.agent === named['ns-agent']));
  assert.equal((await call(N + '/calls/state', agent, 'PUT', { state: 'break' })).data.state, 'break');
  assert.equal((await call(N + '/calls/state', agent, 'PUT', { state: 'on_call' })).status, 400);
  assert.equal((await call(N + '/calls/state', manager, 'PUT', { state: 'available' })).status, 403);

  assert.equal((await call(N + '/performance', quality)).status, 403);
  assert.equal((await call(N + '/performance', agent)).status, 403);
  const team = (await call(N + '/performance', manager)).data;
  assert.ok(team.find((row: { name: string }) => row.name === named['ns-agent']));

  const agentId = (await call('/me', agent)).data.id;
  const mine = (await call(N + '/quality', agent)).data;
  assert.equal(mine.pending.length, 0);
  assert.ok(mine.evaluations.every((item: { agentId: string }) => item.agentId === agentId));
  const review = (await call(N + '/quality', quality)).data;
  assert.ok(review.pending.length > 0);
  // The two sample recordings (migration 025) each have their own conversation in the Quality queue.
  const samples = { 'Order spotlights for delivery': 'order_taking_sales', 'Order a dozen red roses': 'order_taking_support' };
  for (const [subject, recording] of Object.entries(samples)) {
    const pending = review.pending.find((item: { subject: string }) => item.subject === subject);
    assert.ok(pending, `${subject} is in the Quality queue`);
    assert.equal(pending.hasRecording && pending.hasTranscript, true, `${subject} shows its evidence in the queue`);
    assert.deepEqual((await call(`${N}/quality/${pending.id}/evidence`, quality)).data, { recording, transcript: [] });
  }
  const sample = review.pending.find((item: { subject: string }) => item.subject === 'Order spotlights for delivery');
  assert.ok(review.pending.some((item: { hasRecording: boolean; hasTranscript: boolean }) => !item.hasRecording && !item.hasTranscript), 'calls without evidence say so');
  assert.equal((await call(`${N}/quality/${sample.id}/evidence`, agent)).status, 403);
  const another = (await call(B + '/conversations', jordan)).data[0];
  assert.equal((await call(`${N}/quality/${another.id}/evidence`, quality)).status, 404);
  const target = review.pending.find((item: { subject: string }) => !Object.hasOwn(samples, item.subject));
  const scores = { greeting: 5, accuracy: 4, compliance: 5, empathy: 4, resolution: 5 };
  assert.equal((await call(N + '/quality', agent, 'POST', { conversationId: target.id, scores })).status, 403);
  assert.equal((await call(N + '/quality', quality, 'POST', { conversationId: target.id, scores: { ...scores, empathy: 7 } })).status, 400);
  assert.equal((await call(N + '/quality', quality, 'POST', { conversationId: target.id, scores, notes: 'Clear close.' })).status, 200);
  assert.equal((await call(N + '/quality', manager, 'POST', { conversationId: target.id, scores })).status, 409);
  // A scorecard can carry up to three clips, each the exact WAV the dashboard cuts, as long as the stretch it marks.
  const clipWav = (seconds: number, rate = 16000) => {
    const bytes = Buffer.alloc(44 + seconds * rate * 2);
    bytes.write('RIFF', 0, 'latin1'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVE', 8, 'latin1');
    bytes.write('fmt ', 12, 'latin1'); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
    bytes.write('data', 36, 'latin1'); bytes.writeUInt32LE(seconds * rate * 2, 40);
    return bytes.toString('base64');
  };
  const clipTarget = review.pending.find((item: { id: string; subject: string }) => item.id !== target.id && !Object.hasOwn(samples, item.subject));
  assert.ok(clipTarget);
  const clipInput = { label: 'Greeting', startMs: 1000, endMs: 3000, data: clipWav(2) };
  assert.equal((await call(N + '/quality', quality, 'POST', { conversationId: clipTarget.id, scores, clips: [{ ...clipInput, endMs: 9000 }] })).data.code, 'invalid_clips');
  assert.equal((await call(N + '/quality', quality, 'POST', { conversationId: clipTarget.id, scores, clips: [{ ...clipInput, data: Buffer.from('<svg/>').toString('base64') }] })).data.code, 'invalid_clips');
  assert.equal((await call(N + '/quality', quality, 'POST', { conversationId: clipTarget.id, scores, clips: [clipInput, clipInput, clipInput, clipInput] })).data.code, 'invalid_clips');
  assert.equal((await call(N + '/quality', quality, 'POST', { conversationId: clipTarget.id, scores, clips: [clipInput] })).status, 200);
  const clipScorecard = (await call(N + '/quality', quality)).data.evaluations.find((item: { conversationId: string }) => item.conversationId === clipTarget.id);
  assert.deepEqual(clipScorecard.clips.map(({ label, startMs, endMs }: { label: string; startMs: number; endMs: number }) => ({ label, startMs, endMs })), [{ label: 'Greeting', startMs: 1000, endMs: 3000 }]);
  const clipAddress = `${origin}/api${N}/quality/clips/${clipScorecard.clips[0].id}`;
  const clipResponse = await fetch(clipAddress, { headers: { cookie: quality } });
  assert.equal(clipResponse.status, 200);
  assert.equal(clipResponse.headers.get('content-type'), 'audio/wav');
  assert.equal((await clipResponse.arrayBuffer()).byteLength, 44 + 2 * 16000 * 2);
  // The agent the scorecard is about may hear it; other agents and other workspaces may not.
  assert.equal((await fetch(clipAddress, { headers: { cookie: agent } })).status, clipScorecard.agentId === agentId ? 200 : 404);
  assert.equal((await fetch(clipAddress, { headers: { cookie: jordan } })).status, 404);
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

test('analytics is levelled by role, scoped on the server, from live call, campaign, lead and quality rows', async () => {
  const admin = await signIn('ns-admin');
  const manager = await signIn('ns-manager');
  const quality = await signIn('ns-quality');
  const agent = await signIn('ns-agent');
  const jordan = await signIn('jordan');
  const atlasOnly = await signIn('atlas-agent');
  const [northstar] = (await call('/me/tenants', manager)).data;
  const N = '/tenants/' + northstar.id;
  const beacon = (await call('/me/tenants', jordan)).data.find((item: { displayName: string }) => item.displayName === 'Beacon CX');
  type Totals = { calls: number; answered: number; answeredByAi: number };
  type View = { level: string; calls: { totals: Totals; series: { inbound: number; outbound: number }[] } | null;
    leads: { created: number } | null; quality: { scorecards: number } | null; conversations: { open: number; pending: number; closed: number } | null;
    campaigns: { slug: string; name: string; calls: number }[] | null; people: { slug: string; name: string; handled?: number; scorecards: number }[] | null;
    options: { campaigns: { slug: string }[]; agents: { slug: string; name: string }[] }; scope: { campaigns: number | null; people: number | null } };
  const view = async (cookie: string, query = '') => {
    const result = await call(N + '/analytics' + query, cookie);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data as View;
  };

  // Agents and quality analysts now open Analytics; the plan module still decides (Atlas has none).
  assert.ok((await call(N + '/context', agent)).data.modules.includes('analytics'));
  assert.ok((await call(N + '/context', quality)).data.modules.includes('analytics'));
  assert.equal((await call(N + '/analytics', atlasOnly)).status, 404);
  assert.equal((await call(N + '/analytics?range=1y', admin)).status, 400);

  // Admin: the whole workspace, from the calls table (not the seeded conversation snapshot).
  const all = await view(admin, '?range=30d');
  assert.equal(all.level, 'workspace');
  assert.ok(all.calls && all.calls.totals.calls > 0 && all.calls.totals.answered <= all.calls.totals.calls);
  assert.equal(all.calls.series.reduce((sum, day) => sum + day.inbound + day.outbound, 0), all.calls.totals.calls, 'the series adds up to the total');
  assert.ok(all.campaigns && all.people && all.leads && all.quality && all.conversations);
  assert.ok(all.campaigns.some((row) => row.slug === 'plan-renewal-reminders'), 'admins see every campaign');

  // Manager: only the campaigns they manage and the agents on their line or staffing them.
  const team = await view(manager, '?range=30d');
  assert.equal(team.level, 'team');
  assert.ok(team.calls!.totals.calls <= all.calls.totals.calls);
  assert.ok(team.campaigns!.every((row) => row.slug !== 'plan-renewal-reminders'), 'a campaign another manager runs stays out');
  assert.ok(team.people!.every((row) => team.options.agents.some((option) => option.slug === row.slug)));
  assert.equal((await call(N + '/analytics?campaign=plan-renewal-reminders', manager)).status, 404);
  assert.equal((await call(N + '/analytics?campaign=plan-renewal-reminders', admin)).status, 200);
  assert.equal((await call(N + '/analytics?agent=ns-quality', manager)).status, 404, 'only agents in scope can be drilled into');
  const drilled = await view(manager, '?range=30d&campaign=' + team.campaigns![0].slug);
  assert.deepEqual(drilled.campaigns!.map((row) => row.slug), [team.campaigns![0].slug]);
  assert.ok(drilled.calls!.totals.calls <= team.calls!.totals.calls);

  // Quality analyst: scorecards only, across the workspace.
  const scores = await view(quality, '?range=90d');
  assert.equal(scores.level, 'quality');
  assert.equal(scores.calls, null);
  assert.equal(scores.leads, null);
  assert.equal(scores.campaigns, null);
  assert.equal(scores.conversations, null);
  assert.ok(scores.quality && scores.people);
  assert.ok(scores.people.every((row) => !('handled' in row)), 'no call figures for the quality level');
  assert.equal((await call(N + '/analytics?campaign=billing-hotline', quality)).status, 404);

  // Agent: only their own calls, scorecards and campaigns; nobody else can be named.
  const self = await view(agent, '?range=30d');
  assert.equal(self.level, 'self');
  assert.equal(self.people, null);
  assert.equal(self.calls!.totals.answeredByAi, 0, 'an agent sees only calls they handled');
  assert.ok(self.calls!.totals.calls < all.calls.totals.calls);
  assert.deepEqual(self.options.agents, []);
  const ownScores = (await call(N + '/quality', agent)).data.evaluations.length;
  assert.ok(self.quality!.scorecards <= ownScores);
  assert.equal((await call(N + '/analytics?agent=maya-reyes', agent)).status, 404);
  for (const campaign of ['plan-renewal-reminders', 'billing-hotline']) {
    const works = self.options.campaigns.some((row) => row.slug === campaign);
    assert.equal((await call(N + '/analytics?campaign=' + campaign, agent)).status, works ? 200 : 404, campaign);
  }

  // Viewer: workspace totals with no per-person or per-campaign breakdown and no drill-downs.
  const qualityId = (await call('/me', quality)).data.id;
  assert.equal((await call(N + '/members/' + qualityId, admin, 'PATCH', { role: 'viewer', active: true })).status, 200);
  try {
    const summary = await view(quality, '?range=30d');
    assert.equal(summary.level, 'summary');
    assert.equal(summary.people, null);
    assert.equal(summary.campaigns, null);
    assert.deepEqual(summary.options, { campaigns: [], agents: [] });
    assert.ok(summary.calls && summary.quality);
    assert.equal((await call(N + '/analytics?agent=maya-reyes', quality)).status, 404);
  } finally {
    assert.equal((await call(N + '/members/' + qualityId, admin, 'PATCH', { role: 'quality', active: true })).status, 200);
  }

  // A supervisor with nobody reporting to them and no managed campaigns has an empty team: whatever sections the plan
  // includes, they hold nothing from the rest of the workspace.
  const supervised = (await call('/tenants/' + beacon.id + '/analytics', jordan)).data as View;
  assert.equal(supervised.level, 'team');
  assert.deepEqual(supervised.scope, { campaigns: 0, people: 0 });
  assert.ok(supervised.calls === null || supervised.calls.totals.calls === 0);
  assert.ok(supervised.quality === null || supervised.quality.scorecards === 0);
  assert.ok(supervised.campaigns === null || supervised.campaigns.length === 0);
  assert.ok(supervised.people === null || supervised.people.length === 0);
});

test('command center chats are saved per person and workspace', async () => {
  const manager = await signIn('ns-manager');
  const agent = await signIn('ns-agent');
  const jordan = await signIn('jordan');
  const [northstar] = (await call('/me/tenants', manager)).data;
  const N = '/tenants/' + northstar.id;

  const first = await call(N + '/assistant', manager, 'POST', { messages: [{ role: 'user', content: 'Give me a   briefing.' }] });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.match(first.data.chatId, /^[0-9a-f-]{36}$/);
  const chat = first.data.chatId;
  const follow = await call(N + '/assistant', manager, 'POST', { chatId: chat, messages: [
    { role: 'user', content: 'Give me a briefing.' }, { role: 'assistant', content: first.data.reply }, { role: 'user', content: 'And the calls?' }] });
  assert.equal(follow.status, 200, JSON.stringify(follow.data));
  assert.equal(follow.data.chatId, chat);

  const list = (await call(N + '/assistant/chats', manager)).data;
  assert.equal(list[0].id, chat);
  assert.equal(list[0].title, 'Give me a briefing.');
  assert.equal(list[0].turns, 4);
  const saved = (await call(N + '/assistant/chats/' + chat, manager)).data;
  assert.deepEqual(saved.turns.map((turn: { role: string }) => turn.role), ['user', 'assistant', 'user', 'assistant']);
  assert.equal(saved.turns[2].content, 'And the calls?');
  assert.ok(Array.isArray(saved.turns[1].sources));

  // Someone else's chat stays theirs: other members, other workspaces and signed-out callers get nothing.
  assert.equal((await call(N + '/assistant/chats/' + chat, agent)).status, 404);
  assert.ok(!(await call(N + '/assistant/chats', agent)).data.some((item: { id: string }) => item.id === chat));
  assert.equal((await call(N + '/assistant/chats/' + chat, agent, 'DELETE')).status, 404);
  assert.equal((await call(N + '/assistant', agent, 'POST', { chatId: chat, messages: [{ role: 'user', content: 'Hi' }] })).status, 404);
  assert.equal((await call(N + '/assistant/chats', jordan)).status, 404);
  assert.equal((await call(N + '/assistant/chats', '')).status, 401);
  assert.equal((await call(N + '/assistant/chats/not-a-chat', manager)).status, 400);

  assert.equal((await call(N + '/assistant/chats/' + chat, manager, 'DELETE')).status, 200);
  assert.equal((await call(N + '/assistant/chats/' + chat, manager)).status, 404);
});

test('command center assistant follows the caller’s role, plan and workspace', async () => {
  const manager = await signIn('ns-manager');
  const agent = await signIn('ns-agent');
  const jordan = await signIn('jordan');
  const [northstar] = (await call('/me/tenants', manager)).data;
  const N = '/tenants/' + northstar.id;
  await setAgents(northstar.id, await signIn('ns-admin'), () => false);
  const ask = (cookie: string, messages: unknown, path = N) => call(path + '/assistant', cookie, 'POST', { messages });
  const offered = async () => {
    const log = await (await fetch(process.env.MOCK_ANTHROPIC_URL + '/log')).json();
    return log.at(-2).tools.map((tool: { name: string }) => tool.name).sort();
  };

  const status = (await call(N + '/assistant', manager)).data;
  assert.equal(status.available, true);
  assert.deepEqual((await call(N + '/assistant', agent)).data.sources, ['Workload', 'Conversations', 'Call dashboard', 'Campaigns', 'Quality']);

  const answer = await ask(manager, [{ role: 'user', content: 'Give me a briefing.' }]);
  assert.equal(answer.status, 200, JSON.stringify(answer.data));
  assert.match(answer.data.reply, /Checked 9 sources/);
  assert.ok(answer.data.sources.includes('Team performance'));
  assert.deepEqual(await offered(), ['call_floor', 'list_campaigns', 'list_contacts', 'list_conversations', 'list_leads',
    'list_prospect_lists', 'quality_scorecards', 'team_performance', 'workload_overview']);
  // Tool results sent to the model leave out contact details and internal ids.
  const log = await (await fetch(process.env.MOCK_ANTHROPIC_URL + '/log')).json();
  const sent = JSON.stringify(log.at(-1).messages.at(-1).content);
  assert.ok(!/\\"(phone|email|id)\\":/.test(sent), sent.slice(0, 400));
  assert.ok(sent.length > 100);

  // An agent is offered only what an agent can open, and the system prompt names the role.
  assert.equal((await ask(agent, [{ role: 'user', content: 'How is the team doing?' }])).status, 200);
  assert.deepEqual(await offered(), ['call_floor', 'list_campaigns', 'list_conversations', 'quality_scorecards', 'workload_overview']);
  const lastLog = await (await fetch(process.env.MOCK_ANTHROPIC_URL + '/log')).json();
  assert.match(JSON.stringify(lastLog.at(-1).system), /role \\"agent\\"/);

  // The header's Assistant button sends the page being viewed: it reaches the model in the per-question part of the
  // prompt, as data, with emails and phone numbers removed.
  const viewing = await call(N + '/assistant', manager, 'POST', { messages: [{ role: 'user', content: 'What does this page show?' }],
    page: { path: `/workspaces/${northstar.id}/campaigns/billing-hotline`, title: 'Billing hotline',
      text: 'Inbound · Billing line\nManaged by Nate Mercer\nCallback: +1 (555) 010-2400, nate@example.com' } });
  assert.equal(viewing.status, 200, JSON.stringify(viewing.data));
  const pageSystem = JSON.stringify((await (await fetch(process.env.MOCK_ANTHROPIC_URL + '/log')).json()).at(-1).system);
  assert.match(pageSystem, /looking at this page of the dashboard while they ask: \\"Billing hotline\\" \(\/campaigns\/billing-hotline\)/);
  assert.match(pageSystem, /Managed by Nate Mercer/);
  assert.ok(!pageSystem.includes('nate@example.com') && !pageSystem.includes('010-2400'), 'contact details are removed');
  assert.match(pageSystem, /\[email\]/);

  // Other workspaces, bad histories and signed-out callers are refused before Claude is called.
  const before = (await (await fetch(process.env.MOCK_ANTHROPIC_URL + '/log')).json()).length;
  assert.equal((await ask(jordan, [{ role: 'user', content: 'Hi' }])).status, 404);
  assert.equal((await call(N + '/assistant', '', 'POST', { messages: [{ role: 'user', content: 'Hi' }] })).status, 401);
  assert.equal((await ask(manager, [{ role: 'assistant', content: 'Hi' }])).status, 400);
  assert.equal((await ask(manager, [{ role: 'user', content: 'x'.repeat(4001) }])).status, 400);
  // A page outside this workspace is refused.
  assert.equal((await call(N + '/assistant', manager, 'POST', { messages: [{ role: 'user', content: 'Hi' }], page: { path: '/workspaces/other/overview' } })).status, 400);
  assert.equal((await ask(manager, Array.from({ length: 21 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: 'Hi' })))).status, 400);
  assert.equal((await call(N + '/assistant', manager, 'POST', { messages: [{ role: 'user', content: 'Hi' }] }, false)).status, 403);
  assert.equal((await (await fetch(process.env.MOCK_ANTHROPIC_URL + '/log')).json()).length, before);
});

test('tenant admins choose the assistant provider, and keys stay encrypted and write-only', async () => {
  const admin = await signIn('ns-admin');
  const manager = await signIn('ns-manager');
  const agent = await signIn('ns-agent');
  const beaconAdmin = await signIn('beacon-admin');
  const northstar = (await call('/me/tenants', admin)).data.find((item: { displayName: string }) => item.displayName.startsWith('Northstar'));
  const beacon = (await call('/me/tenants', beaconAdmin)).data.find((item: { displayName: string }) => item.displayName === 'Beacon CX');
  const N = '/tenants/' + northstar.id;
  const B = '/tenants/' + beacon.id;
  const mockLog = async () => (await (await fetch(process.env.MOCK_ANTHROPIC_URL + '/log')).json()) as Record<string, unknown>[];
  const ask = (cookie: string, path = N) => call(path + '/assistant', cookie, 'POST', { messages: [{ role: 'user', content: 'Briefing please.' }] });

  // Only a workspace's own admins see or change its integrations.
  assert.ok((await call(N + '/context', admin)).data.permissions.includes('settings'));
  assert.ok(!(await call(N + '/context', manager)).data.permissions.includes('settings'));
  assert.equal((await call(N + '/integrations', manager)).status, 403);
  assert.equal((await call(N + '/integrations', beaconAdmin)).status, 404);
  assert.equal((await call(N + '/integrations/openai', manager, 'PUT', { model: 'gpt-test', apiKey: 'test-key' })).status, 403);
  assert.equal((await call(N + '/integrations/openai', admin, 'PUT', { model: 'gpt-test', apiKey: 'test-key' }, false)).status, 403);
  const initial = await call(N + '/integrations', admin);
  assert.equal(initial.status, 200, JSON.stringify(initial.data));
  assert.equal(initial.data.active, 'platform');
  assert.equal(initial.data.secretStorage, true);
  assert.deepEqual(initial.data.providers.map((item: { provider: string }) => item.provider), ['anthropic', 'openai', 'google', 'azure-openai', 'ollama']);

  // Validation happens on the server.
  assert.equal((await call(N + '/integrations/openai', admin, 'PUT', { model: 'gpt-test' })).data.code, 'api_key_required');
  assert.equal((await call(N + '/integrations/anthropic', admin, 'PUT', { model: 'gpt-test', apiKey: 'test-key' })).data.code, 'invalid_model');
  assert.equal((await call(N + '/integrations/ollama', admin, 'PUT', { model: 'llama', endpoint: 'ftp://example.com' })).data.code, 'endpoint_https_required');
  assert.equal((await call(N + '/integrations/openai', admin, 'PUT', { model: 'gpt-test', apiKey: 'has space' })).data.code, 'invalid_api_key');
  assert.equal((await call(N + '/integrations/nope', admin, 'PUT', { model: 'x' })).status, 404);
  assert.equal((await call(N + '/integrations/assistant', admin, 'PUT', { provider: 'google' })).data.code, 'integration_not_configured');

  // A saved key never comes back; only its last four characters do.
  const saved = await call(N + '/integrations/openai', admin, 'PUT', { model: 'gpt-test', apiKey: 'test-key' });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const openai = saved.data.providers.find((item: { provider: string }) => item.provider === 'openai');
  assert.deepEqual([openai.configured, openai.hasKey, openai.keyHint, openai.active], [true, true, '-key', false]);
  assert.ok(!JSON.stringify(saved.data).includes('test-key'));
  assert.ok(!JSON.stringify((await call(N + '/integrations', admin)).data).includes('test-key'));
  // Saving again without a key keeps the stored one.
  assert.equal((await call(N + '/integrations/openai', admin, 'PUT', { model: 'gpt-test' })).status, 200);

  // The connection test uses the saved settings and reports why it failed, without details.
  assert.deepEqual((await call(N + '/integrations/openai/test', admin, 'POST', {})).data, { ok: true, problem: null });
  assert.equal((await call(N + '/integrations/openai/test', manager, 'POST', {})).status, 403);
  assert.equal((await call(N + '/integrations/google/test', admin, 'POST', {})).status, 404);

  // Choosing a provider switches this workspace only.
  assert.equal((await call(N + '/integrations/assistant', admin, 'PUT', { provider: 'openai' })).data.active, 'openai');
  assert.deepEqual((await call(N + '/assistant', agent)).data.provider, { label: 'OpenAI', model: 'gpt-test', source: 'workspace' });
  const answer = await ask(manager);
  assert.equal(answer.status, 200, JSON.stringify(answer.data));
  assert.match(answer.data.reply, /Checked 9 sources/);
  // Execution details for the gray line under the answer: model, tokens and finish time, saved with the turn.
  assert.equal(answer.data.model, 'gpt-test');
  assert.ok(typeof answer.data.usage?.input === 'number' && typeof answer.data.usage?.output === 'number' && answer.data.usage.agents === 0, JSON.stringify(answer.data.usage));
  assert.ok(Number.isFinite(Date.parse(answer.data.at)) && typeof answer.data.seconds === 'number');
  if (answer.data.chatId) {
    const savedTurn = (await call(N + '/assistant/chats/' + answer.data.chatId, manager)).data.turns.at(-1);
    assert.deepEqual([savedTurn.model, savedTurn.at], ['gpt-test', answer.data.at]);
  }
  let last = (await mockLog()).at(-1)!;
  assert.deepEqual([last.format, last.model, last.keyed], ['openai', 'gpt-test', true]);
  assert.ok(!/\\"(phone|email|id)\\":/.test(JSON.stringify(last.messages)));
  // The message box offers the workspace's connected models; a pick is checked on the server, never trusted.
  const offeredStatus = (await call(N + '/assistant', agent)).data;
  assert.ok(offeredStatus.models.some((item: { provider: string; model: string }) => item.provider === 'openai' && item.model === 'gpt-test'));
  assert.equal(offeredStatus.dictation, true, 'a connected OpenAI key turns on dictation');
  const picked = await call(N + '/assistant', manager, 'POST', { messages: [{ role: 'user', content: 'Briefing please.' }], model: { provider: 'openai', model: 'gpt-test' } });
  assert.equal(picked.status, 200, JSON.stringify(picked.data));
  assert.equal((await mockLog()).at(-1)!.model, 'gpt-test');
  assert.equal((await call(N + '/assistant', manager, 'POST', { messages: [{ role: 'user', content: 'Hi' }], model: { provider: 'anthropic', model: 'claude-opus-5-5' } })).data.code, 'model_not_available');
  assert.equal((await call(N + '/assistant', manager, 'POST', { messages: [{ role: 'user', content: 'Hi' }], model: 'gpt-test' })).data.code, 'invalid_model_choice');
  // Dictation: the recording goes as the raw body to the workspace's OpenAI transcription endpoint; text comes back.
  const dictate = (cookie: string, type = 'audio/webm', path = N) => fetch(origin + '/api' + path + '/assistant/transcribe', { method: 'POST',
    headers: { cookie, origin, 'x-dashboard-action': '1', 'content-type': type }, body: Buffer.from('not really audio') });
  const dictated = await dictate(manager);
  assert.equal(dictated.status, 200);
  assert.deepEqual(await dictated.json(), { text: 'Show me the queue.' });
  assert.deepEqual((await mockLog()).at(-1), { format: 'transcription', model: 'gpt-4o-mini-transcribe', file: 'speech.webm', keyed: true });
  assert.equal((await dictate(manager, 'text/plain')).status, 415);
  assert.equal((await dictate(manager, 'audio/webm', B)).status, 404, 'a workspace the person is not in is not found');
  assert.equal((await dictate(beaconAdmin, 'audio/webm', B)).status, 409, 'without an OpenAI connection there is no dictation');
  assert.equal((await call(B + '/assistant', beaconAdmin)).data.dictation, false);
  assert.equal((await ask(beaconAdmin, B)).status, 200);
  last = (await mockLog()).at(-1)!;
  assert.equal(last.format, undefined);
  assert.equal(last.model, 'claude-opus-5-5');

  // A rejected key or a missing model is reported to admins and stops the assistant cleanly.
  await call(N + '/integrations/openai', admin, 'PUT', { model: 'gpt-test', apiKey: 'wrong-key' });
  assert.deepEqual((await call(N + '/integrations/openai/test', admin, 'POST', {})).data, { ok: false, problem: 'auth' });
  assert.equal((await ask(manager)).data.code, 'assistant_misconfigured');
  await call(N + '/integrations/google', admin, 'PUT', { model: 'missing-model', apiKey: 'test-key' });
  assert.deepEqual((await call(N + '/integrations/google/test', admin, 'POST', {})).data, { ok: false, problem: 'model' });
  // A model the provider does not offer is reported as such, not as a key problem.
  const missing = await call(N + '/assistant', manager, 'POST', { messages: [{ role: 'user', content: 'Hi' }], model: { provider: 'google', model: 'missing-model' } });
  assert.deepEqual([missing.status, missing.data.code], [503, 'assistant_model_unavailable']);

  // Ollama runs without a key on a self-hosted server.
  const ollama = await call(N + '/integrations/ollama', admin, 'PUT', { model: 'llama-test', endpoint: process.env.MOCK_ANTHROPIC_URL + '/v1/' });
  assert.equal(ollama.status, 200, JSON.stringify(ollama.data));
  assert.equal(ollama.data.providers.find((item: { provider: string }) => item.provider === 'ollama').endpoint, process.env.MOCK_ANTHROPIC_URL);
  await call(N + '/integrations/assistant', admin, 'PUT', { provider: 'ollama' });
  assert.equal((await ask(agent)).status, 200);
  last = (await mockLog()).at(-1)!;
  assert.deepEqual([last.format, last.model, last.keyed], ['openai', 'llama-test', false]);

  // One Ollama connection, many models: the admin lists what the server offers and keeps any number of them; the
  // message box offers each, and a pick runs on that model. Names are checked; a fixed-list provider takes none.
  const listed = await call(N + '/integrations/ollama/models', admin);
  assert.deepEqual(listed.data, { models: ['gpt-oss:120b-cloud', 'llama3.2:latest', 'qwen3:8b'], problem: null });
  assert.equal((await call(N + '/integrations/ollama/models', manager)).status, 403);
  assert.equal((await call(N + '/integrations/openai/models', admin)).status, 404);
  const many = await call(N + '/integrations/ollama', admin, 'PUT', { model: 'llama-test', endpoint: process.env.MOCK_ANTHROPIC_URL, models: ['qwen3:8b', 'gpt-oss:120b-cloud', 'qwen3:8b', 'llama-test'] });
  assert.equal(many.status, 200, JSON.stringify(many.data));
  assert.deepEqual(many.data.providers.find((item: { provider: string }) => item.provider === 'ollama').extraModels, ['qwen3:8b', 'gpt-oss:120b-cloud']);
  assert.equal((await call(N + '/integrations/ollama', admin, 'PUT', { model: 'llama-test', endpoint: process.env.MOCK_ANTHROPIC_URL, models: ['bad name!'] })).data.code, 'invalid_model');
  assert.equal((await call(N + '/integrations/ollama', admin, 'PUT', { model: 'llama-test', endpoint: process.env.MOCK_ANTHROPIC_URL, models: Array.from({ length: 101 }, (_, i) => 'm' + i) })).data.code, 'invalid_models');
  assert.equal((await call(N + '/integrations/anthropic', admin, 'PUT', { model: 'claude-opus-5-5', models: ['claude-x'] })).data.code, 'invalid_models');
  // Saving without `models` keeps the list.
  const kept = await call(N + '/integrations/ollama', admin, 'PUT', { model: 'llama-test', endpoint: process.env.MOCK_ANTHROPIC_URL });
  assert.equal(kept.data.providers.find((item: { provider: string }) => item.provider === 'ollama').extraModels.length, 2);
  const offered = (await call(N + '/assistant', agent)).data.models.filter((item: { provider: string }) => item.provider === 'ollama').map((item: { model: string }) => item.model);
  assert.deepEqual(offered, ['llama-test', 'qwen3:8b', 'gpt-oss:120b-cloud']);
  const onExtra = await call(N + '/assistant', manager, 'POST', { messages: [{ role: 'user', content: 'Briefing please.' }], model: { provider: 'ollama', model: 'gpt-oss:120b-cloud' } });
  assert.equal(onExtra.status, 200, JSON.stringify(onExtra.data));
  assert.equal((await mockLog()).at(-1)!.model, 'gpt-oss:120b-cloud');
  assert.equal((await call(N + '/assistant', manager, 'POST', { messages: [{ role: 'user', content: 'Hi' }], model: { provider: 'ollama', model: 'not-added' } })).data.code, 'model_not_available');

  // Removing the active provider falls back to the platform default.
  assert.equal((await call(N + '/integrations/ollama', admin, 'DELETE', {})).data.active, 'platform');
  for (const provider of ['openai', 'google']) assert.equal((await call(N + '/integrations/' + provider, admin, 'DELETE', {})).status, 200);
  assert.equal((await call(N + '/integrations/openai', admin, 'DELETE', {})).status, 404);
  assert.equal((await call(N + '/assistant', agent)).data.provider.source, 'platform');
});

test('contact enrichment: providers, field review, integrity and isolation', async () => {
  const manager = await signIn('ns-manager');
  const admin = await signIn('ns-admin');
  const quality = await signIn('ns-quality');
  const jordan = await signIn('jordan');
  const atlasAdmin = await signIn('atlas-admin');
  const [northstar] = (await call('/me/tenants', manager)).data;
  const N = '/tenants/' + northstar.id;
  type Field = { field: string; current: string | null; proposed: string; confidence: number };
  type Run = { id: string; mode: string; people: number; matched: number; label: string; contacts: { id: string; name: string; fields: Field[] }[] };

  // Sources: CRM managers pick; only admins configure; no key ever comes back.
  const listed = await call(N + '/enrichment/sources', manager);
  assert.equal(listed.status, 200, JSON.stringify(listed.data));
  assert.equal(listed.data.canEnrich, true);
  assert.equal(listed.data.canConfigure, false);
  assert.deepEqual(listed.data.sources.map((item: { provider: string; mode: string; enabled: boolean }) => [item.provider, item.mode, item.enabled]),
    [['data_hub', 'native', true], ['apollo', 'sandbox', true]]);
  assert.equal((await call(N + '/enrichment/sources', quality)).status, 403);
  assert.equal((await call(N + '/enrichment/sources', jordan)).status, 404);
  assert.equal((await call(N + '/enrichment/sources', atlasAdmin)).status, 404);

  const book = (await call(N + '/contacts', manager)).data.people as { id: string; slug: string; name: string; company: string | null; title: string | null; email: string | null }[];
  const picked = book.filter((item) => item.company).slice(0, 12);
  const ids = picked.map((item) => item.id);
  assert.equal((await call(N + '/enrichment/runs', quality, 'POST', { provider: 'data_hub', personIds: ids })).status, 403);
  assert.equal((await call(N + '/enrichment/runs', jordan, 'POST', { provider: 'data_hub', personIds: ids })).status, 404);
  assert.equal((await call(N + '/enrichment/runs', manager, 'POST', { provider: 'data_hub', personIds: ids }, false)).status, 403);
  assert.equal((await call(N + '/enrichment/runs', manager, 'POST', { provider: 'clearbit', personIds: ids })).status, 400);
  assert.equal((await call(N + '/enrichment/runs', manager, 'POST', { provider: 'data_hub', personIds: [] })).status, 400);
  assert.equal((await call(N + '/enrichment/runs', manager, 'POST', { provider: 'data_hub', personIds: [randomUUID()] })).status, 400);

  // Data Hub preview: only values that differ, with what the contact has now.
  const preview = await call(N + '/enrichment/runs', manager, 'POST', { provider: 'data_hub', personIds: ids });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  const run = preview.data as Run;
  assert.equal(run.mode, 'native');
  assert.equal(run.people, ids.length);
  assert.ok(run.matched > 0 && run.matched < ids.length, `matched ${run.matched}`);
  const proposals = run.contacts.flatMap((contact) => contact.fields.map((field) => ({ person: contact.id, ...field })));
  assert.ok(proposals.every((item) => item.proposed !== item.current));
  assert.ok(proposals.some((item) => item.current === null), 'some fields fill empty values');
  const replace = proposals.find((item) => item.current !== null && ['title', 'email', 'company'].includes(item.field));
  assert.ok(replace, 'some fields would replace existing values');
  // Someone edits a contact after the preview: that field is skipped, never overwritten.
  const editKey = replace.field === 'title' ? 'title' : replace.field;
  const edited = replace.field === 'email' ? 'edited.after.preview@example.com' : 'Edited after preview';
  assert.equal((await call(N + '/contacts/' + replace.person, manager, 'PATCH', { [editKey]: edited })).status, 200);
  const fills = proposals.filter((item) => item.current === null);
  const accept = [...fills, replace].map((item) => ({ personId: item.person, field: item.field }));
  assert.equal((await call(N + '/enrichment/runs/' + run.id + '/apply', manager, 'POST', { accept: [{ personId: ids[0], field: 'phone' }] })).status, 400);
  assert.equal((await call(N + '/enrichment/runs/' + run.id + '/apply', manager, 'POST', { accept: [{ personId: randomUUID(), field: 'title' }] })).status, 400);
  assert.equal((await call(N + '/enrichment/runs/' + run.id + '/apply', admin, 'POST', { accept })).status, 404, 'only the requester applies a preview');
  assert.equal((await call(N + '/enrichment/runs/' + run.id + '/apply', quality, 'POST', { accept })).status, 403);
  const applied = await call(N + '/enrichment/runs/' + run.id + '/apply', manager, 'POST', { accept });
  assert.equal(applied.status, 200, JSON.stringify(applied.data));
  assert.equal(applied.data.applied, fills.length);
  assert.equal(applied.data.stale, 1);
  assert.equal(applied.data.kept, proposals.length - fills.length - 1);
  assert.equal((await call(N + '/enrichment/runs/' + run.id + '/apply', manager, 'POST', { accept })).status, 409);
  const changed = book.find((item) => item.id === replace.person)!;
  const profile = (await call(N + '/contacts/' + changed.slug, manager)).data;
  assert.equal(profile.person[editKey], edited, 'the later edit stands');
  const filled = fills.find((item) => item.person === fills[0].person)!;
  const filledProfile = (await call(N + '/contacts/' + book.find((item) => item.id === filled.person)!.slug, manager)).data;
  assert.ok(filledProfile.person.enrichedAt);
  // An applied industry is stored in the workspace list's spelling, and joins the list when it was not on it.
  const industryFill = fills.find((item) => item.field === 'industry');
  if (industryFill) {
    // Industry, size and website land on the contact's primary company.
    const industryProfile = (await call(N + '/contacts/' + book.find((item) => item.id === industryFill.person)!.slug, manager)).data;
    const primary = industryProfile.companies.find((item: { primary: boolean }) => item.primary);
    assert.equal(primary.industry.toLowerCase(), industryFill.proposed.toLowerCase());
    const enrichedCompany = (await call(N + '/companies/' + primary.slug, manager)).data;
    assert.ok(enrichedCompany.industries.includes(primary.industry), 'applied industries are on the list');
    assert.ok((await call(N + '/companies/' + primary.id + '/history', manager)).data.changes.some((item: { field: string }) => item.field === 'industry'));
  }
  assert.ok(filledProfile.enrichment.some((item: { field: string; to: string; source: string; by: string; from: string | null }) =>
    item.field === filled.field && item.to === filled.proposed && item.source === 'Data Hub' && item.by === named['ns-manager'] && item.from === null));

  // Apollo sandbox: sample data, no request leaves the platform.
  const sandbox = (await call(N + '/enrichment/runs', manager, 'POST', { provider: 'apollo', personIds: ids })).data as Run;
  assert.equal(sandbox.mode, 'sandbox');
  assert.equal((await (await fetch(process.env.MOCK_ANTHROPIC_URL + '/apollo-log')).json()).length, 0);

  // Configuration: admins only; live mode needs a key; the key is write-only.
  assert.equal((await call(N + '/enrichment/sources/apollo', manager, 'PUT', { mode: 'live' })).status, 403);
  assert.equal((await call(N + '/enrichment/sources/data_hub', admin, 'PUT', { enabled: false })).status, 400);
  assert.equal((await call(N + '/enrichment/sources/clearbit', admin, 'PUT', { enabled: true })).status, 404);
  assert.equal((await call(N + '/enrichment/sources/apollo', admin, 'PUT', { mode: 'live' })).status, 409);
  assert.equal((await call(N + '/enrichment/sources/apollo', admin, 'PUT', { apiKey: 'short' })).status, 400);
  const live = await call(N + '/enrichment/sources/apollo', admin, 'PUT', { apiKey: 'apollo-test-key', mode: 'live' });
  assert.equal(live.status, 200, JSON.stringify(live.data));
  assert.deepEqual([live.data.mode, live.data.hasKey, live.data.keyHint], ['live', true, '-key']);
  const configured = await call(N + '/enrichment/sources', admin);
  assert.equal(configured.data.canConfigure, true);
  assert.ok(!JSON.stringify(configured.data).includes('apollo-test-key'));
  const liveRun = await call(N + '/enrichment/runs', manager, 'POST', { provider: 'apollo', personIds: ids });
  assert.equal(liveRun.status, 200, JSON.stringify(liveRun.data));
  assert.equal(liveRun.data.mode, 'live');
  const sent = await (await fetch(process.env.MOCK_ANTHROPIC_URL + '/apollo-log')).json();
  assert.equal(sent.length, 2, 'twelve people go in two batches of up to ten');
  assert.ok(!/phone|555/.test(JSON.stringify(sent)), 'phone numbers are never sent');
  const liveFields = (liveRun.data as Run).contacts.flatMap((contact) => contact.fields);
  assert.ok(liveFields.some((item) => item.field === 'linkedin_url' && item.proposed.startsWith('https://')));
  assert.ok(liveFields.some((item) => item.field === 'company_size' && item.proposed === '201-1000'));
  assert.ok(!liveFields.some((item) => item.field === 'email'), 'locked provider emails are dropped');
  assert.equal((await call(N + '/enrichment/sources/apollo', admin, 'PUT', { apiKey: 'wrong-key-123' })).status, 200);
  assert.equal((await call(N + '/enrichment/runs', manager, 'POST', { provider: 'apollo', personIds: ids })).status, 409);
  const cleared = (await call(N + '/enrichment/sources/apollo', admin, 'PUT', { apiKey: '' })).data;
  assert.deepEqual([cleared.mode, cleared.hasKey, cleared.keyHint], ['sandbox', false, null]);
  assert.equal((await call(N + '/enrichment/sources/apollo', admin, 'PUT', { enabled: false })).data.enabled, false);
  assert.equal((await call(N + '/enrichment/runs', manager, 'POST', { provider: 'apollo', personIds: ids })).status, 409);
  assert.equal((await call(N + '/enrichment/sources/apollo', admin, 'PUT', { enabled: true })).status, 200);
});

// Live updates (server/realtime.ts). The check runs the app with a test Ably key and a stand-in for Ably's REST API.
const mock = process.env.MOCK_ANTHROPIC_URL ?? 'http://127.0.0.1:4181';
type Published = { url: string; body: { channels: string[]; messages: { name: string; data: string; encoding: string }[] }[] };
async function published(match: (channel: string, name: string, data: any) => boolean) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const log = await (await fetch(mock + '/ably-log')).json() as Published[];
    // Newest first: earlier tests publish to the same channels.
    for (const entry of log.filter((item) => item.url === '/ably/messages').reverse()) {
      for (const spec of [...entry.body].reverse()) for (const message of [...spec.messages].reverse()) {
        const data = JSON.parse(message.data);
        if (spec.channels.some((channel) => match(channel, message.name, data))) return data;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return undefined;
}

test('live updates: scoped tokens, post-commit publishing and notifications', async () => {
  const Ably = (await import('ably')).default;
  const manager = await signIn('ns-manager');
  const agent = await signIn('ns-agent');
  const quality = await signIn('ns-quality');
  const atlasOnly = await signIn('atlas-agent');
  const [northstar] = (await call('/me/tenants', manager)).data;
  const N = '/tenants/' + northstar.id;
  const managerId = (await call('/me', manager)).data.id;
  const agentId = (await call('/me', agent)).data.id;

  // A token names only this member's channels in this workspace, and Ably's own SDK signs it the same way.
  const access = (await call(N + '/realtime', manager)).data;
  assert.equal(access.enabled, true);
  const granted = JSON.parse(access.tokenRequest.capability);
  assert.deepEqual(Object.keys(granted).sort(), [`t:${northstar.id}:all`, `t:${northstar.id}:floor`, `t:${northstar.id}:online`, `t:${northstar.id}:u:${managerId}`].sort());
  // Everything is subscribe-only except the online channel, where members also announce their own presence.
  assert.deepEqual(granted[`t:${northstar.id}:online`], ['presence', 'subscribe']);
  assert.ok(Object.entries(granted).every(([name, ops]) => name.endsWith(':online') || JSON.stringify(ops) === '["subscribe"]'));
  assert.equal(access.tokenRequest.clientId, managerId);
  assert.ok(!JSON.stringify(access).includes('check-secret'));
  const sdk = await new Ably.Rest({ key: 'appid.keyid:check-secret' }).auth.createTokenRequest({
    clientId: managerId, capability: access.tokenRequest.capability, ttl: access.tokenRequest.ttl,
    timestamp: access.tokenRequest.timestamp, nonce: access.tokenRequest.nonce });
  assert.equal(sdk.capability, access.tokenRequest.capability);
  assert.equal(sdk.mac, access.tokenRequest.mac);
  assert.equal(access.tokenRequest.keyName, 'appid.keyid');
  // Agents see only their own calls, so they get their floor on their own channel, not the whole floor.
  const agentAccess = JSON.parse((await call(N + '/realtime', agent)).data.tokenRequest.capability);
  assert.ok(!(`t:${northstar.id}:floor` in agentAccess));
  assert.ok(`t:${northstar.id}:u:${agentId}` in agentAccess);
  assert.equal((await call(N + '/realtime', atlasOnly)).status, 404);
  assert.equal((await call(N + '/realtime')).status, 401);

  // A change publishes the new floor after it commits: the whole floor, and the agent's own view to them.
  assert.equal((await call(N + '/calls/state', agent, 'PUT', { state: 'training' })).status, 200);
  const whole = await published((channel, name, data) => channel === `t:${northstar.id}:floor` && name === 'floor'
    && data.agents?.some((item: { id: string; state: string }) => item.id === agentId && item.state === 'training'));
  assert.ok(whole?.calls, 'whole floor published');
  assert.ok(whole.calls.every((item: Record<string, unknown>) => 'lineId' in item && !('humanId' in item)));
  const own = await published((channel, name, data) => channel === `t:${northstar.id}:u:${agentId}` && name === 'floor' && data.me?.state === 'training');
  assert.ok(own, 'agent floor published');
  assert.ok(own.calls.every((item: { agentId: string }) => item.agentId === agentId));
  assert.equal((await call(N + '/calls/state', agent, 'PUT', { state: 'available' })).status, 200);
  assert.ok(await published((channel, name, data) => channel === `t:${northstar.id}:u:${agentId}` && name === 'floor' && data.me?.state === 'available'));

  // A rejected write publishes nothing.
  const floors = async () => ((await (await fetch(mock + '/ably-log')).json()) as Published[])
    .flatMap((entry) => entry.url === '/ably/messages' ? entry.body : []).filter((spec) => spec.messages.some((item) => item.name === 'floor')).length;
  // Let publishes from earlier writes (they go out after the response) finish first.
  let before = await floors();
  for (let attempt = 0; attempt < 10; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const now = await floors();
    if (now === before) break;
    before = now;
  }
  assert.equal((await call(N + '/calls/state', manager, 'PUT', { state: 'available' })).status, 403);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(await floors(), before);

  // Notifications: assigning a conversation tells the assignee, live and in their list; nobody else sees it.
  const conversation = (await call(N + '/conversations', manager)).data.find((item: { assignedUserId: string | null }) => item.assignedUserId !== agentId);
  const start = (await call(N + '/notifications', agent)).data;
  assert.equal((await call(N + '/conversations/' + conversation.id, manager, 'PATCH', { assignedUserId: agentId })).status, 200);
  const pushed = await published((channel, name, data) => channel === `t:${northstar.id}:u:${agentId}` && name === 'notification' && data.kind === 'conversation_assigned');
  assert.equal(pushed?.link, `/workspaces/${northstar.id}/conversations`);
  assert.ok(await published((channel, name) => channel === `t:${northstar.id}:all` && name === 'conversations'));
  const inbox = (await call(N + '/notifications', agent)).data;
  assert.equal(inbox.unread, start.unread + 1);
  assert.equal(inbox.items[0].id, pushed.id);
  assert.ok(!(await call(N + '/notifications', quality)).data.items.some((item: { id: string }) => item.id === pushed.id));
  assert.equal((await call(N + '/notifications', atlasOnly)).status, 404);
  // Marking read: someone else's id changes nothing; the owner's does.
  assert.equal((await call(N + '/notifications/read', quality, 'POST', { ids: [pushed.id] })).status, 200);
  assert.equal((await call(N + '/notifications', agent)).data.unread, start.unread + 1);
  assert.equal((await call(N + '/notifications/read', agent, 'POST', { ids: ['nope'] })).status, 400);
  assert.equal((await call(N + '/notifications/read', agent, 'POST', { ids: [pushed.id] })).data.unread, start.unread);
  assert.equal((await call(N + '/notifications/read', agent, 'POST', { all: true })).data.unread, 0);

  // Reports: the requester hears when theirs is ready, without polling.
  const report = await call(N + '/exports', manager, 'POST', { requestKey: randomUUID() });
  assert.equal(report.status, 200);
  const ready = await published((channel, name, data) => channel === `t:${northstar.id}:u:${managerId}` && name === 'notification' && data.kind === 'export_ready');
  assert.equal(ready?.link, `/workspaces/${northstar.id}/exports`);
  assert.equal((await call(N + '/exports', manager)).data.find((job: { id: string }) => job.id === report.data.id).status, 'ready');
});

test('command center attachments stay with their owner and reach the model; answers stream their activity', async () => {
  const quality = await signIn('ns-quality');
  const manager = await signIn('ns-manager');
  const atlasAdmin = await signIn('atlas-admin');
  const [northstar] = (await call('/me/tenants', quality)).data;
  const N = '/tenants/' + northstar.id;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const upload = async (cookie: string, body: Buffer | string, name: string, type = 'application/octet-stream', path = N) => {
    const res = await fetch(origin + '/api' + path + '/assistant/files', { method: 'POST', body,
      headers: { cookie, origin, 'x-dashboard-action': '1', 'content-type': type, 'x-file-name': encodeURIComponent(name) } });
    return { status: res.status, data: await res.json() };
  };

  // Types are decided from the bytes: a PNG named .txt is a PNG; SVG, HTML and unknown binaries are refused.
  const image = await upload(quality, png, 'C:\\fakepath\\screen "shot".txt', 'text/plain');
  assert.equal(image.status, 200, JSON.stringify(image.data));
  assert.equal(image.data.type, 'image/png');
  assert.equal(image.data.name, 'screen shot.txt');
  const notes = await upload(quality, 'queue,waiting\nBilling,4\n', 'queues.csv', 'text/csv');
  assert.equal(notes.data.type, 'text/csv');
  assert.equal((await upload(quality, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'x.svg', 'image/svg+xml')).data.code, 'file_type_not_allowed');
  assert.equal((await upload(quality, '<html><script>alert(1)</script></html>', 'page.html', 'text/html')).data.code, 'file_type_not_allowed');
  assert.equal((await upload(quality, Buffer.from([0x4d, 0x5a, 0x90, 0x00]), 'tool.txt')).data.code, 'file_type_not_allowed');
  assert.equal((await upload(quality, Buffer.alloc(4 * 1024 * 1024 + 1, 0x41), 'big.txt')).status, 413);
  assert.equal((await upload(quality, png, 'a.png', 'image/png', '/tenants/' + randomUUID())).status, 404);
  const noOrigin = await fetch(origin + '/api' + N + '/assistant/files', { method: 'POST', body: png, headers: { cookie: quality, 'content-type': 'image/png' } });
  assert.equal(noOrigin.status, 403);

  // Only the owner can fetch a file, and it is served so the browser cannot run it.
  const own = await fetch(origin + '/api' + N + '/assistant/files/' + image.data.id, { headers: { cookie: quality } });
  assert.equal(own.status, 200);
  assert.equal(own.headers.get('content-type'), 'image/png');
  assert.equal(own.headers.get('x-content-type-options'), 'nosniff');
  assert.match(own.headers.get('content-security-policy') ?? '', /sandbox/);
  assert.deepEqual(Buffer.from(await own.arrayBuffer()), png);
  const csv = await fetch(origin + '/api' + N + '/assistant/files/' + notes.data.id, { headers: { cookie: quality } });
  assert.match(csv.headers.get('content-disposition') ?? '', /^attachment;/);
  assert.equal((await call(N + '/assistant/files/' + image.data.id, manager)).status, 404);
  assert.equal((await call(N + '/assistant/files/' + image.data.id, atlasAdmin)).status, 404);
  assert.equal((await call(N + '/assistant/files/' + image.data.id, manager, 'DELETE')).status, 404);
  // Someone else's file id cannot be put on a question either.
  assert.equal((await call(N + '/assistant', manager, 'POST', { messages: [{ role: 'user', content: 'What is this?', files: [image.data.id] }] })).status, 404);
  assert.equal((await call(N + '/assistant', quality, 'POST', { messages: [{ role: 'user', content: 'Hi', files: ['nope'] }] })).status, 400);

  // Streamed answer: steps, the reasoning summary and the text arrive before the final event.
  const res = await fetch(origin + '/api' + N + '/assistant', { method: 'POST',
    headers: { cookie: quality, origin, 'x-dashboard-action': '1', 'content-type': 'application/json', accept: 'application/x-ndjson' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'What does this screenshot show?', files: [image.data.id, notes.data.id] }] }) });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /ndjson/);
  const events = (await res.text()).trim().split('\n').map((line) => JSON.parse(line));
  const done = events.at(-1);
  assert.equal(done.type, 'done', JSON.stringify(done));
  assert.ok(events.some((event) => event.type === 'thinking' && /read each source/.test(event.text)));
  assert.ok(events.findIndex((event) => event.type === 'text') < events.length - 1);
  const labels = done.activity.map((step: { label: string }) => step.label);
  assert.ok(labels.includes('Looking at screen shot.txt') && labels.includes('Looking at queues.csv'), labels.join(', '));
  assert.ok(labels.includes('Reading Quality'), labels.join(', '));
  assert.ok(done.activity.every((step: { status: string }) => step.status === 'done'));
  assert.match(done.thinking, /read each source/);
  assert.match(done.reply, /Attachments: an image, document queues\.csv/);
  const log = await (await fetch(process.env.MOCK_ANTHROPIC_URL + '/log')).json();
  const blocks = log.at(-1).messages[0].content;
  assert.equal(blocks[0].source.data, png.toString('base64'));
  assert.match(blocks[1].source.data, /Billing,4/);
  assert.equal(log.at(-1).thinking.display, 'summarized');

  // The chat keeps the attachments' names (not their bytes), the activity log and the reasoning.
  const saved = (await call(N + '/assistant/chats/' + done.chatId, quality)).data;
  assert.deepEqual(saved.turns[0].files.map((file: { name: string }) => file.name), ['screen shot.txt', 'queues.csv']);
  assert.ok(!JSON.stringify(saved).includes(png.toString('base64')));
  assert.equal(saved.turns[1].activity.length, done.activity.length);
  // A follow-up sends the earlier attachments again; deleting the chat deletes its files.
  const follow = await call(N + '/assistant', quality, 'POST', { chatId: done.chatId, messages: [
    { role: 'user', content: 'What does this screenshot show?', files: [image.data.id] }, { role: 'assistant', content: done.reply }, { role: 'user', content: 'And now?' }] });
  assert.equal(follow.status, 200, JSON.stringify(follow.data));
  assert.equal((await call(N + '/assistant/chats/' + done.chatId, quality, 'DELETE')).status, 200);
  assert.equal((await call(N + '/assistant/files/' + image.data.id, quality)).status, 404);
  // A file that was never sent can be removed by its owner.
  const spare = await upload(quality, png, 'spare.png');
  assert.equal((await call(N + '/assistant/files/' + spare.data.id, quality, 'DELETE')).status, 200);
});

test('assistants act only as the person who asked, within their role, plan and workspace', async () => {
  const admin = await signIn('ns-admin');
  const manager = await signIn('ns-manager');
  const agent = await signIn('ns-agent');
  const beaconAdmin = await signIn('beacon-admin');
  const northstar = (await call('/me/tenants', admin)).data.find((item: { displayName: string }) => item.displayName.startsWith('Northstar'));
  const N = '/tenants/' + northstar.id;
  const mockLog = async () => (await (await fetch(process.env.MOCK_ANTHROPIC_URL + '/log')).json()) as Record<string, any>[];
  // The Command Center answers on the platform default (Claude) for this test.
  await call(N + '/integrations/assistant', admin, 'PUT', { provider: 'platform' });
  await setAgents(northstar.id, admin, () => true);

  // Admins see and manage every agent; others see only the agents they may invoke, without instructions.
  const full = (await call(N + '/ai-agents', admin)).data;
  assert.equal(full.canManage, true);
  assert.deepEqual(full.agents.map((item: { slug: string }) => item.slug).sort(),
    ['campaign-analyst', 'customer-care-advisor', 'floor-monitor', 'hr-coordinator', 'inbound-agent-gatekeeper', 'lead-qualifier', 'operations-audit', 'outbound-caller', 'qa-reviewer']);
  assert.deepEqual(full.agents.map((item: { nickname: string }) => item.nickname).sort(), ['Ava', 'Cara', 'Hana', 'Leo', 'Max', 'Olivia', 'Oscar', 'Quinn', 'Sofia'], 'seeded with nicknames');
  assert.equal(full.catalog.length, 9);
  assert.ok(full.agents.every((item: { instructions?: string }) => typeof item.instructions === 'string'));
  const forAgent = (await call(N + '/ai-agents', agent)).data;
  assert.equal(forAgent.canManage, false);
  assert.ok(!forAgent.agents.some((item: { slug: string }) => item.slug === 'qa-reviewer'));
  assert.ok(forAgent.agents.every((item: { instructions?: string }) => item.instructions === undefined));
  // An agent's tools are cut down to the caller's: an agent-role member has no CRM, so no leads.
  assert.deepEqual(forAgent.agents.find((item: { slug: string }) => item.slug === 'campaign-analyst').yourTools, ['list_campaigns', 'call_floor']);
  assert.ok((await call(N + '/ai-agents', manager)).data.agents.some((item: { slug: string }) => item.slug === 'qa-reviewer'));
  assert.equal((await call(N + '/ai-agents', beaconAdmin)).status, 404);
  // Profiles by slug follow the same rules: admins see instructions and daily usage, others only agents they may use.
  const profile = (await call(N + '/ai-agents/campaign-analyst', admin)).data;
  assert.equal(profile.agent.name, 'Campaign analyst');
  assert.ok(Array.isArray(profile.daily) && typeof profile.agent.instructions === 'string');
  assert.deepEqual(profile.access, { use: true, edit: true, delete: true });
  const agentView = (await call(N + '/ai-agents/campaign-analyst', agent)).data;
  assert.equal(agentView.agent.instructions, undefined);
  assert.deepEqual(agentView.daily, []);
  assert.deepEqual(agentView.access, { use: true, edit: false, delete: false });
  assert.equal((await call(N + '/ai-agents/qa-reviewer', agent)).status, 404);
  assert.equal((await call(N + '/ai-agents/campaign-analyst', beaconAdmin)).status, 404);
  assert.equal((await call(N + '/ai-agents/Not_A_Slug', admin)).status, 404);

  // Only admins change agents, and the server validates every field.
  const body = { name: 'Leads scout', purpose: 'Finds new leads worth calling.', instructions: 'Be brief.', tools: ['list_leads'], allowedRoles: [] };
  assert.equal((await call(N + '/ai-agents', manager, 'POST', body)).status, 403);
  assert.equal((await call(N + '/ai-agents', admin, 'POST', body, false)).status, 403);
  assert.equal((await call(N + '/ai-agents', admin, 'POST', { ...body, tools: ['drop_tables'] })).data.code, 'invalid_tools');
  assert.equal((await call(N + '/ai-agents', admin, 'POST', { ...body, allowedRoles: ['owner'] })).data.code, 'invalid_roles');
  assert.equal((await call(N + '/ai-agents', admin, 'POST', { ...body, name: ' ' })).data.code, 'invalid_name');
  const unsaved = ['anthropic', 'openai', 'google', 'azure-openai', 'ollama'].find((provider) => !full.providers.some((item: { provider: string }) => item.provider === provider));
  if (unsaved) assert.equal((await call(N + '/ai-agents', admin, 'POST', { ...body, models: [{ provider: unsaved, model: null }] })).data.code, 'provider_not_configured');
  assert.equal((await call(N + '/ai-agents', admin, 'POST', { ...body, models: 'ollama' })).data.code, 'invalid_models');
  assert.equal((await call(N + '/ai-agents', admin, 'POST', { ...body, models: Array.from({ length: 5 }, (_, index) => ({ provider: 'ollama', model: 'm' + index })) })).data.code, 'invalid_models');
  assert.equal((await call(N + '/ai-agents', admin, 'POST', { ...body, models: [{ provider: 'ollama', model: 'a' }, { provider: 'ollama', model: 'a' }] })).data.code, 'invalid_models');
  const created = await call(N + '/ai-agents', admin, 'POST', body);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.slug, 'leads-scout');
  const edited = await call(N + '/ai-agents/' + created.data.id, admin, 'PATCH', { ...body, purpose: 'Finds leads.', version: created.data.version });
  assert.equal(edited.data.version, created.data.version + 1);
  assert.equal((await call(N + '/ai-agents/' + created.data.id, admin, 'PATCH', { ...body, version: created.data.version })).data.code, 'agent_changed');
  // The profile's Logs tab (the unified log) records setup changes by field name, never their text.
  const log1 = (await call(N + '/ai-agents/leads-scout', admin)).data.logs;
  assert.deepEqual(log1.map((item: { name: string }) => item.name), ['ai_agent.edited', 'ai_agent.created']);
  assert.deepEqual([log1[0].type, log1[0].status, log1[0].output], ['event', 'success', 'Changed purpose']);
  assert.deepEqual(log1[0].metadata, { version: created.data.version + 1, fields: ['purpose'] });
  assert.equal(log1[0].by.name, named['ns-admin']);
  // Nicknames: letters first, unique in the workspace ignoring case; absent keeps it, empty clears it.
  const scout = (await call(N + '/ai-agents', admin)).data.agents.find((item: { id: string }) => item.id === created.data.id);
  const patchScout = async (nickname: unknown) => call(N + '/ai-agents/' + created.data.id, admin, 'PATCH',
    { ...(await call(N + '/ai-agents', admin)).data.agents.find((item: { id: string }) => item.id === created.data.id), nickname });
  assert.equal((await patchScout('1st scout')).data.code, 'invalid_nickname');
  assert.equal((await patchScout('<b>Scout</b>')).data.code, 'invalid_nickname');
  assert.equal((await patchScout('cara')).data.code, 'nickname_taken', 'the Campaign analyst is already Cara');
  const renamed = await patchScout('  Scout ');
  assert.equal(renamed.status, 200, JSON.stringify(renamed.data));
  assert.equal(renamed.data.nickname, 'Scout');
  const { nickname: _keep, ...withoutNickname } = (await call(N + '/ai-agents', admin)).data.agents.find((item: { id: string }) => item.id === created.data.id);
  assert.equal((await call(N + '/ai-agents/' + created.data.id, admin, 'PATCH', withoutNickname)).data.nickname, 'Scout', 'absent keeps it');
  assert.equal(scout.nickname, null);

  // Avatars: admins upload a PNG, JPEG or WebP picture (never SVG), up to 256 KB; the workspace sees it; initials without one.
  const avatarPath = N + '/ai-agents/' + created.data.id + '/avatar';
  const postAvatar = (cookie: string, body: Buffer | string, path = avatarPath) => fetch(origin + '/api' + path, { method: 'POST',
    headers: { cookie, origin, 'x-dashboard-action': '1', 'content-type': 'application/octet-stream' }, body });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  assert.equal((await call(N + '/ai-agents', admin)).data.agents.find((item: { id: string }) => item.id === created.data.id).avatar, null);
  assert.equal((await postAvatar(admin, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')).status, 415, 'no SVG');
  assert.equal((await postAvatar(admin, Buffer.alloc(300 * 1024, 1))).status, 413);
  assert.equal((await postAvatar(manager, png)).status, 403, 'only Assistants admins');
  const uploaded = await postAvatar(admin, png);
  assert.equal(uploaded.status, 200, await uploaded.clone().text());
  const avatarUrl = (await uploaded.json()).avatar as string;
  assert.match(avatarUrl, new RegExp(`/ai-agents/${created.data.id}/avatar\\?v=[0-9a-f]{16}$`));
  assert.equal((await call(N + '/ai-agents', admin)).data.agents.find((item: { id: string }) => item.id === created.data.id).avatar, avatarUrl);
  const picture = await fetch(origin + avatarUrl, { headers: { cookie: manager } });
  assert.equal(picture.status, 200, 'the workspace can see it');
  assert.equal(picture.headers.get('content-type'), 'image/png');
  assert.equal(picture.headers.get('x-content-type-options'), 'nosniff');
  assert.ok([403, 404].includes((await fetch(origin + avatarUrl, { headers: { cookie: beaconAdmin } })).status), 'another workspace cannot see it');
  assert.equal((await call(avatarPath, admin, 'DELETE')).data.avatar, null);
  assert.equal((await fetch(origin + avatarUrl, { headers: { cookie: admin } })).status, 404);
  assert.equal((await call(N + '/ai-agents/' + created.data.id, manager, 'DELETE')).status, 403);
  assert.equal((await call(N + '/ai-agents/' + created.data.id, admin, 'DELETE')).status, 200);
  assert.equal((await call(N + '/ai-agents/' + created.data.id, admin, 'DELETE')).status, 404);

  // A hand-off: the Command Center is offered the delegate tool, and the agent runs with the caller's tools only.
  await setAgents(northstar.id, admin, (slug) => slug === 'campaign-analyst');
  const sharedAnalyst = (await call(N + '/ai-agents', admin)).data.agents.find((item: { slug: string }) => item.slug === 'campaign-analyst');
  const sharedInstruction = 'Name the evidence supporting each recommendation.';
  const savedInstructions = await call(N + '/ai-agents/' + sharedAnalyst.id, admin, 'PATCH', { ...sharedAnalyst, instructions: sharedInstruction });
  assert.equal(savedInstructions.status, 200, JSON.stringify(savedInstructions.data));
  const answer = await call(N + '/assistant', agent, 'POST', { messages: [{ role: 'user', content: 'How are my campaigns doing?' }] });
  assert.equal(answer.status, 200, JSON.stringify(answer.data));
  assert.equal(answer.data.handoffs.length, 1);
  const [handoff] = answer.data.handoffs;
  assert.deepEqual([handoff.agent, handoff.status, handoff.parent], ['campaign-analyst', 'done', null]);
  // The hand-off is also a step in the Command Center's activity log.
  const agentStep = answer.data.activity.find((step: { kind: string }) => step.kind === 'agent');
  assert.deepEqual([agentStep?.status, agentStep?.parent ?? null], ['done', null]);
  assert.match(agentStep.label, /^Asking /);
  assert.match(handoff.reply, /Checked 2 sources/);
  const log = await mockLog();
  const agentRequests = log.filter((item) => JSON.stringify(item.system ?? '').includes('You are \\"Campaign analyst\\"'));
  assert.ok(agentRequests.length >= 2);
  assert.match(JSON.stringify(agentRequests.at(-1)!.system), new RegExp(sharedInstruction));
  // The agent got its own tools cut down to the agent role's, and no hand-off tool (it is the only agent, already in the chain).
  assert.deepEqual(agentRequests.at(-1)!.tools.map((tool: { name: string }) => tool.name).sort(), ['call_floor', 'list_campaigns']);
  assert.match(JSON.stringify(agentRequests.at(-1)!.system), /role \\"agent\\"/);
  const command = log.filter((item) => item.tools?.some((tool: { name: string }) => tool.name === 'delegate_to_agent')).at(-1)!;
  assert.deepEqual(command.tools.find((tool: { name: string }) => tool.name === 'delegate_to_agent').input_schema.properties.agent.enum, ['campaign-analyst']);
  assert.match(command.tools.find((tool: { name: string }) => tool.name === 'delegate_to_agent').description, /campaign-analyst: Campaign analyst \("Cara"\)/, 'agents are offered with their nicknames');
  // The saved chat keeps the sub-thread.
  // The hand-off is an agent run in the agent's Logs for the person who asked and for admins, never for other members.
  const asked = (await call(N + '/ai-agents/campaign-analyst', agent)).data.logs.find((item: { type: string }) => item.type === 'agent');
  assert.equal(asked?.input, handoff.task.replace(/\s+/g, ' ').trim().slice(0, 200));
  assert.equal(asked?.status, 'success');
  assert.ok(asked.steps >= 2, 'the hand-off run carries its model and tool steps');
  assert.ok((await call(N + '/ai-agents/campaign-analyst', admin)).data.logs.some((item: { type: string }) => item.type === 'agent'));
  assert.ok(!(await call(N + '/ai-agents/campaign-analyst', manager)).data.logs.some((item: { type: string; by: { name: string } | null }) => item.type === 'agent' && item.by?.name === named['ns-agent']));
  // The question is one trace, like a LangSmith run tree: the Command Center chain, its model calls, and the hand-off
  // with the agent's own model calls and data tool reads nested under it. Previews only, never whole results.
  const tree = await call(N + '/logs/' + asked.traceId, agent);
  assert.equal(tree.status, 200, JSON.stringify(tree.data));
  const runs = tree.data.runs as { id: string; parentId: string | null; type: string; name: string; agentId: string | null; output: string | null; inputTokens: number | null }[];
  const chainRun = runs.find((item) => item.type === 'chain')!;
  assert.deepEqual([chainRun.name, chainRun.parentId], ['Command Center', null]);
  const agentRun = runs.find((item) => item.type === 'agent')!;
  assert.equal(agentRun.parentId, chainRun.id);
  assert.ok(runs.some((item) => item.type === 'llm' && item.parentId === chainRun.id), 'the Command Center model calls are steps of the chain');
  assert.ok(runs.some((item) => item.type === 'llm' && item.parentId === agentRun.id && item.inputTokens !== null), 'the agent model calls carry tokens');
  assert.ok(runs.some((item) => item.type === 'tool' && item.parentId === agentRun.id), 'the agent data tool reads are steps of the hand-off');
  assert.ok(runs.every((item) => (item.output ?? '').length <= 200));
  // Someone else's trace is not found for a member; admins see it, and in Settings, System Logs.
  assert.equal((await call(N + '/logs/' + asked.traceId, manager)).status, 404);
  assert.equal((await call(N + '/logs/' + asked.traceId, admin)).status, 200);
  assert.equal((await call(N + '/logs', manager)).status, 403);
  const systemLogs = await call(N + '/logs', admin);
  assert.equal(systemLogs.status, 200, JSON.stringify(systemLogs.data));
  assert.ok(systemLogs.data.runs.every((item: { parentId: string | null }) => item.parentId === null), 'System Logs lists top-level runs');
  assert.ok(systemLogs.data.runs.some((item: { id: string; steps: number }) => item.id === chainRun.id && item.steps >= 4));
  // Platform actions from the audit log are event runs in the same log, filterable by type.
  const events = (await call(N + '/logs?type=event', admin)).data.runs as { type: string; name: string }[];
  assert.ok(events.length && events.every((item) => item.type === 'event'));
  assert.ok(events.some((item) => item.name === 'ai_agent.delete'), 'audited platform actions join the log');
  assert.equal((await call(N + '/logs?type=nope', admin)).status, 400);
  assert.deepEqual((await call(N + '/ai-agents/campaign-analyst', agent)).data.connections.campaigns, []);
  const saved = (await call(N + '/assistant/chats/' + answer.data.chatId, agent)).data;
  assert.equal(saved.turns.at(-1).handoffs[0].agent, 'campaign-analyst');

  // An agent lists models in order: when the first fails on its first request, the next one takes the task.
  // Ollama runs on the local stand-in, where 'missing-model' answers 404.
  assert.equal((await call(N + '/integrations/ollama', admin, 'PUT', { model: 'llama-test', endpoint: process.env.MOCK_ANTHROPIC_URL })).status, 200);
  const analyst = (await call(N + '/ai-agents', admin)).data.agents.find((item: { slug: string }) => item.slug === 'campaign-analyst');
  const fallback = await call(N + '/ai-agents/' + analyst.id, admin, 'PATCH', { ...analyst, models: [{ provider: 'ollama', model: 'missing-model' }, { provider: 'ollama', model: null }] });
  assert.equal(fallback.status, 200, JSON.stringify(fallback.data));
  assert.deepEqual(fallback.data.models, [{ provider: 'ollama', model: 'missing-model' }, { provider: 'ollama', model: null }]);
  const switched = await call(N + '/assistant', agent, 'POST', { messages: [{ role: 'user', content: 'How are my campaigns doing?' }] });
  assert.equal(switched.status, 200, JSON.stringify(switched.data));
  const [rerouted] = switched.data.handoffs;
  assert.equal(rerouted.status, 'done', JSON.stringify(rerouted));
  assert.equal(rerouted.model, 'Ollama · llama-test');
  assert.deepEqual(rerouted.skipped, ['Ollama · missing-model (model)']);
  assert.ok((await mockLog()).some((item) => item.format === 'openai' && item.model === 'llama-test' && JSON.stringify(item.messages).includes('Campaign analyst')));
  // Usage by model and by person, for admins.
  const breakdown = (await call(N + '/ai-agents', admin)).data.usage;
  assert.ok(breakdown.byModel.some((row: { provider: string; model: string; runs: number }) => row.provider === 'ollama' && row.model === 'llama-test' && row.runs >= 1));
  assert.ok(breakdown.byPerson.some((row: { name: string; questions: number }) => row.name === named['ns-agent'] && row.questions >= 2));
  assert.equal((await call(N + '/ai-agents', agent)).data.usage, null);
  assert.equal((await call(N + '/ai-agents/' + analyst.id, admin, 'PATCH', { ...analyst, version: fallback.data.version, models: [] })).status, 200);

  // The workspace's Ollama connection as the assistants' chat backend (Settings, Integrations). Admins only; the key
  // never comes back. As the default, hand-offs run on Ollama's native API first, with the conversation so far.
  const ollamaAt = (useAs: unknown, model = 'llama-test', who = admin, extra = {}) =>
    call(N + '/integrations/ollama', who, 'PUT', { model, endpoint: process.env.MOCK_ANTHROPIC_URL, useAs, ...extra });
  assert.equal((await ollamaAt('sometimes')).data.code, 'invalid_use_as');
  assert.equal((await ollamaAt('default', 'llama-test', manager)).status, 403);
  const asDefault = await ollamaAt('default', 'llama-test', admin, { apiKey: 'test-key' });
  assert.equal(asDefault.status, 200, JSON.stringify(asDefault.data));
  const ollamaRow = asDefault.data.providers.find((item: { provider: string }) => item.provider === 'ollama');
  assert.deepEqual([ollamaRow.agentChat, ollamaRow.useAs, ollamaRow.keyHint], [true, 'default', '-key']);
  assert.ok(!JSON.stringify(asDefault.data).includes('test-key'), 'the key is write-only');
  assert.equal(asDefault.data.providers.find((item: { provider: string }) => item.provider === 'anthropic').agentChat, false);
  const askWithHistory = () => call(N + '/assistant', agent, 'POST', { messages: [
    { role: 'user', content: 'Remember the Riverside launch.' }, { role: 'assistant', content: 'Noted: the Riverside launch.' },
    { role: 'user', content: 'How are my campaigns doing?' }] });
  const nativeRequests = async () => (await mockLog()).filter((item) => item.format === 'ollama');
  const onDefault = await askWithHistory();
  assert.equal(onDefault.status, 200, JSON.stringify(onDefault.data));
  assert.equal(onDefault.data.handoffs[0].status, 'done', JSON.stringify(onDefault.data.handoffs[0]));
  assert.equal(onDefault.data.handoffs[0].model, 'Ollama · llama-test');
  const native = (await nativeRequests()).at(-1)!;
  assert.equal(native.keyed, true);
  assert.ok(native.options.num_ctx >= 8192);
  assert.match(native.messages[0].content, /conversation so far[\s\S]*Remember the Riverside launch/);
  // As the fallback, the agent's own model answers while it works; Ollama runs only when it fails.
  assert.equal((await ollamaAt('fallback')).data.providers.find((item: { provider: string }) => item.provider === 'ollama').useAs, 'fallback');
  const nativeBefore = (await nativeRequests()).length;
  const onPrimary = await askWithHistory();
  assert.doesNotMatch(onPrimary.data.handoffs[0].model, /Ollama/);
  assert.equal((await nativeRequests()).length, nativeBefore, 'a working primary never reaches the fallback');
  const analystNow = (await call(N + '/ai-agents', admin)).data.agents.find((item: { slug: string }) => item.slug === 'campaign-analyst');
  const failing = await call(N + '/ai-agents/' + analyst.id, admin, 'PATCH', { ...analystNow, models: [{ provider: 'ollama', model: 'missing-model' }] });
  assert.equal(failing.status, 200, JSON.stringify(failing.data));
  const rescued = (await askWithHistory()).data.handoffs[0];
  assert.equal(rescued.status, 'done', JSON.stringify(rescued));
  assert.equal(rescued.model, 'Ollama · llama-test');
  assert.deepEqual(rescued.skipped, ['Ollama · missing-model (model)']);
  assert.equal((await call(N + '/ai-agents/' + analyst.id, admin, 'PATCH', { ...analystNow, version: failing.data.version, models: [] })).status, 200);
  assert.equal((await ollamaAt(null)).data.providers.find((item: { provider: string }) => item.provider === 'ollama').useAs, null);

  // A role the agent does not allow never gets it: QA reviewer is for admins, managers and quality reviewers.
  await setAgents(northstar.id, admin, (slug) => slug === 'qa-reviewer');
  const blocked = await call(N + '/assistant', agent, 'POST', { messages: [{ role: 'user', content: 'Coach me.' }] });
  assert.equal(blocked.status, 200);
  assert.deepEqual(blocked.data.handoffs, []);
  assert.ok(!(await mockLog()).at(-1)!.tools?.some((tool: { name: string }) => tool.name === 'delegate_to_agent'));

  // Usage is counted per agent, and the daily cap switches the Command Center to basic mode.
  const usage = (await call(N + '/ai-agents', admin)).data;
  assert.ok(usage.limits.usedToday > 0);
  assert.ok(usage.agents.find((item: { slug: string }) => item.slug === 'campaign-analyst').usage.runs >= 1);
  assert.equal((await call(N + '/ai-agents', agent)).data.limits.usedToday, null);
  assert.equal((await call(N + '/ai-agents/settings', admin, 'PUT', { dailyTokenCap: 5 })).data.code, 'invalid_token_cap');
  assert.equal((await call(N + '/ai-agents/settings', manager, 'PUT', { dailyTokenCap: 10_000 })).status, 403);
  assert.equal((await call(N + '/ai-agents/settings', admin, 'PUT', { dailyTokenCap: 10_000 })).status, 200);
  const capped = await call(N + '/assistant', manager, 'POST', { messages: [{ role: 'user', content: 'Give me a briefing.' }] });
  assert.equal(capped.status, 200);
  assert.match(capped.data.reply, /token allowance/);
  assert.equal((await call(N + '/ai-agents/settings', admin, 'PUT', { dailyTokenCap: 2_000_000 })).status, 200);
  await setAgents(northstar.id, admin, () => true);
});

test('direct messages: only the two people read them, pushed live to both', async () => {
  const manager = await signIn('ns-manager');
  const agent = await signIn('ns-agent');
  const quality = await signIn('ns-quality');
  const atlasOnly = await signIn('atlas-agent');
  const [northstar] = (await call('/me/tenants', manager)).data;
  const N = '/tenants/' + northstar.id;
  const managerId = (await call('/me', manager)).data.id;
  const agentId = (await call('/me', agent)).data.id;

  const start = (await call(N + '/messages', manager)).data;
  assert.ok(start.people.some((item: { slug: string }) => item.slug === 'ns-agent'));
  assert.ok(!start.people.some((item: { slug: string }) => item.slug === 'ns-manager'), 'you cannot message yourself');
  assert.equal((await call(N + '/messages/ns-manager', manager, 'POST', { body: 'me' })).status, 404);
  assert.equal((await call(N + '/messages/ns-manager', agent, 'POST', { body: '   ' })).status, 400);
  assert.equal((await call(N + '/messages/ns-manager', agent, 'POST', { body: 'x'.repeat(2001) })).status, 400);
  assert.equal((await call(N + '/messages/ns-manager', agent, 'POST', { body: 'hi' }, false)).status, 403);
  assert.equal((await call(N + '/messages/ns-manager', atlasOnly, 'POST', { body: 'hi' })).status, 404);
  assert.equal((await call(N + '/messages/nobody-here', agent, 'POST', { body: 'hi' })).status, 404);

  const sent = await call(N + '/messages/ns-manager', agent, 'POST', { body: 'Can you join my next call?' });
  assert.equal(sent.status, 200);
  assert.equal(sent.data.recipientId, managerId);
  // Both people's channels get it, each naming the other person.
  const toManager = await published((channel, name, data) => channel === `t:${northstar.id}:u:${managerId}` && name === 'dm' && data.id === sent.data.id);
  assert.equal(toManager?.with.slug, 'ns-agent');
  const toAgent = await published((channel, name, data) => channel === `t:${northstar.id}:u:${agentId}` && name === 'dm' && data.id === sent.data.id);
  assert.equal(toAgent?.with.slug, 'ns-manager');
  // The recipient's bell gets a notification linking to the chat, pushed live; the sender's does not.
  const bell = await published((channel, name, data) => channel === `t:${northstar.id}:u:${managerId}` && name === 'notification'
    && data.kind === 'direct_message' && data.body === 'Can you join my next call?');
  assert.equal(bell?.link, `/workspaces/${northstar.id}/messages/ns-agent`);
  assert.match(bell?.title, /^New message from /);
  const managerNotes = (await call(N + '/notifications', manager)).data;
  assert.ok(managerNotes.items.some((item: { id: string; readAt: string | null }) => item.id === bell.id && !item.readAt));
  assert.ok(!(await call(N + '/notifications', agent)).data.items.some((item: { id: string }) => item.id === bell.id));

  const inbox = (await call(N + '/messages', manager)).data;
  const row = inbox.threads.find((item: { person: { slug: string } }) => item.person.slug === 'ns-agent');
  assert.equal(row.unread, 1);
  assert.equal(row.last.body, 'Can you join my next call?');
  assert.equal(row.last.mine, false);
  assert.ok(inbox.unread >= 1);
  // Someone else in the workspace sees none of it, even asking for the same person.
  assert.ok(!(await call(N + '/messages', quality)).data.threads.some((item: { last: { body: string } }) => item.last.body === 'Can you join my next call?'));
  assert.ok(!(await call(N + '/messages/ns-agent', quality)).data.messages.some((item: { id: string }) => item.id === sent.data.id));
  assert.equal((await call(N + '/messages', atlasOnly)).status, 404);

  // Reading the chat marks it read and tells the sender.
  const chat = (await call(N + '/messages/ns-agent', manager)).data;
  assert.equal(chat.person.slug, 'ns-agent');
  assert.equal(chat.person.name, named['ns-agent'], 'chats name the person, not their sign-in');
  assert.ok(chat.messages.some((item: { id: string; readAt: string | null }) => item.id === sent.data.id && item.readAt));
  assert.ok(await published((channel, name, data) => channel === `t:${northstar.id}:u:${agentId}` && name === 'dm-read' && data.by === managerId));
  // Reading the chat also clears its bell notification, and the manager's other tabs hear about it.
  const after = (await call(N + '/notifications', manager)).data;
  assert.ok(after.items.some((item: { id: string; readAt: string | null }) => item.id === bell.id && item.readAt));
  assert.equal(after.unread, managerNotes.unread - 1);
  assert.ok(await published((channel, name, data) => channel === `t:${northstar.id}:u:${managerId}` && name === 'read' && data.unread === after.unread));
  assert.equal((await call(N + '/messages', manager)).data.threads.find((item: { person: { slug: string } }) => item.person.slug === 'ns-agent').unread, 0);
  // Typing: a live signal to the other person's own channel only, never stored; "stopped" clears it. Only members of
  // the workspace can send it, and never to themselves.
  assert.deepEqual((await call(N + '/messages/ns-agent/typing', manager, 'POST', {})).data, { ok: true });
  const typed = await published((channel, name, data) => channel === `t:${northstar.id}:u:${agentId}` && name === 'dm-typing' && data.from === managerId && !data.stopped);
  assert.equal(typed?.slug, 'ns-manager');
  assert.equal((await call(N + '/messages/ns-agent/typing', manager, 'POST', { stopped: true })).status, 200);
  assert.ok(await published((channel, name, data) => channel === `t:${northstar.id}:u:${agentId}` && name === 'dm-typing' && data.from === managerId && data.stopped === true));
  assert.equal((await call(N + '/messages/ns-manager/typing', manager, 'POST', {})).status, 404);
  assert.equal((await call(N + '/messages/ns-agent/typing', atlasOnly, 'POST', {})).status, 404);
  assert.equal((await call(N + '/messages/ns-agent/typing', manager, 'POST', {}, false)).status, 403);
  assert.equal((await call(N + '/messages/ns-agent/typing', '', 'POST', {})).status, 401);
  const reply = await call(N + '/messages/ns-agent', manager, 'POST', { body: 'Yes, ping me when it starts.' });
  const thread = (await call(N + '/messages/ns-manager', agent)).data.messages;
  assert.deepEqual(thread.slice(-2).map((item: { body: string }) => item.body), ['Can you join my next call?', 'Yes, ping me when it starts.']);
  assert.equal(thread.at(-1).id, reply.data.id);
});

test('model providers: platform admins edit versioned definitions, roll back, test, and see usage', async () => {
  const platformAdmin = await signIn('platform-admin');
  const provisioner = await signIn('provisioner');
  const admin = await signIn('ns-admin');
  assert.equal((await call('/platform/model-providers', provisioner)).status, 403);
  assert.equal((await call('/platform/model-providers', admin)).status, 403);
  const listed = (await call('/platform/model-providers', platformAdmin)).data;
  assert.deepEqual(listed.map((item: { key: string }) => item.key).slice(0, 5), ['anthropic', 'openai', 'google', 'azure-openai', 'ollama']);
  const ollama = listed.find((item: { key: string }) => item.key === 'ollama');

  // Definitions are validated: no credentials in static headers, no overriding what the server sets, public HTTPS only.
  const definition = { ...ollama.definition };
  const save = (body: object) => call('/platform/model-providers/ollama', platformAdmin, 'PUT', { label: 'Ollama', ...body });
  assert.equal((await save({ definition: { ...definition, headers: { Authorization: 'Bearer x' } } })).data.code, 'invalid_definition_headers');
  assert.equal((await save({ definition: { ...definition, body: { model: 'other' } } })).data.code, 'invalid_definition_body');
  assert.equal((await save({ definition: { ...definition, format: 'soap' } })).data.code, 'invalid_definition_format');
  assert.equal((await call('/platform/model-providers/ollama', admin, 'PUT', { label: 'Ollama', definition })).status, 403);

  // A new version applies to the next request, and rollback restores the old one.
  const changed = await save({ definition: { ...definition, body: { temperature: 0.2 } }, note: 'Lower temperature', expectedVersion: ollama.version });
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  assert.equal(changed.data.provider.version, ollama.version + 1);
  assert.equal((await save({ definition, expectedVersion: ollama.version })).data.code, 'provider_changed');
  const northstar = (await call('/me/tenants', admin)).data.find((item: { displayName: string }) => item.displayName.startsWith('Northstar'));
  const N = '/tenants/' + northstar.id;
  await call(N + '/integrations/assistant', admin, 'PUT', { provider: 'ollama' });
  await setAgents(northstar.id, admin, () => false);
  assert.equal((await call(N + '/assistant', admin, 'POST', { messages: [{ role: 'user', content: 'Hello' }] })).status, 200);
  const mockLog = async () => (await (await fetch(process.env.MOCK_ANTHROPIC_URL + '/log')).json()) as Record<string, any>[];
  // The latest OpenAI-format request (Ollama's): other requests to the shared stand-in may land in between.
  assert.equal((await mockLog()).filter((item) => item.format === 'openai').at(-1)!.temperature, 0.2);
  const back = await call('/platform/model-providers/ollama/rollback', platformAdmin, 'POST', { version: ollama.version });
  assert.equal(back.data.provider.version, ollama.version);
  assert.equal((await call('/platform/model-providers/ollama/rollback', platformAdmin, 'POST', { version: 999 })).status, 404);

  // Turning a provider off sends its workspaces back to the platform default.
  assert.equal((await call('/platform/model-providers/ollama/active', platformAdmin, 'PUT', { active: false })).status, 200);
  assert.equal((await call(N + '/assistant', admin)).data.provider.source, 'platform');
  assert.equal((await call('/platform/model-providers/ollama/active', platformAdmin, 'PUT', { active: true })).status, 200);
  await call(N + '/integrations/assistant', admin, 'PUT', { provider: 'platform' });

  // A draft definition can be tested with a key typed for the test; nothing is stored.
  const draft = { ...definition, endpoint: 'tenant' };
  assert.deepEqual((await call('/platform/model-providers/ollama/test', platformAdmin, 'POST', { definition: draft, model: 'llama-test', endpoint: process.env.MOCK_ANTHROPIC_URL })).data, { ok: true, problem: null });
  assert.deepEqual((await call('/platform/model-providers/ollama/test', platformAdmin, 'POST', { definition: draft, model: 'missing-model', endpoint: process.env.MOCK_ANTHROPIC_URL })).data, { ok: false, problem: 'model' });
  assert.equal((await call('/platform/model-providers/ollama/test', admin, 'POST', { model: 'llama-test', endpoint: process.env.MOCK_ANTHROPIC_URL })).status, 403);

  // A new provider (any OpenAI-compatible platform) is created from a definition alone.
  const created = await call('/platform/model-providers/mock-compatible', platformAdmin, 'PUT', { label: 'Mock compatible', definition: { ...definition, keyRequired: true, auth: { type: 'bearer' } } });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.ok((await call(N + '/integrations', admin)).data.providers.some((item: { provider: string }) => item.provider === 'mock-compatible'));
  assert.equal((await call('/platform/model-providers/mock-compatible/active', platformAdmin, 'PUT', { active: false })).status, 200);

  // Platform usage: totals across workspaces, never for workspace admins.
  const usage = await call('/platform/ai-usage', platformAdmin);
  assert.equal(usage.status, 200, JSON.stringify(usage.data));
  assert.ok(usage.data.workspaces.some((row: { workspace: string }) => row.workspace.startsWith('Northstar')));
  assert.ok(usage.data.models.some((row: { provider: string }) => row.provider === 'ollama'));
  assert.equal((await call('/platform/ai-usage', admin)).status, 403);
});

test('telephony: admins only, write-only credentials, numbers routed within the workspace, webhooks isolated per workspace', async () => {
  const { createHmac } = await import('node:crypto');
  const admin = await signIn('ns-admin');
  const manager = await signIn('ns-manager');
  const beaconAdmin = await signIn('beacon-admin');
  const northstar = (await call('/me/tenants', admin)).data.find((item: { displayName: string }) => item.displayName.startsWith('Northstar'));
  const beacon = (await call('/me/tenants', beaconAdmin)).data.find((item: { displayName: string }) => item.displayName === 'Beacon CX');
  const N = `/tenants/${northstar.id}/telephony`;
  const B = `/tenants/${beacon.id}/telephony`;
  const hook = async (url: string, body: string, headers: Record<string, string> = {}) => {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
    return { status: res.status, text: await res.text() };
  };
  const signed = (url: string, body: string) => hook(url, body, { 'x-sandbox-signature': 'sha256=' + createHmac('sha256', url.split('/').pop()!).update(body).digest('hex') });

  // Only the workspace's own admins.
  assert.equal((await call(N, manager)).status, 403);
  assert.equal((await call(N, beaconAdmin)).status, 404);
  assert.equal((await call(N + '/sandbox', beaconAdmin, 'PUT', { fields: {} })).status, 404);
  assert.equal((await call(N + '/sandbox/sync', beaconAdmin, 'POST', {})).status, 404);
  assert.equal((await call(N + '/sandbox', admin, 'PUT', { fields: {} }, false)).status, 403);
  const initial = await call(N, admin);
  assert.equal(initial.status, 200, JSON.stringify(initial.data));
  assert.deepEqual(initial.data.providers.map((item: { provider: string }) => item.provider), ['sandbox', 'twilio', 'vapi', 'telnyx', 'vonage', 'azure-acs', 'livekit']);
  assert.equal((await call(N + '/nope', admin, 'PUT', { fields: {} })).status, 404);

  // Credentials are validated on the server and never come back.
  assert.equal((await call(N + '/twilio', admin, 'PUT', { fields: { accountSid: 'nope', authToken: 'f'.repeat(32) } })).data.code, 'invalid_accountSid');
  assert.equal((await call(N + '/twilio', admin, 'PUT', { fields: { accountSid: 'AC' + '1'.repeat(32) } })).data.code, 'authToken_required');
  assert.equal((await call(N + '/livekit', admin, 'PUT', { fields: { url: 'ftp://x', apiKey: 'APIdemo', apiSecret: 'l'.repeat(32) } })).status, 400);
  const token = 'abcdef0123456789'.repeat(2);
  const twilio = await call(N + '/twilio', admin, 'PUT', { fields: { accountSid: 'AC' + '1'.repeat(32), authToken: token } });
  assert.equal(twilio.status, 200, JSON.stringify(twilio.data));
  const saved = twilio.data.providers.find((item: { provider: string }) => item.provider === 'twilio');
  assert.equal(saved.fields.find((field: { key: string }) => field.key === 'authToken').hint4, '6789');
  assert.ok(!JSON.stringify(twilio.data).includes(token));
  assert.match(saved.webhookUrl, /\/api\/webhooks\/telephony\/[\w-]{43}$/);
  // Saving again without the secret keeps it.
  assert.equal((await call(N + '/twilio', admin, 'PUT', { fields: { accountSid: 'AC' + '2'.repeat(32) } })).status, 200);
  // A Twilio webhook without a valid signature is rejected and logged with no details.
  assert.equal((await hook(saved.webhookUrl, '{}', { 'x-twilio-signature': 'forged' })).status, 401);

  // Sandbox in both workspaces: numbers sync, events land only in the workspace that owns the URL.
  const sandbox = (await call(N + '/sandbox', admin, 'PUT', { fields: {} })).data.providers.find((item: { provider: string }) => item.provider === 'sandbox');
  const beaconSandbox = (await call(B + '/sandbox', beaconAdmin, 'PUT', { fields: {} })).data.providers.find((item: { provider: string }) => item.provider === 'sandbox');
  assert.notEqual(sandbox.webhookUrl, beaconSandbox.webhookUrl);
  const synced = await call(N + '/sandbox/sync', admin, 'POST', {});
  assert.equal(synced.data.synced, 3, JSON.stringify(synced.data));
  assert.equal((await call(B + '/sandbox/sync', beaconAdmin, 'POST', {})).data.synced, 3);
  assert.equal((await call(N + '/sandbox/test', admin, 'POST', {})).data.ok, true);

  const body = JSON.stringify({ type: 'call.ringing', callId: 'SB-north', direction: 'inbound', from: '+15550109999', to: '+15550100201', status: 'ringing' });
  assert.equal((await hook(sandbox.webhookUrl, body, { 'x-sandbox-signature': 'sha256=00' })).status, 401);
  // Signed with Beacon's token but sent to Northstar's URL: rejected.
  assert.equal((await hook(sandbox.webhookUrl, body, { 'x-sandbox-signature': 'sha256=' + createHmac('sha256', beaconSandbox.webhookUrl.split('/').pop()).update(body).digest('hex') })).status, 401);
  assert.equal((await signed(sandbox.webhookUrl, body)).status, 200);
  assert.equal((await hook(origin + '/api/webhooks/telephony/' + 'x'.repeat(43), body)).status, 404);
  assert.equal((await call(N + '/sandbox/event', admin, 'POST', {})).data.ok, true);
  const north = (await call(N, admin)).data;
  const accepted = north.events.filter((event: { outcome: string }) => event.outcome === 'accepted');
  assert.ok(accepted.some((event: { callRef: string }) => event.callRef === 'SB-north'));
  assert.equal(accepted.length, 2);
  assert.ok(north.events.filter((event: { outcome: string; type: string | null }) => event.outcome === 'rejected' && event.type === null).length >= 3);
  const beaconView = (await call(B, beaconAdmin)).data;
  assert.equal(beaconView.events.length, 0);
  assert.ok(!beaconView.numbers.some((number: { id: string }) => north.numbers.some((other: { id: string }) => other.id === number.id)));

  // Numbers route only to this workspace's queues and campaigns.
  const number = north.numbers[0];
  const queue = north.targets.queues[0];
  const beaconQueue = beaconView.targets.queues[0];
  assert.equal((await call(`${N}/numbers/${number.id}`, admin, 'PUT', { queueId: beaconQueue.id })).data.code, 'invalid_queue');
  assert.equal((await call(`${B}/numbers/${number.id}`, beaconAdmin, 'PUT', { queueId: beaconQueue.id })).status, 404);
  assert.equal((await call(`${N}/numbers/${number.id}`, manager, 'PUT', { queueId: queue.id })).status, 403);
  const routed = await call(`${N}/numbers/${number.id}`, admin, 'PUT', { queueId: queue.id });
  assert.equal(routed.data.numbers.find((item: { id: string }) => item.id === number.id).queueId, queue.id);
  const inbound = north.targets.campaigns.find((campaign: { direction: string }) => campaign.direction === 'inbound');
  assert.ok(inbound);
  const toCampaign = await call(`${N}/numbers/${north.numbers[1].id}`, admin, 'PUT', { campaignId: inbound.id });
  assert.equal(toCampaign.status, 200, JSON.stringify(toCampaign.data));
  const campaigns = (await call(`/tenants/${northstar.id}/campaigns`, admin)).data.campaigns;
  assert.equal(campaigns.find((campaign: { id: string }) => campaign.id === inbound.id).number, north.numbers[1].e164);
  assert.equal((await call(`${N}/numbers/${number.id}`, admin, 'PUT', {})).data.numbers.find((item: { id: string }) => item.id === number.id).queueId, null);

  // Removing a provider takes its numbers, events and webhook URL with it.
  for (const key of ['sandbox', 'twilio']) assert.equal((await call(`${N}/${key}`, admin, 'DELETE', {})).status, 200);
  assert.equal((await signed(sandbox.webhookUrl, body)).status, 404);
  const after = (await call(N, admin)).data;
  assert.equal(after.numbers.length, 0);
  assert.equal(after.events.length, 0);
  assert.equal((await call(B + '/sandbox', beaconAdmin, 'DELETE', {})).status, 200);
});

test('voice agent: managers start browser test calls; the worker reads setups and posts transcripts with scoped tokens', async () => {
  const secret = process.env.VOICE_AGENT_SECRET ?? '';
  assert.ok(secret.length >= 32, 'scripts/check-local.sh sets VOICE_AGENT_SECRET');
  // Earlier tests hand the hotline to another manager, so act as an admin, who may test any campaign.
  const manager = await signIn('ns-admin');
  const agent = await signIn('ns-agent');
  const quality = await signIn('ns-quality');
  const jordan = await signIn('jordan');
  const [northstar] = (await call('/me/tenants', manager)).data;
  const N = '/tenants/' + northstar.id;
  const beacon = (await call('/me/tenants', jordan)).data.find((item: { displayName: string }) => item.displayName === 'Beacon CX');
  const board = (await call(N + '/campaigns', manager)).data;
  const hotline = board.campaigns.find((item: { name: string }) => item.name === 'Billing hotline');
  const worker = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(origin + '/api/voice/worker' + path, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}`, ...headers }, body: JSON.stringify(body)
    });
    return { status: res.status, data: await res.json() };
  };

  // Campaigns have no persona: without an assistant (picked, or the Gatekeeper inbound) the test call is refused.
  const settingsBefore = (await call(N + '/voice/settings', manager)).data;
  if (!settingsBefore.inboundAgentId) {
    assert.equal((await call(N + `/campaigns/${hotline.id}/test-call`, manager, 'POST')).data.code, 'voice_agent_required');
  }
  const agentNamed = async () => (await call(N + '/ai-agents', manager)).data.agents.find((item: { slug: string }) => item.slug === 'campaign-analyst');
  const analyst = await agentNamed();
  // Only an active agent takes calls; earlier tests may have switched this one off.
  if (!analyst.active) assert.equal((await call(N + '/ai-agents/' + analyst.id, manager, 'PATCH', { ...analyst, active: true })).status, 200);
  const analystVoice = (await call(N + `/ai-agents/${analyst.id}/voice`, manager)).data;
  const inboundVoice = await call(N + `/ai-agents/${analyst.id}/voice`, manager, 'PUT', { direction: 'inbound', profile: analystVoice.profile, version: analystVoice.version });
  assert.equal(inboundVoice.status, 200, JSON.stringify(inboundVoice.data));
  assert.equal((await call(N + '/voice/settings', manager, 'PUT', { inboundAgentId: analyst.id })).status, 200);

  // Only the campaign's manager or an admin may start one, and only in their own workspace.
  assert.equal((await call(N + `/campaigns/${hotline.id}/test-call`, agent, 'POST')).status, 403);
  assert.equal((await call(N + `/campaigns/${hotline.id}/test-call`, quality, 'POST')).status, 403);
  const beaconAdmin = await signIn('beacon-admin');
  for (const person of [beaconAdmin, jordan]) {
    const other = await call(`/tenants/${beacon.id}/campaigns/${hotline.id}/test-call`, person, 'POST');
    assert.ok([403, 404].includes(other.status), 'another workspace cannot reach the campaign');
  }
  assert.equal((await call(N + `/campaigns/${hotline.id}/test-call`, manager, 'POST', {}, false)).status, 403, 'needs the dashboard action header');

  const started = await call(N + `/campaigns/${hotline.id}/test-call`, manager, 'POST');
  assert.equal(started.status, 200, JSON.stringify(started.data));
  assert.equal(started.data.url, process.env.LIVEKIT_URL);
  const grant = JSON.parse(Buffer.from(started.data.token.split('.')[1], 'base64url').toString());
  assert.equal(grant.video.room, started.data.room);
  assert.equal(grant.video.roomJoin, true);
  assert.equal(grant.video.roomAdmin ?? false, false, 'the browser gets no room admin rights');
  const [dispatch] = grant.roomConfig.agents;
  assert.equal(dispatch.agentName, 'cc-voice-agent');
  const { voiceToken } = JSON.parse(dispatch.metadata);

  // Worker requests need the worker secret; tokens must be untampered and of the right kind.
  const anonymous = await fetch(origin + '/api/voice/worker/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ voiceToken }) });
  assert.equal(anonymous.status, 401);
  const [v, claims, mac] = voiceToken.split('.');
  const forged = JSON.parse(Buffer.from(claims, 'base64url').toString());
  forged.tenant = beacon.id;
  assert.equal((await worker('/sessions', { voiceToken: [v, Buffer.from(JSON.stringify(forged)).toString('base64url'), mac].join('.'), room: started.data.room })).status, 401);
  assert.equal((await worker('/sessions', { voiceToken, room: 'some-other-room' })).status, 400);

  const session = await worker('/sessions', { voiceToken, room: started.data.room });
  assert.equal(session.status, 200, JSON.stringify(session.data));
  assert.equal(session.data.sessionId, started.data.sessionId);
  assert.match(session.data.agent.instructions, /Billing hotline/);
  assert.match(session.data.agent.instructions, /Northstar Contact Solutions/);
  // The campaign's knowledge and its documents' text are the agent's context (saved by the setup test above).
  assert.match(session.data.agent.instructions, /Northstar Telecom/);
  assert.match(session.data.agent.instructions, /Can I keep my number\?/);
  assert.match(session.data.agent.instructions, /full refund within 30 days/);
  assert.match(session.data.agent.instructions, /Premium plan costs 45 dollars/, 'text extracted from the PDF');
  assert.equal(session.data.agent.models.stt, 'deepgram/nova-3');
  assert.ok(session.data.agent.greeting.length > 0);
  assert.equal((await worker('/sessions', { voiceToken, room: started.data.room })).status, 409, 'a start token works once');

  const floor = (await call(N + '/calls', manager)).data;
  const live = floor.calls.find((item: { customer: string; status: string }) => item.customer === 'Test call (browser)' && item.status === 'active');
  assert.ok(live, 'the test call shows on the floor');
  assert.equal(live.kind, 'ai');

  const events = (body: unknown, token = session.data.sessionToken, id = session.data.sessionId) =>
    worker(`/sessions/${id}/events`, body, { 'x-voice-session': token });
  assert.equal((await events({ events: [{ type: 'line', speaker: 'caller', text: 'Hi' }] }, voiceToken)).status, 401, 'a start token cannot post events');
  assert.equal((await events({ events: [{ type: 'line', speaker: 'caller', text: 'Hi' }] }, undefined, randomUUID())).status, 403);
  assert.equal((await events({ events: [{ type: 'line', speaker: 'robot', text: 'Hi' }] })).status, 400);
  const posted = await events({ events: [{ type: 'line', speaker: 'agent', text: 'Thanks for calling.' }, { type: 'line', speaker: 'caller', text: 'I was charged twice.' }] });
  assert.equal(posted.status, 200, JSON.stringify(posted.data));
  const ended = await events({ events: [{ type: 'end', reason: 'hung_up' }] });
  assert.deepEqual(ended.data, { accepted: 1, ended: true });
  assert.deepEqual((await events({ events: [{ type: 'line', speaker: 'caller', text: 'late' }] })).data, { accepted: 0, ended: true });
  const after = (await call(N + '/calls', manager)).data;
  assert.ok(!after.calls.some((item: { id: string }) => item.id === live.id), 'the call leaves the floor when it ends');

  // Phone calls: the dialed number names exactly one inbound AI campaign; unknown numbers are refused.
  assert.equal((await worker('/sessions', { dialedNumber: '+15559990000', callerNumber: '+14155550123', room: 'phone-unknown' })).status, 404);
  // Its own line, so other tests' changes to the seeded campaigns cannot affect it.
  // A queue with no running inbound campaign, so this line can be started (one running inbound campaign per queue).
  const busyQueues = new Set((await call(N + '/campaigns?direction=inbound', manager)).data.campaigns
    .filter((item: { status: string }) => item.status === 'active').map((item: { queueId: string }) => item.queueId));
  const freeQueue = board.queues.find((item: { id: string }) => !busyQueues.has(item.id));
  assert.ok(freeQueue, 'a queue without a running inbound campaign');
  const line = await call(N + '/campaigns', manager, 'POST', { name: 'Voice check line', direction: 'inbound', queueId: freeQueue.id, agentMode: 'ai', number: '+1 (555) 019-7731' });
  assert.equal(line.status, 200, JSON.stringify(line.data));
  // The campaign's status decides: a draft (and a paused or completed) campaign takes no real calls.
  const refused = await worker('/sessions', { dialedNumber: '+15550197731', callerNumber: '+14155550123', room: 'phone-check-draft' });
  assert.equal(refused.data.code, 'campaign_not_running', JSON.stringify(refused.data));
  assert.equal((await call(N + '/campaigns/' + line.data.id, manager, 'PATCH', { status: 'active' })).status, 200);
  const phone = await worker('/sessions', { dialedNumber: '+15550197731', callerNumber: '+14155550123', room: 'phone-check-1' });
  assert.equal(phone.status, 200, JSON.stringify(phone.data));
  assert.match(phone.data.agent.instructions, /Voice check line/);
  assert.equal((await worker('/sessions', { dialedNumber: '+15550197731', room: 'phone-check-1' })).status, 409, 'one session per room');
  const phoneFloor = (await call(N + '/calls', manager)).data;
  assert.ok(phoneFloor.calls.some((item: { customer: string }) => item.customer === '•••-•••-0123'), 'the caller number is masked');
  assert.equal((await worker(`/sessions/${phone.data.sessionId}/events`, { events: [{ type: 'end', reason: 'hung_up' }] }, { 'x-voice-session': phone.data.sessionToken })).status, 200);
  // Paused again: refused, and its queue is free for later tests.
  assert.equal((await call(N + '/campaigns/' + line.data.id, manager, 'PATCH', { status: 'paused' })).status, 200);
  assert.equal((await worker('/sessions', { dialedNumber: '+15550197731', room: 'phone-check-paused' })).data.code, 'campaign_not_running');

  // At most two open test calls per person.
  const open = [await call(N + `/campaigns/${hotline.id}/test-call`, manager, 'POST'), await call(N + `/campaigns/${hotline.id}/test-call`, manager, 'POST')];
  for (const item of open) assert.equal(item.status, 200);
  assert.equal((await call(N + `/campaigns/${hotline.id}/test-call`, manager, 'POST')).status, 429);
  // Answer and hang up both, so later tests start with none open.
  for (const item of open) {
    const token = JSON.parse(JSON.parse(Buffer.from(item.data.token.split('.')[1], 'base64url').toString()).roomConfig.agents[0].metadata).voiceToken;
    const begun = await worker('/sessions', { voiceToken: token, room: item.data.room });
    assert.equal((await worker(`/sessions/${begun.data.sessionId}/events`, { events: [{ type: 'end', reason: 'hung_up' }] }, { 'x-voice-session': begun.data.sessionToken })).status, 200);
  }
  // Put the Gatekeeper and the agent's voice back as they were for the later tests.
  assert.equal((await call(N + '/voice/settings', manager, 'PUT', { inboundAgentId: settingsBefore.inboundAgentId ?? null })).status, 200);
  const restored = (await call(N + `/ai-agents/${analyst.id}/voice`, manager)).data;
  assert.equal((await call(N + `/ai-agents/${analyst.id}/voice`, manager, 'PUT', { direction: analystVoice.direction, profile: analystVoice.profile, version: restored.version })).status, 200);
  if (!analyst.active) assert.equal((await call(N + '/ai-agents/' + analyst.id, manager, 'PATCH', { ...(await agentNamed()), active: false })).status, 200);
});

test('global dialer: admins assign caller IDs and credit, the server enforces countries and balance, per workspace', async () => {
  const admin = await signIn('ns-admin');
  const agent = await signIn('ns-agent');
  const manager = await signIn('ns-manager');
  const beaconAdmin = await signIn('beacon-admin');
  const atlasAgent = await signIn('atlas-agent');
  const northstar = (await call('/me/tenants', admin)).data.find((item: { displayName: string }) => item.displayName.startsWith('Northstar'));
  const beacon = (await call('/me/tenants', beaconAdmin)).data.find((item: { displayName: string }) => item.displayName === 'Beacon CX');
  const atlas = (await call('/me/tenants', atlasAgent)).data.find((item: { displayName: string }) => item.displayName === 'Atlas Support');
  const N = `/tenants/${northstar.id}`;
  const B = `/tenants/${beacon.id}`;

  // Not enabled until an admin turns it on; a plan without the call center has no dialer.
  assert.deepEqual((await call(N + '/dialer', agent)).data, { enabled: false, reason: 'not_enabled' });
  assert.deepEqual((await call(`/tenants/${atlas.id}/dialer`, atlasAgent)).data, { enabled: false, reason: 'plan' });
  assert.equal((await call(N + '/dialer/calls', agent, 'POST', { to: '5550109999', country: '1' })).data.code, 'dialer_not_enabled');

  // Caller IDs are this workspace's synced numbers.
  await call(N + '/telephony/sandbox', admin, 'PUT', { fields: {} });
  await call(N + '/telephony/sandbox/sync', admin, 'POST', {});
  await call(B + '/telephony/sandbox', beaconAdmin, 'PUT', { fields: {} });
  await call(B + '/telephony/sandbox/sync', beaconAdmin, 'POST', {});
  const beaconNumber = (await call(B + '/telephony', beaconAdmin)).data.numbers[0];

  // Only this workspace's admins manage it.
  assert.equal((await call(N + '/dialer/admin', manager)).status, 403);
  assert.equal((await call(N + '/dialer/admin', agent)).status, 403);
  assert.equal((await call(N + '/dialer/admin', beaconAdmin)).status, 404);
  const view = (await call(N + '/dialer/admin', admin)).data;
  assert.equal(view.numbers.length, 3);
  const person = view.people.find((item: { subject: string }) => item.subject === 'ns-agent');
  assert.equal(person.balance, '0.0000');
  assert.equal((await call(`${B}/dialer/accounts/${person.id}`, beaconAdmin, 'PUT', { enabled: true })).status, 404);
  assert.equal((await call(`${N}/dialer/accounts/${person.id}`, admin, 'PUT', { enabled: true, numberIds: [beaconNumber.id] })).data.code, 'invalid_caller_ids');
  const [first, second] = view.numbers;
  assert.equal((await call(`${N}/dialer/accounts/${person.id}`, admin, 'PUT', { enabled: true, numberIds: [first.id], monthlyAllowance: '0' })).status, 200);
  assert.equal((await call(`${N}/dialer/settings`, admin, 'PUT', { currency: 'USD', defaultRate: '0.0200', holdMinutes: 5, rates: [{ prefix: '44', label: 'United Kingdom', rate: '0.0500' }] })).status, 200);
  assert.equal((await call(`${N}/dialer/settings`, admin, 'PUT', { currency: 'usd', defaultRate: '1', holdMinutes: 5, rates: [] })).data.code, 'invalid_currency');

  // No credit, no call.
  const mine = (await call(N + '/dialer', agent)).data;
  assert.equal(mine.enabled, true);
  assert.equal(mine.defaultNumberId, first.id);
  assert.equal((await call(N + '/dialer/calls', agent, 'POST', { to: '(555) 010-9999', country: '1', numberId: first.id })).data.code, 'insufficient_credit');
  assert.equal((await call(`${N}/dialer/accounts/${person.id}/credit`, admin, 'POST', { amount: '1.00', note: 'Starter credit' })).status, 200);
  assert.equal((await call(`${N}/dialer/accounts/${person.id}/credit`, admin, 'POST', { amount: '-5' })).data.code, 'balance_below_zero');
  assert.equal((await call(`${N}/dialer/accounts/${person.id}/credit`, beaconAdmin, 'POST', { amount: '100' })).status, 404);

  // A caller ID not assigned to the person, a bad number.
  assert.equal((await call(N + '/dialer/calls', agent, 'POST', { to: '5550109999', country: '1', numberId: second.id })).data.code, 'caller_id_not_assigned');
  assert.equal((await call(N + '/dialer/calls', agent, 'POST', { to: '12', country: '1', numberId: first.id })).data.code, 'invalid_destination');

  // A domestic call holds 5 minutes, shows on the floor, and charges one started minute.
  const started = await call(N + '/dialer/calls', agent, 'POST', { to: '(555) 010-9999', country: '1', numberId: first.id });
  assert.equal(started.status, 200, JSON.stringify(started.data));
  assert.equal(started.data.active.destination, '+15550109999');
  assert.equal(started.data.balance, '0.9000');
  assert.ok((await call(N + '/calls', manager)).data.calls.some((item: { customer: string; status: string }) => item.customer === '+1 ••• 9999' && item.status === 'active'));
  assert.equal((await call(N + '/dialer/calls', agent, 'POST', { to: '5550108888', country: '1', numberId: first.id })).data.code, 'call_in_progress');
  assert.equal((await call(`${N}/dialer/calls/${started.data.active.id}/hangup`, manager, 'POST', {})).status, 404);
  const ended = await call(`${N}/dialer/calls/${started.data.active.id}/hangup`, agent, 'POST', {});
  assert.equal(ended.data.active, null);
  assert.equal(ended.data.recent[0].charge, '0.0200');
  assert.equal(ended.data.balance, '0.9800');

  // International: off by default, then limited to the countries an admin picks, at that country's rate.
  const london = { to: '011 44 20 7946 0958', country: '1', numberId: first.id };
  assert.equal((await call(N + '/dialer/calls', agent, 'POST', london)).data.code, 'international_not_allowed');
  await call(`${N}/dialer/accounts/${person.id}`, admin, 'PUT', { enabled: true, numberIds: [first.id], international: true, countries: ['33'] });
  assert.equal((await call(N + '/dialer/calls', agent, 'POST', london)).data.code, 'country_not_allowed');
  await call(`${N}/dialer/accounts/${person.id}`, admin, 'PUT', { enabled: true, numberIds: [first.id], international: true, countries: ['44'] });
  const abroad = await call(N + '/dialer/calls', agent, 'POST', london);
  assert.equal(abroad.status, 200, JSON.stringify(abroad.data));
  assert.equal(abroad.data.active.destination, '+442079460958');
  assert.equal(abroad.data.active.international, true);
  assert.equal(abroad.data.active.rate, '0.0500');
  assert.equal((await call(`${N}/dialer/calls/${abroad.data.active.id}/hangup`, agent, 'POST', {})).data.balance, '0.9300');

  // A rate the balance cannot cover for the hold is refused.
  await call(`${N}/dialer/settings`, admin, 'PUT', { currency: 'USD', defaultRate: '0.0200', holdMinutes: 5, rates: [{ prefix: '44', label: 'United Kingdom', rate: '1' }] });
  assert.equal((await call(N + '/dialer/calls', agent, 'POST', london)).data.code, 'insufficient_credit');

  // Beacon's admin sees none of it.
  const beaconView = (await call(B + '/dialer/admin', beaconAdmin)).data;
  assert.ok(!beaconView.people.some((item: { id: string; balance: string }) => item.id === person.id && item.balance !== '0.0000'));
  assert.equal(beaconView.rates.length, 0);

  for (const [path, cookie] of [[N, admin], [B, beaconAdmin]] as const) assert.equal((await call(path + '/telephony/sandbox', cookie, 'DELETE', {})).status, 200);
  assert.deepEqual((await call(N + '/dialer', agent)).data.callerIds, []);
});

test('voice agents: a Gatekeeper and campaign agents speak from the standard profile; outbound only in campaigns; simulator', async () => {
  const secret = process.env.VOICE_AGENT_SECRET ?? '';
  const admin = await signIn('ns-admin');
  const manager = await signIn('ns-manager');
  const beaconAdmin = await signIn('beacon-admin');
  const [northstar] = (await call('/me/tenants', admin)).data;
  const N = '/tenants/' + northstar.id;
  const beacon = (await call('/me/tenants', beaconAdmin)).data[0];
  const worker = async (body: unknown) => {
    const res = await fetch(origin + '/api/voice/worker/sessions', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  const dispatched = (token: string) => JSON.parse(JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()).roomConfig.agents[0].metadata).voiceToken;
  // A person may have two open tests, so each one ends before the next starts.
  const end = async (started: { data: { sessionId: string; sessionToken: string } }) => {
    const res = await fetch(origin + `/api/voice/worker/sessions/${started.data.sessionId}/events`, { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}`, 'x-voice-session': started.data.sessionToken },
      body: JSON.stringify({ events: [{ type: 'end', reason: 'hung_up' }] }) });
    assert.equal(res.status, 200);
  };

  // Settings are admin only. Vapi can be chosen (its own test covers it); this test runs on LiveKit.
  assert.equal((await call(N + '/voice/settings', manager)).status, 403);
  const settings = (await call(N + '/voice/settings', admin)).data;
  assert.equal(settings.backend, 'livekit');
  assert.ok(settings.backends.some((item: { key: string; supported: boolean }) => item.key === 'vapi' && item.supported));
  assert.equal((await call(N + '/voice/settings', admin, 'PUT', { backend: 'nope' })).data.code, 'invalid_voice_backend');
  assert.equal((await call(N + '/voice/settings', admin, 'PUT', { backend: 'livekit', outboundTrunk: 'not a trunk!' })).status, 400);

  // One click makes the Gatekeeper: an assistant with an inbound profile, set as the default inbound agent.
  let gatekeeper = settings.inboundAgentId;
  if (!gatekeeper) {
    const made = await call(N + '/voice/gatekeeper', admin, 'POST');
    assert.equal(made.status, 200, JSON.stringify(made.data));
    gatekeeper = made.data.inboundAgentId;
    assert.equal(made.data.created.id, gatekeeper);
  }
  // The seed gives Northstar its Gatekeeper (scripts/seed-ai-agents.ts); a second one is refused either way.
  assert.equal((await call(N + '/voice/gatekeeper', admin, 'POST')).data.code, 'gatekeeper_exists');
  const voice = (await call(N + `/ai-agents/${gatekeeper}/voice`, admin)).data;
  if (settings.inboundAgentId) assert.match(voice.profile.inbound.greeting, /Northstar Contact Solutions/);
  assert.equal(voice.direction, 'inbound');
  assert.equal(voice.gatekeeper, true);
  assert.equal(voice.profile.schema, 'cc.voice-agent/v1');
  // the Assistants list shows voice agents as ordinary rows, marking the Gatekeeper.
  const layer = (await call(N + '/ai-agents', admin)).data;
  assert.equal(layer.hasGatekeeper, true);
  const gatekeeperAgent = layer.agents.find((agent: { id: string }) => agent.id === gatekeeper);
  assert.ok(gatekeeperAgent, 'the Gatekeeper appears in the Assistants list');
  // The seeded Gatekeeper exists from the start, so earlier tests may have switched it off; only an active agent takes calls.
  if (!gatekeeperAgent.active) {
    const full = (await call(N + `/ai-agents/${gatekeeperAgent.slug}`, admin)).data.agent;
    assert.equal((await call(N + `/ai-agents/${gatekeeper}`, admin, 'PATCH', { ...full, active: true })).status, 200);
  }
  assert.deepEqual(gatekeeperAgent.voice, { direction: 'inbound', gatekeeper: true, vapiAssistantName: null });
  assert.ok(layer.agents.filter((agent: { voice: { gatekeeper: boolean } }) => agent.voice.gatekeeper).length === 1);
  assert.equal((await call(N + `/ai-agents/${gatekeeper}/voice`, manager)).status, 403);
  assert.ok([403, 404].includes((await call(`/tenants/${beacon.id}/ai-agents/${gatekeeper}/voice`, beaconAdmin)).status), 'another workspace cannot read it');

  // The profile is validated, versioned, and the Gatekeeper must keep answering inbound calls.
  const layerAgent = (await call(N + `/ai-agents/${gatekeeperAgent.slug}`, admin)).data.agent;
  const updatedAgent = await call(N + `/ai-agents/${gatekeeper}`, admin, 'PATCH', { ...layerAgent, instructions: sharedInstructions });
  assert.equal(updatedAgent.status, 200, JSON.stringify(updatedAgent.data));
  // No greeting of its own, so the opening line comes from the new name (the seeded Gatekeeper has one).
  const profile = { ...voice.profile, identity: { name: 'Gwen', role: 'the front desk' }, inbound: { greeting: '' },
    outbound: { ...voice.profile.outbound, opening: 'Hi, Gwen from Northstar here.' } };
  assert.equal((await call(N + `/ai-agents/${gatekeeper}/voice`, admin, 'PUT', { direction: 'inbound', profile: { ...profile, tone: 'shouty' }, version: voice.version })).status, 400);
  assert.equal((await call(N + `/ai-agents/${gatekeeper}/voice`, admin, 'PUT', { direction: 'outbound', profile, version: voice.version })).data.code, 'gatekeeper_needs_inbound');
  const saved = await call(N + `/ai-agents/${gatekeeper}/voice`, admin, 'PUT', { direction: 'both', profile, version: voice.version });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.version, voice.version + 1);
  assert.match(saved.data.preview.inbound.instructions, new RegExp(sharedInstructions));
  assert.match(saved.data.preview.outbound.greeting, /Gwen from Northstar/);
  assert.equal((await call(N + `/ai-agents/${gatekeeper}/voice`, admin, 'PUT', { direction: 'both', profile, version: voice.version })).data.code, 'agent_changed');

  // Text simulator: the opening line first, then the agent's model answers in character.
  const opening = await call(N + `/ai-agents/${gatekeeper}/voice/simulate`, admin, 'POST', { direction: 'inbound', turns: [] });
  assert.equal(opening.status, 200, JSON.stringify(opening.data));
  assert.match(opening.data.reply, /Gwen/);
  const streamResponse = await fetch(origin + '/api' + N + `/ai-agents/${gatekeeper}/voice/simulate`, {
    method: 'POST',
    headers: { cookie: admin, origin, 'content-type': 'application/json', 'x-dashboard-action': '1', accept: 'application/x-ndjson' },
    body: JSON.stringify({ direction: 'inbound', turns: [
      { role: 'assistant', content: opening.data.reply }, { role: 'user', content: 'When are you open?' },
    ] }),
  });
  assert.equal(streamResponse.status, 200);
  assert.match(streamResponse.headers.get('content-type') ?? '', /application\/x-ndjson/);
  const streamEvents = (await streamResponse.text()).trim().split('\n').map((line) => JSON.parse(line) as { type: string; text?: string; result?: { reply: string } });
  const streamedParts = streamEvents.filter((event) => event.type === 'text');
  assert.ok(streamedParts.length > 1, 'the agent response should arrive in multiple text chunks');
  const finalEvent = streamEvents.find((event) => event.type === 'done');
  assert.ok(finalEvent?.result, 'the stream should include its final reply');
  const reply = { status: streamResponse.status, data: finalEvent.result };
  assert.ok(reply.data.reply.length > 0);
  // Ollama as the agent chat backend runs the simulator too, with the same compiled profile. As the default it
  // answers first, and a failing default hands back to the agent's own model; as the fallback it stays out of the
  // way while the primary works.
  const llmMock = process.env.MOCK_ANTHROPIC_URL ?? 'http://127.0.0.1:4181';
  const ollamaRequests = async () => ((await (await fetch(llmMock + '/log')).json()) as { format?: string; messages?: { content: string }[] }[]).filter((item) => item.format === 'ollama');
  const ollamaBefore = (await call(N + '/integrations', admin)).data.providers.find((item: { provider: string }) => item.provider === 'ollama');
  const useOllama = (useAs: string | null, model = 'llama-test') => call(N + '/integrations/ollama', admin, 'PUT', { model, endpoint: llmMock, useAs });
  const simulateTurn = () => call(N + `/ai-agents/${gatekeeper}/voice/simulate`, admin, 'POST', { direction: 'inbound',
    turns: [{ role: 'assistant', content: opening.data.reply }, { role: 'user', content: 'When are you open?' }] });
  assert.equal((await useOllama('default')).status, 200);
  const onOllama = await simulateTurn();
  assert.equal(onOllama.status, 200, JSON.stringify(onOllama.data));
  assert.equal(onOllama.data.model, 'Ollama · llama-test');
  assert.match(onOllama.data.reply, /Ollama llama-test here/);
  assert.ok((await ollamaRequests()).at(-1)!.messages![0]!.content.includes(sharedInstructions), 'the compiled profile reaches Ollama');
  assert.equal((await useOllama('default', 'failing-model')).status, 200);
  const handedBack = await simulateTurn();
  assert.equal(handedBack.status, 200, JSON.stringify(handedBack.data));
  assert.doesNotMatch(handedBack.data.model, /Ollama/);
  assert.equal((await useOllama('fallback')).status, 200);
  const ollamaCount = (await ollamaRequests()).length;
  const primaryAnswer = await simulateTurn();
  assert.doesNotMatch(primaryAnswer.data.model, /Ollama/);
  assert.equal((await ollamaRequests()).length, ollamaCount, 'the fallback is not called while the primary answers');
  if (ollamaBefore?.configured) assert.equal((await call(N + '/integrations/ollama', admin, 'PUT', { model: ollamaBefore.model, endpoint: ollamaBefore.endpoint, useAs: ollamaBefore.useAs })).status, 200);
  else assert.equal((await call(N + '/integrations/ollama', admin, 'DELETE', {})).status, 200);

  // Assistants are channel-agnostic: one without a voice profile is simulated as a text chat (no direction, no
  // opening line, the person writes first), not refused as a call in the wrong direction.
  const chatOnly = (await call(N + '/ai-agents', admin)).data.agents.find((item: { voice: { direction: string | null } }) => !item.voice.direction);
  assert.ok(chatOnly, 'the seed has a chat-only assistant');
  const chatAt = N + `/ai-agents/${chatOnly.id}/voice/simulate`;
  assert.equal((await call(chatAt, admin, 'POST', { direction: 'inbound', turns: [{ role: 'user', content: 'Hello?' }] })).status, 409,
    'as a call it still needs a voice profile');
  const chatPrompt = await call(chatAt, admin, 'POST', { channel: 'chat', preview: true, turns: [] });
  assert.equal(chatPrompt.status, 200, JSON.stringify(chatPrompt.data));
  assert.equal(chatPrompt.data.greeting, '');
  assert.match(chatPrompt.data.instructions, /working in a text chat/);
  // Call lines and typed turns are one conversation: a side's neighbouring lines join up before the model sees them.
  const chatReply = await call(chatAt, admin, 'POST', { channel: 'chat', turns: [
    { role: 'user', content: 'Hi.' }, { role: 'user', content: 'What can you do?' }, { role: 'assistant', content: 'Plenty.' }, { role: 'user', content: 'Show me.' }] });
  assert.equal(chatReply.status, 200, JSON.stringify(chatReply.data));
  assert.ok(chatReply.data.reply);
  assert.equal((await call(chatAt, admin, 'POST', { channel: 'chat', turns: [] })).status, 400, 'in a chat the person writes first');
  assert.equal((await call(chatAt, admin, 'POST', { channel: 'fax', turns: [] })).status, 400);

  assert.equal((await call(N + `/ai-agents/${gatekeeper}/voice/simulate`, admin, 'POST', { direction: 'sideways', turns: [] })).status, 400);
  assert.equal((await call(N + `/ai-agents/${gatekeeper}/voice/simulate`, manager, 'POST', { direction: 'inbound', turns: [] })).status, 403);

  // Campaign setup simulation is available to its manager and compiles the saved campaign context.
  const campaignBoard = (await call(N + '/campaigns', manager)).data;
  const simulationCampaign = (await call(N + '/campaigns', manager, 'POST', {
    name: 'Voice simulation fixture', direction: 'inbound', queueId: campaignBoard.queues[0].id,
    agentMode: 'ai', number: '+15550109998',
  })).data;
  const campaignSlug = (await call(N + '/campaigns', manager)).data.campaigns.find((item: { id: string }) => item.id === simulationCampaign.id).slug;
  const ownCampaign = (await call(N + '/campaigns/' + campaignSlug, manager)).data;
  const simulationSetup = { ...ownCampaign.setup, objective: 'Collect feedback about the new support process.',
    script: 'Ask how quickly the caller reached the right team.' };
  assert.equal((await call(N + `/campaigns/${simulationCampaign.id}/setup`, manager, 'PUT', simulationSetup)).status, 200);
  assert.equal((await call(N + `/campaigns/${simulationCampaign.id}/voice-agent`, manager, 'PUT', { agentId: gatekeeper })).status, 200);
  // The simulator's "View prompt": the one compiled prompt a call gets, without a model call.
  const compiledPrompt = await call(N + `/ai-agents/${gatekeeper}/voice/simulate`, manager, 'POST',
    { campaignId: simulationCampaign.id, direction: 'inbound', turns: [], preview: true });
  assert.equal(compiledPrompt.status, 200, JSON.stringify(compiledPrompt.data));
  assert.match(compiledPrompt.data.instructions, /Collect feedback about the new support process/);
  assert.match(compiledPrompt.data.greeting, /Gwen/);
  assert.equal(compiledPrompt.data.reply, undefined);
  const campaignOpening = await call(N + `/ai-agents/${gatekeeper}/voice/simulate`, manager, 'POST',
    { campaignId: simulationCampaign.id, direction: 'inbound', turns: [] });
  assert.equal(campaignOpening.status, 200, JSON.stringify(campaignOpening.data));
  assert.match(campaignOpening.data.reply, /Gwen/);
  const mock = process.env.MOCK_ANTHROPIC_URL ?? 'http://127.0.0.1:4181';
  const beforeCampaignReply = (await (await fetch(mock + '/log')).json() as unknown[]).length;
  const campaignReply = await call(N + `/ai-agents/${gatekeeper}/voice/simulate`, manager, 'POST', { campaignId: simulationCampaign.id, direction: 'inbound',
    turns: [{ role: 'assistant', content: campaignOpening.data.reply }, { role: 'user', content: 'What should I ask?' }] });
  assert.equal(campaignReply.status, 200, JSON.stringify(campaignReply.data));
  const providerRequests = (await (await fetch(mock + '/log')).json() as unknown[]).slice(beforeCampaignReply);
  assert.ok(JSON.stringify(providerRequests).includes('Collect feedback about the new support process.'));
  assert.equal((await call(N + `/ai-agents/${gatekeeper}/voice/simulate`, manager, 'POST',
    { campaignId: simulationCampaign.id, direction: 'outbound', turns: [] })).data.code, 'campaign_direction_mismatch');
  assert.equal((await call(N + `/ai-agents/00000000-0000-4000-8000-000000000099/voice/simulate`, manager, 'POST',
    { campaignId: simulationCampaign.id, direction: 'inbound', turns: [] })).data.code, 'voice_agent_not_selected');
  const otherCampaign = campaignBoard.campaigns.find((item: { canEdit: boolean }) => !item.canEdit);
  assert.ok(otherCampaign, 'a campaign managed by another person exists');
  assert.equal((await call(N + `/ai-agents/${gatekeeper}/voice/simulate`, manager, 'POST',
    { campaignId: otherCampaign.id, direction: otherCampaign.direction, turns: [] })).status, 403);
  assert.equal((await call(N + `/campaigns/${simulationCampaign.id}/voice-agent`, manager, 'PUT', { agentId: null })).status, 200);

  // Voice simulator: a browser session for the agent alone, which the worker starts from the agent's profile.
  const test = await call(N + `/ai-agents/${gatekeeper}/voice/test`, admin, 'POST', { direction: 'outbound' });
  assert.equal(test.status, 200, JSON.stringify(test.data));
  const agentSession = await worker({ voiceToken: dispatched(test.data.token), room: test.data.room });
  assert.equal(agentSession.status, 200, JSON.stringify(agentSession.data));
  assert.equal(agentSession.data.agent.name, 'Gwen');
  assert.equal(agentSession.data.agent.direction, 'outbound');
  assert.match(agentSession.data.agent.greeting, /Gwen from Northstar/);
  assert.match(agentSession.data.agent.instructions, /placing an outbound phone call/);
  assert.doesNotMatch(agentSession.data.agent.instructions, /campaign/i);
  await end(agentSession);

  // An inbound campaign without its own agent is answered by the Gatekeeper, with the campaign as context.
  const board = (await call(N + '/campaigns', admin)).data;
  const hotline = board.campaigns.find((item: { name: string }) => item.name === 'Billing hotline');
  const inboundTest = await call(N + `/campaigns/${hotline.id}/test-call`, admin, 'POST');
  assert.equal(inboundTest.status, 200, JSON.stringify(inboundTest.data));
  const inbound = await worker({ voiceToken: dispatched(inboundTest.data.token), room: inboundTest.data.room });
  assert.equal(inbound.data.agent.name, 'Gwen');
  assert.match(inbound.data.agent.instructions, /Billing hotline/);
  assert.match(inbound.data.agent.instructions, /answering an inbound phone call/);
  await end(inbound);

  // Outbound campaigns pick their agent; there is no workspace default for outbound.
  const outbound = board.campaigns.find((item: { direction: string; agentMode: string }) => item.direction === 'outbound' && item.agentMode !== 'human');
  assert.ok(outbound, 'an outbound AI campaign exists');
  const detail = (await call(N + '/campaigns/' + outbound.slug, admin)).data;
  assert.equal(detail.voice.gatekeeper, null, 'outbound campaigns never fall back to the Gatekeeper');
  assert.equal(detail.voice.phoneTest, true);
  const picked = await call(N + `/campaigns/${outbound.id}/voice-agent`, admin, 'PUT', { agentId: gatekeeper });
  assert.equal(picked.status, 200, JSON.stringify(picked.data));
  assert.equal(picked.data.agentId, gatekeeper);
  const outTest = await call(N + `/campaigns/${outbound.id}/test-call`, admin, 'POST');
  assert.equal(outTest.status, 200, JSON.stringify(outTest.data));
  const out = await worker({ voiceToken: dispatched(outTest.data.token), room: outTest.data.room });
  assert.equal(out.data.agent.direction, 'outbound');
  assert.match(out.data.agent.greeting, /Gwen from Northstar/);
  await end(out);
  // While a campaign relies on it for outbound, the agent cannot drop that direction.
  const current = (await call(N + `/ai-agents/${gatekeeper}/voice`, admin)).data;
  assert.equal((await call(N + `/ai-agents/${gatekeeper}/voice`, admin, 'PUT', { direction: 'inbound', profile, version: current.version })).data.code, 'voice_agent_in_use');

  // Call my phone: admins only, a SIP trunk first, E.164 numbers, and never a do-not-call number.
  assert.equal((await call(N + `/campaigns/${outbound.id}/phone-test`, manager, 'POST', { phone: '+15550100000' })).status, 403);
  assert.equal((await call(N + `/campaigns/${outbound.id}/phone-test`, admin, 'POST', { phone: '555' })).data.code, 'invalid_test_phone');
  assert.equal((await call(N + `/campaigns/${outbound.id}/phone-test`, admin, 'POST', { phone: '+15550100000' })).data.code, 'outbound_trunk_missing');
  assert.equal((await call(N + `/campaigns/${hotline.id}/phone-test`, admin, 'POST', { phone: '+15550100000' })).data.code, 'outbound_trunk_missing');

  // Clean up: the campaign goes back to the workspace default.
  assert.equal((await call(N + `/campaigns/${outbound.id}/voice-agent`, admin, 'PUT', { agentId: null })).data.agentId, null);

  // Settings saves are partial: saving the Gatekeeper leaves the agent name alone, and the other way round.
  assert.equal((await call(N + '/voice/settings', admin, 'PUT', { agentName: 'northstar-voice' })).data.worker.agentName, 'northstar-voice');
  assert.equal((await call(N + '/voice/settings', admin, 'PUT', { inboundAgentId: gatekeeper })).data.worker.agentName, 'northstar-voice');
  assert.equal((await call(N + '/voice/settings', admin, 'PUT', { agentName: 'no spaces' })).data.code, 'invalid_agent_name');
  assert.equal((await call(N + '/voice/settings', admin)).data.inboundAgentId, gatekeeper);

  // Bring your own LiveKit: a workspace's own worker gets its own credential, shown once, limited to that workspace.
  assert.equal((await call(N + '/voice/worker-secret', manager, 'POST')).status, 403);
  const minted = await call(N + '/voice/worker-secret', admin, 'POST');
  assert.equal(minted.status, 200, JSON.stringify(minted.data));
  const own = minted.data.secret as string;
  assert.ok(own.length >= 32);
  const reread = (await call(N + '/voice/settings', admin)).data;
  assert.equal(reread.worker.credential, true);
  assert.equal(reread.worker.hint, own.slice(-4));
  assert.equal(reread.worker.seenAt, null);
  assert.ok(!JSON.stringify(reread).includes(own), 'the credential is never shown again');
  const scoped = async (path: string, body: unknown, key: string, workspace: string, headers: Record<string, string> = {}) => {
    const res = await fetch(origin + '/api/voice/worker' + path, { method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, 'x-voice-workspace': workspace, ...headers } });
    return { status: res.status, data: await res.json() };
  };
  assert.equal((await scoped('/ping', {}, own, beacon.id)).status, 401, 'the credential belongs to one workspace');
  assert.equal((await scoped('/ping', {}, own.slice(0, -1) + (own.endsWith('A') ? 'B' : 'A'), northstar.id)).status, 401);
  assert.equal((await scoped('/ping', {}, secret, northstar.id)).status, 401, 'the platform secret is not a workspace credential');
  assert.equal((await scoped('/ping', {}, own, northstar.id)).status, 200);
  assert.ok((await call(N + '/voice/settings', admin)).data.worker.seenAt, 'the check-in shows as verified');

  // The scoped worker answers its own workspace's sessions only.
  const beaconCredential = (await call(`/tenants/${beacon.id}/voice/worker-secret`, beaconAdmin, 'POST')).data.secret as string;
  const ownTest = await call(N + `/ai-agents/${gatekeeper}/voice/test`, admin, 'POST', { direction: 'inbound' });
  assert.equal(ownTest.status, 200, JSON.stringify(ownTest.data));
  const ownToken = dispatched(ownTest.data.token);
  assert.equal((await scoped('/sessions', { voiceToken: ownToken, room: ownTest.data.room }, beaconCredential, beacon.id)).status, 403);
  assert.equal((await scoped('/sessions', { dialedNumber: '+15550197731', room: 'byo-phone-1' }, beaconCredential, beacon.id)).status, 404,
    'another workspace\'s number is refused');
  const ownSession = await scoped('/sessions', { voiceToken: ownToken, room: ownTest.data.room }, own, northstar.id);
  assert.equal(ownSession.status, 200, JSON.stringify(ownSession.data));
  assert.equal((await scoped(`/sessions/${ownSession.data.sessionId}/events`, { events: [{ type: 'end', reason: 'hung_up' }] }, beaconCredential, beacon.id,
    { 'x-voice-session': ownSession.data.sessionToken })).status, 403);
  assert.equal((await scoped(`/sessions/${ownSession.data.sessionId}/events`, { events: [{ type: 'end', reason: 'hung_up' }] }, own, northstar.id,
    { 'x-voice-session': ownSession.data.sessionToken })).status, 200);

  // Revoking stops the worker; both workspaces are cleaned up.
  assert.equal((await call(N + '/voice/worker-secret', admin, 'DELETE')).data.worker.credential, false);
  assert.equal((await scoped('/ping', {}, own, northstar.id)).status, 401);
  assert.equal((await call(`/tenants/${beacon.id}/voice/worker-secret`, beaconAdmin, 'DELETE')).status, 200);
  assert.equal((await call(N + '/voice/settings', admin, 'PUT', { agentName: null })).data.worker.agentName, null);
});

test('vapi: a workspace links its own Vapi assistants; numbers, webhooks and phone tests drive calls, transcripts and costs', async () => {
  const admin = await signIn('ns-admin');
  const manager = await signIn('ns-manager');
  const beaconAdmin = await signIn('beacon-admin');
  const northstar = (await call('/me/tenants', admin)).data.find((item: { displayName: string }) => item.displayName.startsWith('Northstar'));
  const beacon = (await call('/me/tenants', beaconAdmin)).data.find((item: { displayName: string }) => item.displayName === 'Beacon CX');
  const N = '/tenants/' + northstar.id;
  const mock = process.env.MOCK_ANTHROPIC_URL ?? 'http://127.0.0.1:4181';
  const webhookSecret = 'vapi-check-webhook-secret-0123';
  const hook = async (url: string, message: unknown, secret = webhookSecret) => {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-vapi-secret': secret }, body: JSON.stringify({ message }) });
    return { status: res.status, data: await res.json() };
  };

  // Connect the workspace's own Vapi account (Telephony row) and sync its numbers.
  const saveVapi = (fields: Record<string, string>) => call(N + '/telephony/vapi', admin, 'PUT', { fields });
  const secretField = (result: Awaited<ReturnType<typeof saveVapi>>) => result.data.providers
    .find((item: { provider: string }) => item.provider === 'vapi').fields
    .find((field: { key: string }) => field.key === 'webhookSecret');
  const generated = await saveVapi({ apiKey: 'vapi-check-key-0123456789' });
  assert.equal(generated.status, 200);
  assert.match(secretField(generated).hint4, /^[0-9a-f]{4}$/);
  assert.equal(secretField(generated).value, null);
  assert.equal(secretField(await saveVapi({ apiKey: 'vapi-check-key-0123456789' })).hint4, secretField(generated).hint4);
  const connected = await saveVapi({ webhookSecret });
  assert.equal(connected.status, 200, JSON.stringify(connected.data));
  const webhookUrl = connected.data.providers.find((item: { provider: string }) => item.provider === 'vapi').webhookUrl as string;
  assert.equal((await call(N + '/telephony/vapi/test', admin, 'POST', {})).data.ok, true);
  assert.equal((await call(N + '/telephony/vapi/sync', admin, 'POST', {})).data.synced, 1);
  const line = (await call(N + '/telephony', admin)).data.numbers.find((item: { e164: string }) => item.e164 === '+15550100777');
  assert.ok(line, 'the Vapi number is synced');

  // Vapi is a backend now; its readiness is admin only and per workspace.
  assert.equal((await call(N + '/voice/settings', admin, 'PUT', { backend: 'vapi' })).data.backend, 'vapi');
  assert.equal((await call(N + '/voice/vapi', manager)).status, 403);
  assert.equal((await call(`/tenants/${beacon.id}/voice/vapi`, beaconAdmin)).data.connected, false);
  let status = (await call(N + '/voice/vapi', admin)).data;
  assert.equal(status.connected, true);
  assert.equal(status.numbers.length, 1);
  assert.equal((await call(N + '/voice/vapi', admin, 'PUT', { numberId: '00000000-0000-4000-8000-000000000000' })).data.code, 'invalid_vapi_number');
  assert.equal((await call(N + '/voice/vapi', admin, 'PUT', { numberId: line.id })).data.defaultNumberId, line.id);

  // An assistant links an assistant from the workspace's own Vapi account.
  const gatekeeper = (await call(N + '/voice/settings', admin)).data.inboundAgentId as string;
  assert.ok(gatekeeper, 'the voice agents test made a Gatekeeper');
  const listed = await call(N + `/ai-agents/${gatekeeper}/voice/vapi`, admin);
  assert.equal(listed.status, 200, JSON.stringify(listed.data));
  assert.deepEqual(listed.data.assistants.map((item: { id: string }) => item.id), ['asst_check_1', 'asst_check_2']);
  assert.ok(!JSON.stringify(listed.data).includes('concierge built in Vapi'), 'the tenant’s prompt is never sent to the browser');
  assert.equal((await call(N + `/ai-agents/${gatekeeper}/voice/vapi`, manager)).status, 403);
  assert.ok([403, 404].includes((await call(`/tenants/${beacon.id}/ai-agents/${gatekeeper}/voice/vapi`, beaconAdmin, 'PUT', { assistantId: 'asst_check_1' })).status));
  assert.equal((await call(N + `/ai-agents/${gatekeeper}/voice/vapi`, admin, 'PUT', { assistantId: 'asst_missing' })).data.code, 'vapi_assistant_not_found');
  const linked = await call(N + `/ai-agents/${gatekeeper}/voice/vapi`, admin, 'PUT', { assistantId: 'asst_check_1' });
  assert.equal(linked.data.assistantId, 'asst_check_1');
  assert.equal(linked.data.assistantName, 'Check concierge');
  status = (await call(N + '/voice/vapi', admin)).data;
  assert.equal(status.linkedAgents, 1);

  // "Create in Vapi" makes an assistant from a template (model, tools and voice; never its prompt) and links it.
  const createPath = N + `/ai-agents/${gatekeeper}/voice/vapi`;
  assert.equal((await call(createPath, manager, 'POST', { templateId: 'asst_check_1' })).status, 403);
  assert.ok([403, 404].includes((await call(`/tenants/${beacon.id}/ai-agents/${gatekeeper}/voice/vapi`, beaconAdmin, 'POST', {})).status));
  assert.equal((await call(createPath, admin, 'POST', { templateId: 'not an id!' })).data.code, 'invalid_vapi_assistant');
  const created = await call(createPath, admin, 'POST', { templateId: 'asst_check_1' });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.match(created.data.assistantId, /^asst_created_/);
  const sent = (await (await fetch(mock + '/bridge-log')).json()).findLast((entry: any) => entry.url === '/vapi/assistant').body;
  assert.ok(sent.name.length <= 40);
  assert.equal(created.data.assistantName, sent.name);
  assert.equal(sent.model.model, 'gpt-4o');
  assert.deepEqual(sent.model.toolIds, ['tool_lookup_order']);
  assert.equal(sent.voice.voiceId, 'check-voice');
  assert.doesNotMatch(JSON.stringify(sent), /concierge built in Vapi/, 'the template’s prompt is not copied');
  // Back to the listed assistant for the rest of the test.
  assert.equal((await call(createPath, admin, 'PUT', { assistantId: 'asst_check_1' })).data.assistantId, 'asst_check_1');

  // Inbound: the number (routed to a queue) has no assistant in Vapi, so Vapi asks; the Gatekeeper's assistant
  // receives the shared assistant instructions, replacing its own prompt while keeping its tools.
  const queueId = (await call(N + '/telephony', admin)).data.targets.queues[0].id as string;
  assert.equal((await call(`${N}/telephony/numbers/${line.id}`, admin, 'PUT', { queueId })).status, 200);
  const inboundCall = { id: 'call_check_in_1', type: 'inboundPhoneCall', phoneNumberId: 'pn_check_1', customer: { number: '+15550109876' } };
  assert.equal((await hook(webhookUrl, { type: 'assistant-request', call: inboundCall }, 'wrong-secret-0123456789')).status, 401);
  const answer = await hook(webhookUrl, { type: 'assistant-request', call: inboundCall });
  assert.equal(answer.status, 200, JSON.stringify(answer.data));
  assert.equal(answer.data.assistantId, 'asst_check_1');
  const overrides = answer.data.assistantOverrides;
  assert.deepEqual(overrides.model.toolIds, ['tool_lookup_order']);
  assert.equal(overrides.model.provider, 'openai');
  assert.match(overrides.model.messages[0].content, /^You are Gwen, the front desk, a voice agent for Northstar/);
  assert.match(overrides.model.messages[0].content, new RegExp(sharedInstructions));
  assert.doesNotMatch(overrides.model.messages[0].content, /concierge built in Vapi/);
  assert.match(overrides.firstMessage, /Gwen/);
  assert.equal(overrides.variableValues, undefined, 'campaign and workspace context is compiled into the shared instruction');
  assert.ok(!JSON.stringify(overrides).includes('9876'), 'no customer number in the overrides');
  assert.equal(overrides.server, undefined, 'never a server override');

  // Answered, then the end-of-call report: the call is on the floor, then ended with its transcript and cost, once.
  assert.equal((await hook(webhookUrl, { type: 'status-update', status: 'in-progress', call: inboundCall })).status, 200);
  const report = { type: 'end-of-call-report', endedReason: 'customer-ended-call', cost: 0.42, call: inboundCall,
    artifact: { messages: [{ role: 'system', message: 'prompt' }, { role: 'bot', message: 'Thanks for calling, this is Gwen.' }, { role: 'user', message: 'Where is my order?' }] } };
  assert.equal((await hook(webhookUrl, report)).status, 200);
  assert.equal((await hook(webhookUrl, report)).status, 200, 'a repeated report is harmless');
  const records = (await call(N + '/call-records?range=today', admin)).data.records as { source: string; charge: number | null; endReason: string | null; customer: string; outcome: string }[];
  const vapiCall = records.find((row) => row.source === 'vapi');
  {
    assert.ok(vapiCall, 'the Vapi call is in Call records');
    assert.equal(vapiCall!.charge, 0.42);
    assert.equal(vapiCall!.endReason, 'customer-ended-call');
    assert.equal(vapiCall!.outcome, 'answered');
    assert.ok(!vapiCall!.customer.includes('9876') || vapiCall!.customer.includes('•'), 'the caller stays masked');
  }

  // Outbound: "Call my phone" goes through Vapi from the default number, with the linked assistant.
  const board = (await call(N + '/campaigns', admin)).data;
  const outbound = board.campaigns.find((item: { direction: string; agentMode: string }) => item.direction === 'outbound' && item.agentMode !== 'human');
  const detail = (await call(N + '/campaigns/' + outbound.slug, admin)).data;
  assert.equal(detail.voice.backend, 'vapi');
  assert.equal(detail.voice.trunk, true, 'Vapi needs no SIP trunk');
  assert.equal((await call(N + `/campaigns/${outbound.id}/phone-test`, admin, 'POST', { phone: '+15550100000' })).data.code, 'vapi_assistant_missing');
  assert.equal((await call(N + `/campaigns/${outbound.id}/voice-agent`, admin, 'PUT', { agentId: gatekeeper })).status, 200);
  assert.deepEqual((await call(N + `/campaigns/${outbound.id}/test-call`, admin, 'POST')).data, { provider: 'vapi', url: 'https://vapi.daily.co/check-web-call' });
  const dialed = await call(N + `/campaigns/${outbound.id}/phone-test`, admin, 'POST', { phone: '+15550100000' });
  assert.equal(dialed.status, 200, JSON.stringify(dialed.data));
  assert.equal(dialed.data.status, 'ringing');
  const placed = (await (await fetch(mock + '/vapi-log')).json()).at(-1);
  assert.equal(placed.assistantId, 'asst_check_1');
  assert.equal(placed.phoneNumberId, 'pn_check_1');
  assert.deepEqual(placed.customer, { number: '+15550100000' });
  assert.ok(placed.assistantOverrides.model.messages[0].content.includes(`This call belongs to the campaign "${outbound.name}"`));
  assert.equal(placed.assistantOverrides.variableValues, undefined, 'Vapi prompt variables are not used');
  // Vapi reports the outbound call by its id, which the session already holds.
  const outCall = { id: 'call_check_out_' + (await (await fetch(mock + '/vapi-log')).json()).length, type: 'outboundPhoneCall', customer: { number: '+15550100000' } };
  assert.equal((await hook(webhookUrl, { type: 'end-of-call-report', endedReason: 'assistant-ended-call', cost: 0.1, call: outCall, artifact: { messages: [] } })).status, 200);

  // A legacy request cannot turn off shared instructions.
  await call(N + `/ai-agents/${gatekeeper}/voice/vapi`, admin, 'PUT', { assistantId: 'asst_check_1', override: 'none' });
  const plain = await hook(webhookUrl, { type: 'assistant-request', call: { ...inboundCall, id: 'call_check_in_2' } });
  assert.match(plain.data.assistantOverrides.model.messages[0].content, new RegExp(sharedInstructions));

  // A linked assistant can answer inside a LiveKit room. Provider calls go to the local stand-ins.
  const voicePath = N + `/ai-agents/${gatekeeper}/voice`;
  assert.equal((await call(N + '/voice/settings', admin, 'PUT', { backend: 'livekit' })).data.vapiBridge, false);
  assert.equal((await call(N + '/voice/vapi-bridge', manager, 'POST')).status, 403);
  const bridge = await call(N + '/voice/vapi-bridge', admin, 'POST');
  assert.deepEqual(bridge, { status: 200, data: { connected: true }, cookie: '' });
  assert.equal((await call(voicePath, admin)).data.vapiBridge, true);
  assert.equal((await call(`/tenants/${beacon.id}/voice/settings`, beaconAdmin)).data.vapiBridge, false);

  const inbound = board.campaigns.find((item: { name: string }) => item.name === 'Billing hotline');
  assert.ok(inbound, 'the demo has an inbound campaign');
  const browserTest = await call(N + `/campaigns/${inbound.id}/test-call`, admin, 'POST');
  assert.equal(browserTest.status, 200, JSON.stringify(browserTest.data));
  const browserGrant = JSON.parse(Buffer.from(browserTest.data.token.split('.')[1], 'base64url').toString());
  const { voiceToken } = JSON.parse(browserGrant.roomConfig.agents[0].metadata);
  const worker = await fetch(origin + '/api/voice/worker/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.VOICE_AGENT_SECRET}` },
    body: JSON.stringify({ voiceToken, room: browserTest.data.room })
  });
  const handoff = await worker.json();
  assert.equal(worker.status, 200, JSON.stringify(handoff));
  assert.equal(handoff.handoff, 'vapi');
  const bridgeLog = await (await fetch(mock + '/bridge-log')).json();
  const dial = bridgeLog.findLast((entry: any) => entry.url.endsWith('/CreateSIPParticipant'));
  const bridgeToken = dial.body.headers['X-CC-Bridge'];
  const bridgeNumber = 'pn_bridge_' + (bridgeLog.findIndex((entry: any) => entry.url === '/vapi/phone-number') + 1);
  const bridgeCall = { id: 'call_check_bridge_1', phoneNumberId: bridgeNumber };
  const unsigned = await hook(webhookUrl, { type: 'assistant-request', call: bridgeCall });
  assert.ok(unsigned.data.error);
  const answered = await hook(webhookUrl, { type: 'assistant-request', call: { ...bridgeCall, headers: { 'X-CC-Bridge': bridgeToken } } });
  assert.equal(answered.data.assistantId, 'asst_check_1');
  assert.equal((await hook(webhookUrl, { type: 'end-of-call-report', call: bridgeCall, cost: 0.2 })).status, 200);
  assert.equal((await call(N + '/voice/vapi-bridge', admin, 'DELETE')).status, 200);
  assert.equal((await call(voicePath, admin)).data.vapiBridge, false);

  // Clean up: back to LiveKit, the campaign to the default, the agent unlinked, the connection removed.
  assert.equal((await call(N + `/campaigns/${outbound.id}/voice-agent`, admin, 'PUT', { agentId: null })).status, 200);
  assert.equal((await call(N + `/ai-agents/${gatekeeper}/voice/vapi`, admin, 'PUT', { assistantId: null })).data.assistantId, null);
  assert.equal((await call(N + '/voice/vapi', admin, 'PUT', { numberId: null })).data.defaultNumberId, null);
  assert.equal((await call(N + '/voice/settings', admin, 'PUT', { backend: 'livekit' })).data.backend, 'livekit');
  assert.equal((await call(N + '/telephony/vapi', admin, 'DELETE', {})).status, 200);
});
