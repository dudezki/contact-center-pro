# Campaign setup

Each campaign page has a **Setup** tab (Overview · Setup · Contacts · Team) that says how the campaign is worked.

| Section | Fields |
| --- | --- |
| Goal and script | Objective, opening line, call script (up to 8,000 characters, blank line between steps), up to 12 qualifying questions, up to 12 objection/answer pairs, closing and next step, required disclosure |
| AI persona | Name, tone (professional, friendly, consultative, direct, empathetic), language, instructions, guardrails, when to hand off to a human. Shown only when the campaign uses AI or blended agents; saved values are kept if the mode changes later |
| Ideal customer profile | Industries, regions and job titles (up to 20 each), company size bands, pain points, value proposition, disqualifiers |

**Find matches** (outbound campaigns, for the people who may change the setup): the Ideal customer profile section
opens a drawer of the companies already in the workspace's CRM that fit the **saved** profile, scored as in
docs/24-companies.md (Ideal customers), partial fit or better, best first, up to 50. The profile describes the customers
of the client the campaign works for, so the section names that client (Knowledge → Company name) when it is set. Each
company lists the contacts who could join: not marked do not call and not on the campaign yet, those whose job title
matches the profile first and ticked (**Role match**). **Add** posts the ticked people to the campaign's contacts
(`POST campaigns/:id/contacts`, which checks them again). Route: `GET /api/tenants/:tenant/campaigns/:id/matches`
(`campaign_manage` and the campaign's ownership check; 409 `inbound_has_no_contacts` for inbound). The workspace's own
profiles live on the Companies page instead.

## Creating a campaign: channels

Campaigns has two lists (docs/08-call-center-modules.md, "Campaigns"), and each starts a campaign of its own
direction. The Inbound list has a **New inbound campaign** button that opens the inbound form. The Outbound list has a
**New campaign** button (`web/NewCampaignMenu.vue`, given the outbound channels through its `channels` prop) that opens a
menu of channels from `web/campaign-channels.ts`: Outbound calls can be created; Email marketing, SMS and Social media
are listed as "Coming soon" for a later phase and cannot be chosen. The create form reads the same list.
To add a channel: build its create form and server support (`server/campaigns.ts`, which today accepts only
`inbound` and `outbound`), then set `available: true` for it.

## Live calls in the lists

Both lists show which campaigns have a call on the line right now (`web/campaign-live.ts`, tested in
`tests/campaign-live.test.ts`).

- **Live** means at least one call on the campaign is ringing or connected (`ringing`, `active`, `hold`). Wrap-up does
  not count, because the caller has gone. The server returns `onCall` and `onCallSince` (when the longest of those
  calls started) per campaign, plus `serverTime`, so the browser ticks the timer every second on the server's clock.
- A leading 56px column shows `web/LiveIndicator.vue`: a pulsing red dot for a live campaign (still under reduced
  motion, labelled "Live call in progress"), a small grey dot otherwise. Live rows get a red left edge, a warm tint and
  a chip after the name: "{n} on call · {longest mm:ss}". A one-line legend under the table explains the dot.
- The **Live campaign calls** stat card counts calls on the line. Its caption is "{campaigns} campaign(s) · longest
  {mm:ss}" on Inbound and "{busy} of {total} lines busy" on Outbound, where the lines are the pacing of running
  campaigns plus any line still busy on a campaign paused mid-call. Outbound's Lines column turns red while busy.
- Rows change without a reload: on the `campaigns` live update when Ably is set up, otherwise on the five-second
  refresh of the open list.
- Under the table, a footer pinned to the bottom of the screen ("Showing {n} of {total} … campaigns · {live} live ·
  {calls} on call", then the legend). A short list's page fills the screen so the footer still sits at the bottom; a
  long list scrolls under it.
- Above each table: a segmented filter (All, Live, Running, Paused/Draft, Completed, each with its count) and a search
  over the name, queue, manager, dialer and number (digits match however the number is written).
- Status is a soft pill: Running green, Paused amber, Draft grey, Completed blue-grey. "Answered by" and "Dialed by"
  show an AI badge (with the dialer's name on Outbound) and an avatar stack of the assigned people and teams, or an
  "any agent" icon when nobody is assigned (`web/StaffAvatars.vue`).
- Each row has one "⋯" menu (`web/RowMenu.vue`): View; Simulate (opens the simulator drawer over the list, without
  leaving it, for people who manage the campaign, when AI answers or dials); Start, Pause or Resume; Mark completed (confirmed, cannot be undone); Duplicate
  (a draft "Copy of …" with the same settings, manager and staffing; Outbound snapshots the prospect list again; calls,
  results and the Setup tab are not copied); Archive (confirmed; a running campaign must be paused or completed first,
  `campaign_running`). Archived campaigns (`campaigns.archived_at`, migration 038) leave the lists and the "Add to
  campaign" picker but keep their page, calls and results. There is no unarchive in the app yet.
- **The campaign page has the same status controls** under its title (`web/CampaignHead.vue`), for people who may edit
  it: Start (a draft), Pause or Resume, and Mark completed (type the slug to confirm). Each change shows a toast.
- **The status controls everything that runs on its own.** Only a running campaign dials (the simulator and the AI
  dialer), restarts a demo list, gets new simulated callers, or takes real phone calls on its number (LiveKit worker
  and Vapi; docs/15-voice-agent.md). Pause stops new calls at once; calls already connected finish normally. Manager
  test calls work in any status.

## Access

- Read: everyone who can open the campaign. Agents see it as a read-only **call guide** on the campaigns they work.
- Change: the campaign's manager and admins (`campaign_manage` plus the same ownership check as staffing). Enforced in `saveCampaignSetup` (`server/campaigns.ts`), route `PUT /api/tenants/:tenant/campaigns/:id/setup`.
- Every value is validated on the server and by table constraints (migration `010_campaign_setup.sql`). The table is tenant-scoped with RLS and a composite foreign key to the campaign, so a setup can never point at another tenant's campaign.

## Concurrent edits

The setup carries a `version`. A save sends the version it was edited from; if someone saved in between, the server answers `409 setup_changed` and the edit stays in the form so nothing is lost silently. Each save is audited as `campaign.setup`.

## Simulating the linked voice agent

When an active voice assistant is selected (or the inbound campaign uses the workspace Gatekeeper), its manager can open **Simulate in campaign** from the AI persona section. The shared drawer offers:

- **Type**, which runs the agent's own model with the campaign's saved script, qualifying questions, objections, closing, guardrails, hand-off rules and ideal customer profile.
- **Talk**, which starts a browser voice call through the agent's configured LiveKit or Vapi path and uses the same saved campaign context.

The drawer labels the provider used for Talk. Unsaved Setup changes block both modes until saved; the agent-profile simulator likewise blocks on unsaved voice-profile changes. The server checks campaign ownership, AI mode, direction and that the agent is the one actually selected for the campaign (including the inbound Gatekeeper fallback).

## Demo data

### Demo campaigns (`scripts/seed-campaigns.ts`)

Added once to the Northstar workspace, on a fresh database (`scripts/seed.ts`) and on one already seeded
(`scripts/vercel-db.ts`, and `npm run local:setup` locally); an audit marker (`campaign.sample:round-1`) stops it
from running twice.

- **Outbound, running (debt collection):** RCBC credit card, EastWest personal loan, Security Bank auto loan and Maya
  Credit collections. Each has 40 synthetic account holders on its own prospect list, the AI dialer Remy (blended
  campaigns put the Collections desk team first), a collections script with a disclosure and hardship handoff, a few
  calls earlier today and calls on the line when seeded. The simulator keeps dialing at each campaign's pace. These
  four are flagged `demo_loop` (migration 039), so when a list is worked the simulator starts it over instead of
  completing the campaign; they stay live until someone pauses or completes them. Other outbound campaigns,
  duplicates included, still complete when their list is worked. A database seeded before the flag existed gets it
  once (audit marker `campaign.sample:loop-1`), and any of the four that had completed is restarted.
- **Start the outbound numbers over before a demo:** `npm run demo:reset-outbound` (`scripts/demo-reset-outbound.ts`).
  For Northstar's running and paused outbound campaigns plus the four collections campaigns, it deletes their calls,
  puts every contact back to not yet dialed and sets the collections campaigns running, so dialing, reached and to
  dial count up from zero as the simulator works the lists. Leads stay. `--dry-run` only prints what it would reset,
  `--workspace <slug>` picks another workspace, and a database that is not on this machine also needs `--yes`.
- **Inbound:** Credit card customer care, Lost and stolen card hotline, Order status and returns, Flight changes and
  rebooking, Mobile and broadband support (running) and Insurance claims intake (paused), each on its own queue with
  about ten hours of calls.
- Synthetic data only: invented names, fictional 555-01xx numbers, example.com addresses. The bank names are labels;
  nothing is a bank's real script, terms or contact details.

The seed gives *Plan renewal reminders* a full script, persona (Ava) and ICP, and *Billing hotline* a script. Databases seeded before this change (for example the hosted demo) start with empty setups that managers fill in.
