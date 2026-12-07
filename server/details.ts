// Detail reads behind the quick view: dedicated profile pages (contacts, leads, members) looked up by slug, and
// slide-out drawers for summarized rows (conversations, calls, prospect lists, agents) looked up by id.
// Each handler authorizes like the list it opens from: policy.context checks role, plan and membership first,
// then tenant rows are read under the tenant-scoped role, so row-level security bounds every query.
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { companyFits, talkingPoints } from './icp.ts';
import { crmRoles, maskSql } from './crm.ts';
import { context } from './policy.ts';
import { history as enrichmentHistory } from './enrichment.ts';
import { displayName } from './names.ts';
import { industryNames } from './industries.ts';
import { primaryCompanySql } from './companies.ts';
import { photoUrl } from './record-photos.ts';

const openLead = "('new', 'contacted', 'mql', 'qualified')";
const scoreSql = '(e.greeting + e.accuracy + e.compliance + e.empathy + e.resolution) * 4';

type Member = { id: string; subject: string; name: string; slug: string; role: string; active: boolean; reportsTo: string | null };

// Members with their slugs, read under the control role because user names live outside tenant scope.
async function roster(db: Client, tenant: string) {
  const { rows } = await db.query(`SELECT m.user_id AS id, u.subject, ${displayName()} AS name, m.slug, m.role, m.active, m.reports_to AS "reportsTo"
    FROM dashboard.memberships m JOIN dashboard.users u ON u.id = m.user_id WHERE m.tenant_id = $1 ORDER BY 3`, [tenant]);
  return new Map((rows as Member[]).map((row) => [row.id, row]));
}
const nameOf = (members: Map<string, Member>, id: string | null) => id ? members.get(id)?.name ?? 'Former member' : null;

// A CRM contact's profile: who they are, their leads, the campaigns that dial them and the lists they are on.
export async function contactProfile(db: Client, tenant: string, actor: Actor, slug: string) {
  const workspace = await context(db, tenant, actor.id, 'crm');
  const members = await roster(db, tenant);
  await enterTenant(db, tenant);
  const { rows: [person] } = await db.query(`SELECT p.id, p.slug, p.full_name AS name, p.phone, p.email, ${primaryCompanySql('p')} AS company,
      p.title, p.segment, p.do_not_call AS "doNotCall", p.source, p.owner_id AS "ownerId", p.created_at AS "createdAt",
      p.updated_at AS "updatedAt", p.location, p.linkedin_url AS "linkedinUrl", p.enriched_at AS "enrichedAt",
      p.facebook_url AS "facebookUrl", p.instagram_url AS "instagramUrl", p.youtube_url AS "youtubeUrl", p.x_url AS "xUrl", p.photo_hash AS "photoHash"
    FROM dashboard.people p WHERE p.tenant_id = $1 AND p.slug = $2`, [tenant, slug]);
  if (!person) reject(404, 'person_not_found');
  const { rows: leads } = await db.query(`SELECT l.id, l.slug, l.status, l.source, c.name AS campaign, l.owner_id AS "ownerId",
      l.created_at AS "createdAt", l.updated_at AS "updatedAt"
    FROM dashboard.leads l LEFT JOIN dashboard.campaigns c ON (c.tenant_id, c.id) = (l.tenant_id, l.campaign_id)
    WHERE l.tenant_id = $1 AND l.person_id = $2 ORDER BY l.created_at DESC`, [tenant, person.id]);
  // Agents open only the campaigns they work, so campaign links are for roles that see every campaign.
  const { rows: campaigns } = await db.query(`SELECT c.name, c.slug, c.direction, c.status AS "campaignStatus",
      k.status, k.attempts, k.updated_at AS "updatedAt"
    FROM dashboard.campaign_contacts k JOIN dashboard.campaigns c ON (c.tenant_id, c.id) = (k.tenant_id, k.campaign_id)
    WHERE k.tenant_id = $1 AND k.person_id = $2 ORDER BY k.updated_at DESC`, [tenant, person.id]);
  const { rows: lists } = await db.query(`SELECT l.id, l.name FROM dashboard.prospect_list_members m
    JOIN dashboard.prospect_lists l ON (l.tenant_id, l.id) = (m.tenant_id, m.list_id)
    WHERE m.tenant_id = $1 AND m.person_id = $2 ORDER BY l.created_at DESC`, [tenant, person.id]);
  const enrichment = await enrichmentHistory(db, tenant, person.id);
  // The contact's companies, primary first. People who can edit the contact pick its company from the workspace's.
  const { rows: companies } = await db.query(`SELECT c.id, c.slug, c.name, c.industry, c.company_size AS "companySize", c.website,
      k.is_primary AS primary
    FROM dashboard.company_contacts k JOIN dashboard.companies c ON (c.tenant_id, c.id) = (k.tenant_id, k.company_id)
    WHERE k.tenant_id = $1 AND k.person_id = $2 ORDER BY k.is_primary DESC, lower(c.name)`, [tenant, person.id]);
  const companyNames = workspace.permissions.includes('crm_manage') ? (await db.query<{ id: string; name: string }>(
    'SELECT id, name FROM dashboard.companies WHERE tenant_id = $1 ORDER BY lower(name) LIMIT 1000', [tenant])).rows : [];
  const { ownerId, photoHash, ...rest } = person;
  const can = (permission: string) => workspace.permissions.includes(permission as never);
  return {
    canManage: can('crm_manage'),
    canNote: true,
    companies,
    companyOptions: companyNames,
    person: { ...rest, owner: nameOf(members, ownerId), photo: photoUrl(tenant, 'contacts', person.id, photoHash) },
    // How to talk to them: from the campaign they are in, or the workspace profile their company fits (server/icp.ts).
    talk: await talkingPoints(db, tenant, person),
    enrichment: enrichment.map(({ byId, ...row }) => ({ ...row, by: nameOf(members, byId) })),
    leads: leads.map(({ ownerId: owner, ...row }) => ({ ...row, owner: nameOf(members, owner) })),
    campaigns: can('campaigns') ? campaigns : [],
    lists,
    activity: await contactActivity(db, tenant, person, leads, can('campaigns') ? campaigns : [], members, {
      calls: can('calls'), conversations: can('conversations'), quality: can('quality'), campaigns: can('campaigns'),
      agentOnly: workspace.role === 'agent' ? actor.id : null
    })
  };
}

// A company's page: its details, the contacts linked to it (primary first), and what reaches the company through
// them: their leads, the campaigns that dial them, the prospect lists they are on, and one timeline of their notes,
// calls and conversations. Same role rules as the contact page; editors also get the industries and the workspace's
// contacts to link.
export async function companyProfile(db: Client, tenant: string, actor: Actor, slug: string) {
  const workspace = await context(db, tenant, actor.id, 'crm');
  const members = await roster(db, tenant);
  const can = (permission: string) => workspace.permissions.includes(permission as never);
  await enterTenant(db, tenant);
  const { rows: [company] } = await db.query(`SELECT id, slug, name, industry, company_size AS "companySize", website, linkedin_url AS "linkedinUrl",
      facebook_url AS "facebookUrl", instagram_url AS "instagramUrl", youtube_url AS "youtubeUrl", x_url AS "xUrl",
      location, photo_hash AS "photoHash", created_by AS "createdBy", created_at AS "createdAt", updated_at AS "updatedAt"
    FROM dashboard.companies WHERE tenant_id = $1 AND slug = $2`, [tenant, slug]);
  if (!company) reject(404, 'company_not_found');
  const { rows: contacts } = await db.query<{ id: string; slug: string; name: string; title: string | null; email: string | null;
    doNotCall: boolean; primary: boolean; leadStatus: string | null }>(`SELECT p.id, p.slug, p.full_name AS name, p.title, p.email,
      p.do_not_call AS "doNotCall", k.is_primary AS primary, l.status AS "leadStatus"
    FROM dashboard.company_contacts k JOIN dashboard.people p ON (p.tenant_id, p.id) = (k.tenant_id, k.person_id)
    LEFT JOIN dashboard.leads l ON (l.tenant_id, l.person_id) = (p.tenant_id, p.id) AND l.status IN ${openLead}
    WHERE k.tenant_id = $1 AND k.company_id = $2 ORDER BY lower(p.full_name) LIMIT 500`, [tenant, company.id]);
  const ids = contacts.map((item) => item.id);
  const { rows: leads } = await db.query(`SELECT l.id, l.slug, l.status, l.source, p.full_name AS name, l.owner_id AS "ownerId",
      l.created_at AS "createdAt", l.updated_at AS "updatedAt"
    FROM dashboard.leads l JOIN dashboard.people p ON (p.tenant_id, p.id) = (l.tenant_id, l.person_id)
    WHERE l.tenant_id = $1 AND l.person_id = ANY($2::uuid[]) ORDER BY l.created_at DESC LIMIT 200`, [tenant, ids]);
  const { rows: campaigns } = can('campaigns') ? await db.query(`SELECT c.name, c.slug, c.direction, c.status AS "campaignStatus",
      count(*)::int AS people, count(*) FILTER (WHERE k.status = 'connected')::int AS reached, max(k.updated_at) AS "updatedAt"
    FROM dashboard.campaign_contacts k JOIN dashboard.campaigns c ON (c.tenant_id, c.id) = (k.tenant_id, k.campaign_id)
    WHERE k.tenant_id = $1 AND k.person_id = ANY($2::uuid[]) GROUP BY c.tenant_id, c.id ORDER BY max(k.updated_at) DESC`, [tenant, ids]) : { rows: [] };
  const { rows: lists } = await db.query(`SELECT l.id, l.name, count(*)::int AS people
    FROM dashboard.prospect_list_members m JOIN dashboard.prospect_lists l ON (l.tenant_id, l.id) = (m.tenant_id, m.list_id)
    WHERE m.tenant_id = $1 AND m.person_id = ANY($2::uuid[]) GROUP BY l.tenant_id, l.id ORDER BY l.created_at DESC`, [tenant, ids]);
  const activity = (await touches(db, tenant, ids, members, {
    calls: can('calls'), conversations: can('conversations'), quality: can('quality'), agentOnly: workspace.role === 'agent' ? actor.id : null
  }, new Map(contacts.map((item) => [item.id, item.name])))).sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime()).slice(0, 200);
  const manage = can('crm_manage');
  const people = manage ? (await db.query(`SELECT p.id, p.full_name AS name, ${primaryCompanySql('p')} AS company
    FROM dashboard.people p WHERE p.tenant_id = $1 ORDER BY lower(p.full_name) LIMIT 1000`, [tenant])).rows : [];
  const { createdBy, photoHash, ...rest } = company;
  return {
    canManage: manage,
    canCampaign: can('campaign_manage'),
    industries: manage ? await industryNames(db, tenant) : [],
    company: { ...rest, createdBy: nameOf(members, createdBy), photo: photoUrl(tenant, 'companies', company.id, photoHash) },
    // How well the company fits each workspace profile and live campaign's ideal customer profile, best first.
    fits: await companyFits(db, tenant, company.id),
    contacts,
    leads: leads.map(({ ownerId, ...row }) => ({ ...row, owner: nameOf(members, ownerId) })),
    campaigns,
    lists,
    activity,
    people
  };
}

type Activity = { kind: 'note' | 'call' | 'conversation' | 'campaign' | 'lead' | 'created'; id: string; at: string; title: string;
  detail: string | null; by: string | null; status: string | null; body?: string; score?: number | null;
  call?: { direction: string; agentKind: string | null; talkSeconds: number | null }; slug?: string | null };
const minutes = (seconds: number | null) => seconds === null ? null : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

// One timeline for a contact, newest first: notes, calls and conversations with them, campaign touches without a
// call, and lead changes. Each kind appears only for roles that may read it on its own page, and agents (who do not
// hold the CRM permission today) would see only their own calls and conversations.
async function contactActivity(db: Client, tenant: string, person: { id: string; createdAt: string; source: string },
  leads: { id: string; slug: string; status: string; source: string; campaign: string | null; ownerId: string | null; createdAt: string; updatedAt: string }[],
  campaigns: { name: string; slug: string; status: string; attempts: number; updatedAt: string }[], members: Map<string, Member>,
  scope: { calls: boolean; conversations: boolean; quality: boolean; campaigns: boolean; agentOnly: string | null }) {
  const items: Activity[] = await touches(db, tenant, [person.id], members, scope);
  if (scope.campaigns) {
    const touched: Record<string, string> = { pending: 'Waiting to be dialed', dialing: 'Being dialed now', connected: 'Reached',
      no_answer: 'No answer', skipped: 'Skipped: do not call' };
    for (const touch of campaigns) {
      items.push({ kind: 'campaign', id: touch.slug, slug: touch.slug, at: touch.updatedAt, title: touch.name, by: null, status: touch.status,
        detail: `${touched[touch.status] ?? touch.status}${touch.attempts ? ` · ${touch.attempts} ${touch.attempts === 1 ? 'attempt' : 'attempts'}` : ''}` });
    }
  }
  const sources: Record<string, string> = { outbound_campaign: 'an outbound campaign', inbound_call: 'an inbound call', prospecting: 'prospecting', manual: 'by hand' };
  for (const lead of leads) {
    items.push({ kind: 'lead', id: lead.id + ':open', slug: lead.slug, at: lead.createdAt, title: 'Lead opened', status: 'new', by: nameOf(members, lead.ownerId),
      detail: `From ${sources[lead.source] ?? lead.source}${lead.campaign ? ' · ' + lead.campaign : ''}` });
    if (lead.status !== 'new' && new Date(lead.updatedAt).getTime() > new Date(lead.createdAt).getTime()) {
      items.push({ kind: 'lead', id: lead.id + ':status', slug: lead.slug, at: lead.updatedAt, title: 'Lead updated', status: lead.status, by: null, detail: null });
    }
  }
  const origins: Record<string, string> = { manual: 'Added by hand', import: 'Imported', inbound_call: 'Added from an inbound call', referral: 'Added from a referral' };
  items.push({ kind: 'created', id: person.id, at: person.createdAt, title: 'Contact created', detail: origins[person.source] ?? null, by: null, status: null });
  return items.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime()).slice(0, 200);
}

// Notes, calls and conversations with some people, up to 100 of each. With names (a company's page, which covers
// several contacts) each title starts with the contact's name. Same role rules as contactActivity.
async function touches(db: Client, tenant: string, ids: string[], members: Map<string, Member>,
  scope: { calls: boolean; conversations: boolean; quality: boolean; agentOnly: string | null }, names?: Map<string, string>) {
  const items: Activity[] = [];
  const named = (person: string, title: string) => names ? `${names.get(person) ?? 'Contact'} · ${title}` : title;
  const { rows: notes } = await db.query(`SELECT id, person_id AS person, body, author_id AS "authorId", created_at AS at FROM dashboard.contact_notes
    WHERE tenant_id = $1 AND person_id = ANY($2::uuid[]) ORDER BY created_at DESC LIMIT 100`, [tenant, ids]);
  for (const note of notes) items.push({ kind: 'note', id: note.id, at: note.at, title: named(note.person, 'Note'), detail: null, by: nameOf(members, note.authorId), status: null, body: note.body });
  if (scope.calls) {
    const { rows: calls } = await db.query(`SELECT c.id, c.person_id AS person, c.direction, c.status, c.agent_kind AS "agentKind", c.human_id, a.name AS bot,
        q.name AS queue, cp.name AS campaign, c.created_at AS at,
        extract(epoch FROM coalesce(c.ended_at, now()) - c.answered_at)::int AS "talkSeconds"
      FROM dashboard.calls c JOIN dashboard.queues q ON (q.tenant_id, q.id) = (c.tenant_id, c.queue_id)
      LEFT JOIN dashboard.ai_agents a ON (a.tenant_id, a.id) = (c.tenant_id, c.ai_agent_id)
      LEFT JOIN dashboard.campaigns cp ON (cp.tenant_id, cp.id) = (c.tenant_id, c.campaign_id)
      WHERE c.tenant_id = $1 AND c.person_id = ANY($2::uuid[]) AND ($3::uuid IS NULL OR c.human_id = $3)
      ORDER BY c.created_at DESC LIMIT 100`, [tenant, ids, scope.agentOnly]);
    for (const call of calls) {
      const agent = call.agentKind === 'ai' ? call.bot : nameOf(members, call.human_id);
      const talk = call.talkSeconds === null ? null : minutes(call.talkSeconds);
      const detail = call.status === 'abandoned' ? `Hung up waiting in ${call.queue}`
        : talk === null ? (call.status === 'ended' ? 'Not answered' : `${call.queue} · ringing`)
        : `${call.status === 'ended' ? 'Talked' : 'On the call'} ${talk} with ${agent ?? 'an agent'} · ${call.queue}`;
      items.push({ kind: 'call', id: call.id, at: call.at, title: named(call.person, `${call.direction === 'inbound' ? 'Inbound' : 'Outbound'} call${call.campaign ? ' · ' + call.campaign : ''}`),
        detail, by: agent, status: call.status, call: { direction: call.direction, agentKind: call.agentKind, talkSeconds: call.talkSeconds } });
    }
  }
  if (scope.conversations) {
    const { rows: talks } = await db.query(`SELECT c.id, c.person_id AS person, c.subject, c.status, c.channel, q.name AS queue, c.assigned_user_id AS "assignedUserId",
        c.opened_at AS at, ${scope.quality ? scoreSql : 'NULL::int'} AS score
      FROM dashboard.conversations c JOIN dashboard.queues q ON (q.tenant_id, q.id) = (c.tenant_id, c.queue_id)
      LEFT JOIN dashboard.evaluations e ON (e.tenant_id, e.conversation_id) = (c.tenant_id, c.id)
      WHERE c.tenant_id = $1 AND c.person_id = ANY($2::uuid[]) AND ($3::uuid IS NULL OR c.assigned_user_id = $3)
      ORDER BY c.opened_at DESC LIMIT 100`, [tenant, ids, scope.agentOnly]);
    const channels: Record<string, string> = { voice: 'Voice', chat: 'Chat', email: 'Email' };
    for (const talk of talks) {
      const assignee = nameOf(members, talk.assignedUserId);
      items.push({ kind: 'conversation', id: talk.id, at: talk.at, title: named(talk.person, talk.subject), by: assignee, status: talk.status, score: talk.score,
        detail: [channels[talk.channel] ?? talk.channel, talk.queue, assignee ? 'with ' + assignee : 'unassigned'].join(' · ') });
    }
  }
  return items;
}

// A note on a contact. Anyone who can open the contact (the CRM permission) can add one; notes are plain text,
// kept as written and never edited, and each one is audited.
export async function addContactNote(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'crm');
  if (typeof body.body !== 'string') reject(400, 'invalid_note');
  const text = (body.body as string).replace(/\r\n?/g, '\n').trim();
  if (!text || text.length > 2000) reject(400, 'invalid_note');
  await enterTenant(db, tenant);
  const { rows: [person] } = await db.query('SELECT id FROM dashboard.people WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  if (!person) reject(404, 'person_not_found');
  const { rows: [note] } = await db.query(`INSERT INTO dashboard.contact_notes (tenant_id, person_id, author_id, body)
    VALUES ($1, $2, $3, $4) RETURNING id, created_at AS at`, [tenant, id, actor.id, text]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'person.note', correlation, id);
  return { id: note.id as string, at: note.at as string };
}

// A lead's page: its status and origin, the person behind it (masked phone, as on the Leads list) and their other leads.
export async function leadProfile(db: Client, tenant: string, actor: Actor, slug: string) {
  const workspace = await context(db, tenant, actor.id, 'crm');
  const members = await roster(db, tenant);
  await enterTenant(db, tenant);
  const { rows: [lead] } = await db.query(`SELECT l.id, l.slug, l.status, l.source, l.owner_id AS "ownerId",
      l.created_at AS "createdAt", l.updated_at AS "updatedAt", c.name AS campaign, c.slug AS "campaignSlug",
      p.id AS "personId", p.slug AS "personSlug", p.full_name AS name, ${primaryCompanySql('p')} AS company,
      ${primaryCompanySql('p', 'slug')} AS "companySlug", p.title, p.segment,
      p.do_not_call AS "doNotCall", ${maskSql('p.phone')} AS phone
    FROM dashboard.leads l
    JOIN dashboard.people p ON (p.tenant_id, p.id) = (l.tenant_id, l.person_id)
    LEFT JOIN dashboard.campaigns c ON (c.tenant_id, c.id) = (l.tenant_id, l.campaign_id)
    WHERE l.tenant_id = $1 AND l.slug = $2`, [tenant, slug]);
  if (!lead) reject(404, 'lead_not_found');
  const { rows: history } = await db.query(`SELECT slug, status, source, created_at AS "createdAt", updated_at AS "updatedAt"
    FROM dashboard.leads WHERE tenant_id = $1 AND person_id = $2 AND id <> $3 ORDER BY created_at DESC`, [tenant, lead.personId, lead.id]);
  const { ownerId, personId: _person, campaignSlug, ...rest } = lead;
  const canManage = workspace.permissions.includes('crm_manage');
  return {
    canManage,
    lead: { ...rest, ownerId, owner: nameOf(members, ownerId), campaignSlug: workspace.permissions.includes('campaigns') ? campaignSlug : null },
    history,
    // Quick edit: who can own a lead (active members with the CRM permission).
    owners: canManage ? [...members.values()].filter((row) => row.active && crmRoles.includes(row.role)).map((row) => ({ id: row.id, name: row.name })) : []
  };
}

// A member's profile for admins: role, reporting line, teams, campaigns, workload and quality.
export async function memberProfile(db: Client, tenant: string, actor: Actor, slug: string) {
  const workspace = await context(db, tenant, actor.id);
  if (!workspace.permissions.includes('members')) reject(403, 'forbidden');
  const members = await roster(db, tenant);
  const member = [...members.values()].find((row) => row.slug === slug);
  if (!member) reject(404, 'member_not_found');
  const ref = (id: string) => ({ name: members.get(id)?.name ?? 'Former member', slug: members.get(id)?.slug ?? null });
  // Who they are: the central person record (control role only, after the permission check above) and HR's record.
  await enterControl(db);
  const { rows: [person] } = await db.query(`SELECT p.full_name AS "fullName", p.email, p.phone, p.avatar_url AS "avatarUrl",
      p.created_at AS "createdAt", p.updated_at AS "updatedAt"
    FROM dashboard.users u JOIN dashboard.persons p ON p.id = u.person_id WHERE u.id = $1`, [member!.id]);
  await enterTenant(db, tenant);
  const { rows: [hr] } = await db.query(`SELECT title, department, location, start_date::text AS "startDate", updated_at AS "updatedAt"
    FROM dashboard.hr_employees WHERE tenant_id = $1 AND user_id = $2`, [tenant, member!.id]);
  const { rows: teams } = await db.query(`SELECT t.name FROM dashboard.team_members tm
    JOIN dashboard.teams t ON (t.tenant_id, t.id) = (tm.tenant_id, tm.team_id)
    WHERE tm.tenant_id = $1 AND tm.user_id = $2 ORDER BY t.name`, [tenant, member!.id]);
  const { rows: campaigns } = await db.query(`SELECT c.name, c.slug, c.direction, c.status, c.manager_id = $2 AS manages
    FROM dashboard.campaigns c WHERE c.tenant_id = $1 AND (c.manager_id = $2
      OR EXISTS (SELECT FROM dashboard.campaign_agents x WHERE (x.tenant_id, x.campaign_id) = (c.tenant_id, c.id) AND x.user_id = $2)
      OR EXISTS (SELECT FROM dashboard.campaign_teams ct JOIN dashboard.team_members tm ON (tm.tenant_id, tm.team_id) = (ct.tenant_id, ct.team_id)
        WHERE (ct.tenant_id, ct.campaign_id) = (c.tenant_id, c.id) AND tm.user_id = $2))
    ORDER BY c.status = 'completed', c.name`, [tenant, member!.id]);
  const { rows: [work] } = await db.query(`SELECT count(*)::int AS assigned,
      count(*) FILTER (WHERE status = 'open')::int AS open, count(*) FILTER (WHERE status = 'pending')::int AS pending,
      count(*) FILTER (WHERE status = 'closed')::int AS closed, round(avg(handle_seconds))::int AS "handleSeconds"
    FROM dashboard.conversations WHERE tenant_id = $1 AND assigned_user_id = $2`, [tenant, member!.id]);
  const { rows: [quality] } = await db.query(`SELECT count(*)::int AS evaluations, round(avg(${scoreSql}))::int AS score
    FROM dashboard.evaluations e WHERE e.tenant_id = $1 AND e.agent_id = $2`, [tenant, member!.id]);
  const { rows: bots } = await db.query('SELECT name, purpose FROM dashboard.ai_agents WHERE tenant_id = $1 AND owner_id = $2 ORDER BY name',
    [tenant, member!.id]);
  // Their activity, newest first: calls they handled, conversations assigned to them, scorecards they received or
  // gave, changes to their HR record and AI runs they started. Up to 40 of each kind; counts are the full totals.
  const id = member!.id;
  const { rows: activity } = await db.query(`(SELECT 'call' AS kind, c.id::text, c.created_at AS at, c.direction AS title,
        c.customer AS body, c.status AS detail, extract(epoch FROM c.ended_at - c.answered_at)::int AS seconds, NULL::int AS score, NULL::uuid AS by
      FROM dashboard.calls c WHERE c.tenant_id = $1 AND c.human_id = $2 ORDER BY c.created_at DESC LIMIT 40)
    UNION ALL (SELECT 'conversation', v.id::text, v.opened_at, v.subject, v.channel, v.status, v.handle_seconds, NULL, NULL
      FROM dashboard.conversations v WHERE v.tenant_id = $1 AND v.assigned_user_id = $2 ORDER BY v.opened_at DESC LIMIT 40)
    UNION ALL (SELECT 'scorecard', e.id::text, e.created_at, 'received', e.notes, NULL, NULL, ${scoreSql}, e.reviewer_id
      FROM dashboard.evaluations e WHERE e.tenant_id = $1 AND e.agent_id = $2 ORDER BY e.created_at DESC LIMIT 40)
    UNION ALL (SELECT 'scorecard', e.id::text, e.created_at, 'given', e.notes, NULL, NULL, ${scoreSql}, e.agent_id
      FROM dashboard.evaluations e WHERE e.tenant_id = $1 AND e.reviewer_id = $2 ORDER BY e.created_at DESC LIMIT 40)
    UNION ALL (SELECT 'change', h.id::text, h.created_at, h.field, h.new_value, h.old_value, NULL, NULL, h.changed_by
      FROM dashboard.hr_field_changes h WHERE h.tenant_id = $1 AND h.user_id = $2 ORDER BY h.created_at DESC LIMIT 40)
    UNION ALL (SELECT 'run', r.id::text, r.started_at, r.name, r.type, r.status, extract(epoch FROM r.ended_at - r.started_at)::int, NULL, NULL
      FROM dashboard.runs r WHERE r.tenant_id = $1 AND r.actor_id = $2 AND r.parent_id IS NULL ORDER BY r.started_at DESC LIMIT 40)
    ORDER BY at DESC`, [tenant, id]);
  const { rows: [counts] } = await db.query(`SELECT
      (SELECT count(*) FROM dashboard.calls WHERE tenant_id = $1 AND human_id = $2)::int AS call,
      (SELECT count(*) FROM dashboard.conversations WHERE tenant_id = $1 AND assigned_user_id = $2)::int AS conversation,
      (SELECT count(*) FROM dashboard.evaluations WHERE tenant_id = $1 AND (agent_id = $2 OR reviewer_id = $2))::int AS scorecard,
      (SELECT count(*) FROM dashboard.hr_field_changes WHERE tenant_id = $1 AND user_id = $2)::int AS change,
      (SELECT count(*) FROM dashboard.runs WHERE tenant_id = $1 AND actor_id = $2 AND parent_id IS NULL)::int AS run`, [tenant, id]);
  const updated = [person?.updatedAt, hr?.updatedAt].filter(Boolean).map((value) => new Date(value).getTime());
  return {
    member: { id: member!.id, subject: member!.subject, name: member!.name, slug: member!.slug, role: member!.role, active: member!.active, you: member!.id === actor.id },
    reportsTo: member!.reportsTo ? ref(member!.reportsTo) : null,
    reports: [...members.values()].filter((row) => row.reportsTo === member!.id)
      .map((row) => ({ name: row.name, slug: row.slug, role: row.role, active: row.active })),
    teams: teams.map((row) => row.name as string),
    campaigns,
    work, quality,
    aiAgents: bots,
    person: {
      name: person?.fullName ?? null, email: person?.email ?? null, phone: person?.phone ?? null, avatarUrl: person?.avatarUrl ?? null,
      title: hr?.title ?? null, department: hr?.department ?? null, location: hr?.location ?? null, startDate: hr?.startDate ?? null,
      registeredAt: person?.createdAt ?? null, editedAt: updated.length ? new Date(Math.max(...updated)).toISOString() : null,
    },
    lastActiveAt: activity[0]?.at ?? null,
    activity: activity.map(({ by, ...item }) => ({ ...item, by: nameOf(members, by) })),
    activityCounts: counts,
  };
}

// Drawer: one conversation with its assignee, handle time and, for roles that read Quality, its scorecard.
// Agents open only conversations assigned to them, as on the inbox.
export async function conversationDetail(db: Client, tenant: string, actor: Actor, id: string) {
  const workspace = await context(db, tenant, actor.id, 'conversations');
  const members = await roster(db, tenant);
  const agentOnly = workspace.role === 'agent';
  await enterTenant(db, tenant);
  const { rows: [row] } = await db.query(`SELECT c.id, c.status, c.subject, c.opened_at AS "openedAt", c.channel, q.name AS queue,
      c.assigned_user_id AS "assignedUserId", c.handle_seconds AS "handleSeconds"
    FROM dashboard.conversations c JOIN dashboard.queues q ON (q.tenant_id, q.id) = (c.tenant_id, c.queue_id)
    WHERE c.tenant_id = $1 AND c.id = $2 AND ($3::uuid IS NULL OR c.assigned_user_id = $3)`,
    [tenant, id, agentOnly ? actor.id : null]);
  if (!row) reject(404, 'conversation_not_found');
  let evaluation = null;
  if (workspace.permissions.includes('quality')) {
    const { rows: [scorecard] } = await db.query(`SELECT e.greeting, e.accuracy, e.compliance, e.empathy, e.resolution,
        ${scoreSql} AS score, e.notes, e.reviewer_id AS "reviewerId", e.created_at AS "createdAt"
      FROM dashboard.evaluations e WHERE e.tenant_id = $1 AND e.conversation_id = $2`, [tenant, id]);
    if (scorecard) {
      const { reviewerId, ...rest } = scorecard;
      evaluation = { ...rest, reviewer: nameOf(members, reviewerId) };
    }
  }
  return { ...row, assignee: nameOf(members, row.assignedUserId), evaluation };
}

// Drawer: one call, live or finished. Agents open only the calls they handle, as on the Call dashboard.
// The transcript stays in the barge panel, for the manager on the call.
export async function callDetail(db: Client, tenant: string, actor: Actor, id: string) {
  const workspace = await context(db, tenant, actor.id, 'calls');
  const members = await roster(db, tenant);
  const agentOnly = workspace.role === 'agent';
  await enterTenant(db, tenant);
  const { rows: [call] } = await db.query(`SELECT c.id, c.direction, c.status, c.agent_kind AS kind, c.human_id, c.barged_by,
      c.customer, q.name AS queue, a.name AS bot, a.purpose AS "botPurpose", cp.name AS campaign, cp.slug AS "campaignSlug",
      c.created_at AS "createdAt", c.answered_at AS "answeredAt", c.ended_at AS "endedAt", c.barged_at AS "bargedAt",
      extract(epoch FROM coalesce(c.answered_at, CASE WHEN c.status = 'queued' THEN now() END, c.ended_at) - c.created_at)::int AS "waitSeconds",
      extract(epoch FROM coalesce(c.ended_at, now()) - c.answered_at)::int AS "talkSeconds"
    FROM dashboard.calls c JOIN dashboard.queues q ON (q.tenant_id, q.id) = (c.tenant_id, c.queue_id)
    LEFT JOIN dashboard.ai_agents a ON (a.tenant_id, a.id) = (c.tenant_id, c.ai_agent_id)
    LEFT JOIN dashboard.campaigns cp ON (cp.tenant_id, cp.id) = (c.tenant_id, c.campaign_id)
    WHERE c.tenant_id = $1 AND c.id = $2 AND ($3::uuid IS NULL OR c.human_id = $3)`, [tenant, id, agentOnly ? actor.id : null]);
  if (!call) reject(404, 'call_not_found');
  const { human_id: human, barged_by: barger, bot, botPurpose, campaignSlug, ...rest } = call;
  return {
    serverTime: new Date().toISOString(),
    ...rest,
    agent: call.kind === 'ai' ? bot : nameOf(members, human),
    agentDetail: call.kind === 'ai' ? botPurpose : call.kind === 'human' ? 'Human agent' : null,
    bargedBy: nameOf(members, barger),
    campaignSlug: workspace.permissions.includes('campaigns') && !agentOnly ? campaignSlug : null
  };
}

// Drawer: a prospect list's people and the campaigns that dial it.
export async function listDetail(db: Client, tenant: string, actor: Actor, id: string) {
  const workspace = await context(db, tenant, actor.id, 'crm');
  const members = await roster(db, tenant);
  await enterTenant(db, tenant);
  const { rows: [list] } = await db.query(`SELECT id, name, created_by AS "createdBy", created_at AS "createdAt"
    FROM dashboard.prospect_lists WHERE tenant_id = $1 AND id = $2`, [tenant, id]);
  if (!list) reject(404, 'list_not_found');
  const { rows: people } = await db.query(`SELECT p.slug, p.full_name AS name, ${primaryCompanySql('p')} AS company, p.segment, p.do_not_call AS "doNotCall",
      l.status AS "leadStatus"
    FROM dashboard.prospect_list_members m JOIN dashboard.people p ON (p.tenant_id, p.id) = (m.tenant_id, m.person_id)
    LEFT JOIN dashboard.leads l ON (l.tenant_id, l.person_id) = (p.tenant_id, p.id) AND l.status IN ${openLead}
    WHERE m.tenant_id = $1 AND m.list_id = $2 ORDER BY p.full_name LIMIT 300`, [tenant, id]);
  const { rows: campaigns } = await db.query(`SELECT name, slug, status FROM dashboard.campaigns
    WHERE tenant_id = $1 AND prospect_list_id = $2 ORDER BY created_at DESC`, [tenant, id]);
  return {
    ...list, createdBy: nameOf(members, list.createdBy), people,
    campaigns: workspace.permissions.includes('campaigns') ? campaigns : []
  };
}

// Drawer: one agent's performance, with their latest scorecards and where their conversations come from.
export async function agentDetail(db: Client, tenant: string, actor: Actor, id: string) {
  const workspace = await context(db, tenant, actor.id, 'performance');
  const members = await roster(db, tenant);
  const agent = members.get(id);
  if (!agent || agent.role !== 'agent' || !agent.active) reject(404, 'agent_not_found');
  await enterTenant(db, tenant);
  const { rows: channels } = await db.query(`SELECT channel, count(*)::int AS handled,
      count(*) FILTER (WHERE status = 'closed')::int AS closed, round(avg(handle_seconds))::int AS "handleSeconds"
    FROM dashboard.conversations WHERE tenant_id = $1 AND assigned_user_id = $2 GROUP BY channel ORDER BY channel`, [tenant, id]);
  const { rows: scorecards } = await db.query(`SELECT e.id, c.subject, ${scoreSql} AS score, e.created_at AS "createdAt"
    FROM dashboard.evaluations e JOIN dashboard.conversations c ON (c.tenant_id, c.id) = (e.tenant_id, e.conversation_id)
    WHERE e.tenant_id = $1 AND e.agent_id = $2 ORDER BY e.created_at DESC LIMIT 5`, [tenant, id]);
  const { rows: teams } = await db.query(`SELECT t.name FROM dashboard.team_members tm
    JOIN dashboard.teams t ON (t.tenant_id, t.id) = (tm.tenant_id, tm.team_id)
    WHERE tm.tenant_id = $1 AND tm.user_id = $2 ORDER BY t.name`, [tenant, id]);
  return {
    id, name: agent!.name,
    // The member profile is for admins, who manage the roster.
    slug: workspace.permissions.includes('members') ? agent!.slug : null,
    reportsTo: nameOf(members, agent!.reportsTo),
    teams: teams.map((row) => row.name as string),
    channels, scorecards
  };
}
