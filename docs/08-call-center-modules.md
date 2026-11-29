# Call center modules

Northstar Contact Solutions is a fictional call center company on Enterprise plan version 2. That version adds three modules. Plan versions are immutable, so Beacon CX stays on version 1 until a subscription administrator assigns the plan again, which always picks the latest version.

| Module | Depends on | What it shows |
| --- | --- | --- |
| Call dashboard (`calls`) | Conversations | Live calls with direction (inbound or outbound), queue, the human or AI agent on the call, status and time. Also shows agent states, queue waiting, longest wait, service level (answered within 20 seconds), AI share and abandon rate for the last 12 hours. |
| Quality (`quality`) | Conversations | Scorecards on closed, assigned conversations. Each scorecard rates greeting, accuracy, compliance, empathy and resolution from 1 to 5 and adds notes. A conversation gets one scorecard, and nobody scores their own work. |
| Team performance (`performance`) | Analytics, Quality | Handled volume, resolution rate, average handle time and average quality score for each agent. |

## Roles

| Role | Call dashboard | Quality | Team performance | Other |
| --- | --- | --- | --- | --- |
| Admin | View all | View all, score | View | Members, assignment, exports |
| Manager | View all | View all, score | View | Assignment, exports. Reads the roster but cannot change memberships. |
| Supervisor | View all | View all | | Exports |
| Quality analyst | View all | View all, score | | Reads every conversation. Cannot update them. |
| Agent | Own calls only, plus agent and queue state. Sets their own status. | Own scorecards only | | Updates assigned conversations |
| Viewer | | | | Unchanged |

An agent's status is one of Available, Break, Training or Offline. On a call and Wrap-up come from the agent's live calls and are not stored. The dashboard refreshes every 5 seconds while open.

## Quality review

In **Operations → Quality**, select **Score** on a closed conversation. The right-side drawer contains the scorecard and the **Recording** and **Transcript** tabs. Open an audio file to listen and seek through its waveform, or open a transcript file to read along. Review files stay in the current browser session and are cleared when the drawer closes. The saved scorecard contains the ratings and notes.

Quality does not yet attach captured conversation audio or transcripts automatically. The seeded billing example **Dispute a late fee** offers an optional synthetic practice call and a matching scripted transcript when the conversation is listed as Voice.

## CRM

The CRM module (`crm`, Enterprise v2) is its own sidebar group with three pages. Admins and managers can change CRM records, supervisors can read them, and agents and quality analysts have no access.

- **Contacts:** the People model: name, phone, email, company, job title, segment (consumer, small business, enterprise), owner, source and a do-not-call flag. Phone numbers are unique per tenant by their digits. Marking someone do not call removes them from every campaign that has not reached them yet.
- **Prospecting:** prospect lists of up to 300 people, built by searching and filtering callable people who have no open lead. A list can be dialed by an outbound campaign, or turned straight into leads with Generate leads.
- **Leads:** people with buying interest, with status New → Contacted → Qualified → Converted or Lost. A person has at most one open lead, and Converted and Lost are final. Leads come from outbound campaigns (an answered campaign call creates a Contacted lead), prospect lists, or by hand from Contacts.

People are personal data. They live in tenant-scoped tables under row-level security, every write is audited, and call records, campaign calls and the Leads page show a masked number (last four digits) instead of the phone. Only the Contacts page shows full numbers. All seeded people are synthetic, with numbers in the reserved 555-01xx range and example.com addresses. A production deployment would still need encryption at rest, retention rules and consent records for real contact data.

## Campaigns

The Campaigns page (`campaigns` module, Enterprise v2, requires the Call dashboard and CRM) sits under Operations. Admins and managers create and run campaigns, supervisors can view them, and agents and quality analysts have no access.

| Type | What it does | Settings |
| --- | --- | --- |
| Inbound | Puts a published number on a queue. Callers dial in and wait in the queue; nothing is dialed out. Calls the queue receives while the campaign is running belong to it. | Queue that answers, the number callers dial, and who answers: AI agents, human agents, or both. |
| Outbound | Dials the people on a CRM prospect list in bulk at a set pace. | Who dials (AI dialer, human agents, or humans first with AI overflow), the AI agent that dials, lines at once (1 to 20), and the prospect list. |

Campaigns sit on their own in the sidebar, between CRM and Operations, because a campaign spans both. Each campaign opens its own page at `/workspaces/<workspace>/campaigns/<campaign>` with three views:

- **Overview:** live calls and results, plus type, who dials or answers, queue, manager and staffing.
- **Contacts:** the CRM people on an outbound campaign with their dialing status, attempts and lead status (numbers masked). The campaign manager can add more people from CRM contacts here, and the Contacts page has a bulk Add to campaign action.
- **Team:** the campaign manager, the teams and the individual agents who work it. Teams can be created here.

**Ownership and staffing:**

| Who | Can do |
| --- | --- |
| Admins | Change any campaign and hand a campaign to another manager. |
| Managers | Create campaigns, which they then manage. Change status, contacts and staffing only on campaigns they manage. |
| Supervisors | See every campaign. |
| Agents | See only the campaigns they work, directly or through a team, read-only. |
| Quality analysts | No access. |

Human calls for a campaign go only to its assigned agents and teams; with nobody assigned, any available agent can take them. AI agents are not affected. Teams, team members and campaign assignments are tenant-scoped under row-level security, and tenant-aware foreign keys reject cross-tenant references.

When an outbound campaign is created it copies its prospect list, leaving out anyone marked do not call. Campaigns start as drafts. Status moves Draft → Running ⇄ Paused → Completed, and Completed is final. An outbound campaign needs contacts left to dial before it can run, and a queue can have only one running inbound campaign. Every create and status change is audited.

With `DEMO_SIMULATION=1`, running outbound campaigns dial pending contacts up to their line limit. An AI dialer runs every line at once, and human agents dial only when they are Available. About a quarter of attempts go unanswered, and an unreached contact is tried once more before it is marked No answer. Answered calls create or advance a lead. A campaign completes itself when no contacts are left. Inbound calls to a queue with a running campaign are tagged with it and are answered only by the agent type the campaign allows.

## Barge

A manager or admin can barge into a live call (talking or on hold) when they are the human agent's manager, set by the member's `reports_to` reporting line, or the owner of the AI agent on the call. Tenant role alone is not enough: the server checks the reporting line or ownership inside the tenant-scoped transaction, so an admin cannot barge a call that belongs to another manager's team. The Call dashboard shows a Barge button only on calls the signed-in person may join, marks joined calls with who joined, and offers Leave. Joining twice is idempotent, a second manager cannot join a call someone else already joined (409), and each join and leave is audited as `call.barge` and `call.barge.leave`. Barge records the supervision state only; live audio arrives with the voice milestone.

In the seed, ns-agent, maya.reyes and leo.tan report to ns-manager and ana.cruz reports to ns-admin. ns-manager owns the AI agents Aria and Iris, and ns-admin owns Orion.

## Navigation

Contacts, Prospecting and Leads sit under a CRM group, and the Call dashboard, Campaigns, Quality and Team performance under an Operations group. Both groups can be collapsed. On narrow screens they appear under CRM and Operations headings in the More menu. The signed-in user menu stays pinned to the bottom of the sidebar, and only the page area scrolls.

## Demo activity

Calls are synthetic, and customer numbers use the fictional 555 range, stored already masked. With `DEMO_SIMULATION=1`, the API process moves calls through queued, ringing, talking, hold, wrap-up and ended, roughly every 4 seconds. It does this for tenants whose plan includes the Call dashboard, under the tenant-scoped database role. It routes calls only to humans who set themselves Available and to idle AI agents, and it never changes a person's own status. Without the flag, the seeded calls stay as a static snapshot.

Seeded accounts: `ns-admin`, `ns-manager`, `ns-quality` and `ns-agent`. The colleagues `maya.reyes`, `leo.tan` and `ana.cruz` and the AI agents Aria, Orion and Iris fill out the floor. The colleagues cannot sign in.

There is no live voice or telephony integration. Live voice remains Milestone 4.
