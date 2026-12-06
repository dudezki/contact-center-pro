# Call center modules

Northstar Contact Solutions is a fictional call center company on Enterprise plan version 2. That version adds three modules. Plan versions are immutable, so Beacon CX stays on version 1 until a subscription administrator assigns the plan again, which always picks the latest version.

| Module | Depends on | What it shows |
| --- | --- | --- |
| Call dashboard (`calls`) | Conversations | Live calls with direction (inbound or outbound), queue, the human or AI agent on the call, status and time. Also shows agent states, queue waiting, longest wait, service level (answered within 20 seconds), AI share and abandon rate for the last 12 hours. |
| Quality (`quality`) | Conversations | Scorecards on closed, assigned conversations. Each scorecard rates greeting, accuracy, compliance, empathy and resolution from 1 to 5 and adds notes. A conversation gets one scorecard, and nobody scores their own work. |
| Team performance (`performance`) | Analytics, Quality | Handled volume, resolution rate, average handle time and average quality score for each agent. |

## Roles

| Role | Call dashboard | Quality | Team performance | Other (Analytics levels: docs/25-analytics.md) |
| --- | --- | --- | --- | --- |
| Admin | View all | View all, score | View | Members, assignment, exports. Analytics for the whole workspace. |
| Manager | View all | View all, score | View | Assignment, exports. Reads the roster but cannot change memberships. Analytics for their team. |
| Supervisor | View all | View all | | Exports. Analytics for their team. |
| Quality analyst | View all | View all, score | | Reads every conversation. Cannot update them. Analytics shows scorecards only. |
| Agent | Own calls only, plus agent and queue state. Sets their own status. | Own scorecards only | | Updates assigned conversations. Analytics shows their own work. |
| Viewer | | | | Analytics as workspace totals only |

An agent's status is one of Available, Break, Training or Offline. On a call and Wrap-up come from the agent's live calls and are not stored. The dashboard refreshes every 5 seconds while open.

## Quality review

In **Operations → Quality**, **Ready to score** lists the closed conversations without a scorecard (not your own) with their agent, queue, channel, when they opened, handle time and **evidence**: whether a recording and a transcript are available. Select **Score** (the star at the row's end) on one to review it; the magnifier beside it opens the conversation in the quick view. The page lists the queue and the scorecards under one list header: **Ready to score** (evaluators only, shown first while it has work) and **Scorecards** (**Your scorecards** for agents) are tabs with counts, with a search over conversation, agent, queue (and reviewer and notes on scorecards), then **Agent** (not for agents), **Queue**, **Channel** and, on scorecards, **Score** (85% and up, 70–84%, under 70%) chips. Both tables run edge to edge, page 25 rows at a time and keep every cell to one line; the scorecard's notes show on the detail line, ellipsized, and in full in the quick view. Opened and Evidence hide below 1180px wide. The right-side drawer loads evidence for the linked call and has three tabs:

- **Recording**: the call's waveform, drawn with [wavesurfer.js](https://wavesurfer.xyz) (pinned in `package.json`, Regions and Zoom plugins). Play or pause, zoom with the slider, the mouse wheel or a pinch, and drag across the waveform to select a stretch. **Set start** and **Set end** mark the selection at the playhead, for keyboard and touch use. A selection can be played, downloaded as a WAV file, or **attached to the scorecard**.
- **Transcript**: the call's transcript.
- **Scoring**: the five ratings, notes for the agent, and the attached clips, each with a label, playback, download and remove. **Save scorecard** is in the footer on every tab; it is enabled once every area is rated.

Clips are cut in the browser (`web/clips.ts`): the recording is decoded once at 16 kHz mono and a clip is a 16-bit PCM WAV. A scorecard takes up to 3 clips of up to 60 seconds each, 3 MB together (about 90 seconds). They are sent with the scorecard and stored with it in one transaction (`server/clips.ts`, `dashboard.evaluation_clips`, migration 024), so a failed save stores none. The server accepts only that exact WAV layout, with a length matching the marked stretch, and never decodes audio. Clips are played and downloaded from `GET /api/tenants/:id/quality/clips/:clip` by people who can read the scorecard: reviewers in the workspace and the agent it is about (others get 404). Like scorecards, clips are not edited or deleted. The scorecard quick view lists them with playback and download.

wavesurfer.js renders into a shadow root with one fixed `<style>` block. The CSP keeps `style-src 'self'` and allows that one block by its SHA-256 hash (`server/csp.ts`, used by the local server and the Vercel build). `tests/csp.test.ts` recomputes the hash from `node_modules` and fails when an upgrade changes it: update `WAVESURFER_VERSION` and the hash together. The Timeline plugin sets inline style attributes, which the CSP blocks, so it is not used.

Two sample call recordings are in the Quality queue on the Northstar **Sales line**: **Order spotlights for delivery** (2:57, answered by maya.reyes) and **Order a dozen red roses** (1:55, ana.cruz). Migration 025 creates each conversation with its own ended call and links the recording (`dashboard.call_recordings.asset_key`); `scripts/seed.ts` runs the same function after seeding. The audio ships with the web app (`web/assets/calls/`, mono 64 kbps MP3) and `web/callSamples.ts` holds each transcript, made from the audio with Whisper. Speaker labels were added by hand, and card numbers, CVV, phone numbers, email addresses and street numbers are masked in the text; the audio is unchanged, so play it only where that is acceptable. Each transcript line has a timestamp that plays the recording from that point. The spotlight call is a useful compliance example: the agent reads the full card number and CVV back to the caller. Linked voice-agent calls can show the transcript stored by the voice worker. The simulated dialer has no audio capture, and the voice worker does not store audio in the dashboard. Conversations with no linked evidence show an unavailable state.

## CRM

The CRM module (`crm`, Enterprise v2) is its own sidebar group with three pages. Admins and managers can change CRM records, supervisors can read them, and agents and quality analysts have no access.

- **Contacts:** the People model: name, phone, email, company, job title, segment (consumer, small business, enterprise), owner, source and a do-not-call flag. Phone numbers are unique per tenant by their digits. Marking someone do not call removes them from every campaign that has not reached them yet.
- **Prospecting:** prospect lists of up to 300 people, built by searching and filtering callable people who have no open lead. A list can be dialed by an outbound campaign, or turned straight into leads with Generate leads.
- **Leads:** people with buying interest, with status New → Contacted → MQL (marketing qualified: interested and a fit) → SQL (sales qualified: need, budget and timing confirmed; stored as `qualified`) → Converted or Lost. The first time a lead reaches MQL, SQL or Converted (Won) is recorded once in `lead_stage_events` and credited to the agent who last spoke with the person, for incentive points (docs/19-finance-incentives.md). A person has at most one open lead, and Converted and Lost are final. Leads come from outbound campaigns (an answered campaign call creates a Contacted lead), prospect lists, or by hand from Contacts.

People are personal data. They live in tenant-scoped tables under row-level security, every write is audited, and call records, campaign calls and the Leads page show a masked number (last four digits) instead of the phone. Only the Contacts page shows full numbers. All seeded people are synthetic, with numbers in the reserved 555-01xx range and example.com addresses. A production deployment would still need encryption at rest, retention rules and consent records for real contact data.

## Campaigns

The Campaigns pages (`campaigns` module, Enterprise v2, requires the Call dashboard and CRM) have their own sidebar group. Admins and managers create and run campaigns, supervisors can view them, agents see the campaigns they work, and quality analysts have no access.

| Type | What it does | Settings |
| --- | --- | --- |
| Inbound | Puts a published number on a queue. Callers dial in and wait in the queue; nothing is dialed out. Calls the queue receives while the campaign is running belong to it. | Queue that answers, the number callers dial, and who answers: AI agents, human agents, or both. |
| Outbound | Dials the people on a CRM prospect list in bulk at a set pace. | Who dials (AI dialer, human agents, or humans first with AI overflow), the AI agent that dials, lines at once (1 to 20), and the prospect list. |

Campaigns is its own sidebar group, between CRM and Operations, because a campaign spans both. It has two sub-pages, each listing one direction with its own figures:

| Page | Address | Lists | Figures | New campaign |
| --- | --- | --- | --- | --- |
| Inbound | `/workspaces/<workspace>/campaigns/inbound` | Inbound campaigns | Running, live calls, answered %, abandoned % | **New inbound campaign** opens the inbound form |
| Outbound | `/workspaces/<workspace>/campaigns/outbound` | Outbound campaigns | Running, live calls, reached %, contacts left to dial | **New campaign** menu with outbound calls (and the planned email, SMS and social channels) |

A campaign's direction is the `direction` column of `dashboard.campaigns` (`inbound` or `outbound`, fixed at creation). Each list page asks the server for one direction (`GET /api/tenants/:tenant/campaigns?direction=inbound|outbound`); any other value is a 400, and the role rules below still decide which campaigns come back. Without the parameter the endpoint returns both, which a campaign's own page and the Contacts page's Add to campaign (which asks for `outbound`) use. The bare `/campaigns` address opens the list this browser showed last (`localStorage` key `cc:campaign-list`, holding only `inbound` or `outbound`), or Outbound. In the sidebar, a campaign's own page marks the list of its direction.

Each campaign opens its own page at `/workspaces/<workspace>/campaigns/<campaign>`. The words `inbound` and `outbound` are never a campaign slug, so the list addresses and campaign addresses cannot collide: migration `036_campaign_list_slugs.sql` makes a campaign named "Inbound" get `inbound-campaign`, renames any existing campaign that held one of the two words (its old address now opens the list of its direction) and adds a check constraint. Links that used a campaign's id still resolve to its slug.

The campaign header shows what the campaign is (direction, status, queue, who dials or answers, manager). On its right, when an assistant speaks on the campaign's calls, that agent's card (nickname, Gatekeeper or role name, voice provider, and **Simulate** for people who may simulate) sits over a pill of who else works the campaign (`web/StaffStack.vue`): its teams and agents as overlapping avatars, three and then "+N". Each circle has the name as a tooltip, and the pill is one button named after the people in it. It opens everyone, the AI agent first, on the shared popover surface ("Staffed by · N", each with Team · N people or Agent) and a **Manage team** link (or **Open the Team tab** for people who cannot change it) to the Team tab, where staffing is edited. Without an agent card the AI agent leads the pill. A campaign with nobody assigned says "Any available agent"; its manager gets an Assign people link to the Team tab. On a phone the agent card takes the row and the pill wraps under it. The campaign page has these views:

- **Overview:** one bordered row of four figures (live calls in the signal colour; inbound: answered, average wait with abandoned %, average talk with % handled by AI; outbound: reached, left to dial, average talk), then type, who dials or answers, number or starting list, queue and manager as columns under a rule.
- **Contacts:** the CRM people on an outbound campaign with their dialing status, attempts and lead status (numbers masked). The campaign manager can add more people from CRM contacts here, and the Contacts page has a bulk Add to campaign action.
- **Team** (`web/CampaignTeam.vue`): the campaign manager (a `UiSelect` with each person's role; only admins can change it), the teams and the individual agents as checkbox cards with "N selected" counts. A team card lists its members; an agent already in a selected team says "Already in <team>". **New team** opens the shared drawer to name a team and pick its members; the new team is then selected and saved with the staffing. A save bar sums up who will take human calls ("3 people will take human calls · Billing desk + maya.reyes") with **Discard** (back to what is saved) and **Save staffing**. People who cannot change staffing see the manager, the assigned teams and agents without checkboxes. `GET …/campaigns/:slug` returns each team's `memberIds` (in the order of its member names) and each manager option's `role` for this tab.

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

## Call records

**Operations → Call records** (`/workspaces/:id/call-records`) is the call detail record (CDR) list: one row per call, newest first, 100 at a time with **Show older calls**. It comes with the Call dashboard module and needs the `calls` permission. Agents see only calls they handled; every other role sees the whole workspace. The data comes from the calls themselves (`server/records.ts`), so there is no separate table or migration:

- `dashboard.calls`: start, answer and end times, direction, agent (human or AI), queue, campaign and the masked customer.
- `dashboard.dialer_calls`, for calls placed from the global dialer: the workspace caller ID, the dialed number (masked to its last four digits), billed seconds, the per-minute rate and the charge. These tables are read under the control role, as the dialer does (migration 019).
- `dashboard.voice_sessions`, for voice-agent calls: why the call ended.

Each row shows an **outcome**: Answered, Missed (ended without an answer), Abandoned (the caller hung up in the queue) or In progress, with wait, talk and charge. Filters for the period (today, 7, 30 or 90 days), direction and outcome are kept in the address (`?range=30d&direction=inbound&outcome=answered`), so a filtered view can be shared or reloaded. The totals (calls, answered share, average wait and talk, dialer charges) cover the whole filtered period, not only the loaded rows.

Layout (docs/UI-STANDARDS.md): the totals, then the shared list header with the outcome as tabs (All calls, Answered, Missed, Abandoned, In progress) and a search, then a bar with **Period** and **Direction** chips, Reset and **Export CSV**, then the edge-to-edge table, 25 rows a page (`web/TablePager.vue`) over the rows already loaded, with "{n} of {total} calls loaded" and **Show older calls** under it. The tab counts come from the last load without an outcome filter for the same period and direction, since the server's totals follow the outcome filter; until there is one only the chosen tab shows a count. The search narrows only the loaded rows (agent, numbers, queue, campaign, call id) and the export ignores it. Wait and Charge hide below 1180px wide and on phones, where each row becomes a card; long routes, queues and campaigns ellipsize with the full value in a tooltip.

`GET /api/tenants/:id/call-records` takes `range`, `direction`, `outcome` and `before` (the `next` cursor of the previous page). **Export CSV** (`GET …/call-records/export`, same filters, up to 5,000 rows) also needs the `exports` permission and is audited as `call_records.export`. Cells that a spreadsheet would run as a formula (starting with `=`, `+`, `-` or `@`) are prefixed with a quote, so masked numbers such as `+1 (555) •••-0100` appear as `'+1 (555) •••-0100`.

## Barge

A manager or admin can barge into a live call (talking or on hold) when they are the human agent's manager, set by the member's `reports_to` reporting line, or the owner of the AI agent on the call. Tenant role alone is not enough: the server checks the reporting line or ownership inside the tenant-scoped transaction, so an admin cannot barge a call that belongs to another manager's team. The Call dashboard shows a Barge button only on calls the signed-in person may join, marks joined calls with who joined, and offers Leave. Joining twice is idempotent, a second manager cannot join a call someone else already joined (409), and each join and leave is audited as `call.barge` and `call.barge.leave`. On a real voice-agent call (one with a LiveKit room, `docs/15-voice-agent.md`) the barge panel also joins the call's audio. The manager joins **listening only**: the microphone is on only while they hold **Hold to speak** (pointer, or Space/Enter while the button has focus) and turns off on release, when the window loses focus or when the tab is hidden. The customer hears the manager; the AI agent stays linked to the caller and does not hear or answer them. `POST /api/tenants/:id/calls/:call/barge-audio` repeats the barge checks and returns a LiveKit token for that room that may only subscribe and publish a microphone (no data channel, no agent dispatch), audited as `call.barge.audio`. Simulated calls have no audio (409 `call_has_no_audio`) and show a disabled button. Hiding the panel or leaving the call disconnects the audio. A manager whose barge is revoked is cut off when the panel's next check fails (within about 3 seconds); the server does not yet remove them from the LiveKit room itself.

In the seed, ns-agent, maya.reyes and leo.tan report to ns-manager and ana.cruz reports to ns-admin. ns-manager owns the AI agents Aria and Iris, and ns-admin owns Orion.

## Navigation

Contacts, Prospecting and Leads sit under a CRM group, and the Call dashboard, Campaigns, Quality and Team performance under an Operations group. Both groups can be collapsed. On narrow screens they appear under CRM and Operations headings in the More menu. The signed-in user menu stays pinned to the bottom of the sidebar, and only the page area scrolls.

## Demo activity

Calls are synthetic, and customer numbers use the fictional 555 range, stored already masked. With `DEMO_SIMULATION=1`, the API process moves calls through queued, ringing, talking, hold, wrap-up and ended, roughly every 4 seconds. It does this for tenants whose plan includes the Call dashboard, under the tenant-scoped database role. It routes calls only to humans who set themselves Available and to idle AI agents, and it never changes a person's own status. Without the flag, the seeded calls stay as a static snapshot.

Seeded accounts: `ns-admin`, `ns-manager`, `ns-quality` and `ns-agent`. The colleagues `maya.reyes`, `leo.tan` and `ana.cruz` and the AI agents Aria, Orion and Iris fill out the floor. The colleagues cannot sign in.

There is no live voice or telephony integration. Live voice remains Milestone 4.
