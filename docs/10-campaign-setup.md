# Campaign setup

Each campaign page has a **Setup** tab (Overview · Setup · Contacts · Team) that says how the campaign is worked.

| Section | Fields |
| --- | --- |
| Goal and script | Objective, opening line, call script (up to 8,000 characters, blank line between steps), up to 12 qualifying questions, up to 12 objection/answer pairs, closing and next step, required disclosure |
| AI persona | Name, tone (professional, friendly, consultative, direct, empathetic), language, instructions, guardrails, when to hand off to a human. Shown only when the campaign uses AI or blended agents; saved values are kept if the mode changes later |
| Ideal customer profile | Industries, regions and job titles (up to 20 each), company size bands, pain points, value proposition, disqualifiers |

## Creating a campaign: channels

Campaigns has two lists (docs/08-call-center-modules.md, "Campaigns"), and each starts a campaign of its own
direction. The Inbound list has a **New inbound campaign** button that opens the inbound form. The Outbound list has a
**New campaign** button (`web/NewCampaignMenu.vue`, given the outbound channels through its `channels` prop) that opens a
menu of channels from `web/campaign-channels.ts`: Outbound calls can be created; Email marketing, SMS and Social media
are listed as "Coming soon" for a later phase and cannot be chosen. The create form reads the same list.
To add a channel: build its create form and server support (`server/campaigns.ts`, which today accepts only
`inbound` and `outbound`), then set `available: true` for it.

## Access

- Read: everyone who can open the campaign. Agents see it as a read-only **call guide** on the campaigns they work.
- Change: the campaign's manager and admins (`campaign_manage` plus the same ownership check as staffing). Enforced in `saveCampaignSetup` (`server/campaigns.ts`), route `PUT /api/tenants/:tenant/campaigns/:id/setup`.
- Every value is validated on the server and by table constraints (migration `010_campaign_setup.sql`). The table is tenant-scoped with RLS and a composite foreign key to the campaign, so a setup can never point at another tenant's campaign.

## Concurrent edits

The setup carries a `version`. A save sends the version it was edited from; if someone saved in between, the server answers `409 setup_changed` and the edit stays in the form so nothing is lost silently. Each save is audited as `campaign.setup`.

## Simulating the linked voice agent

When an active AI Layer voice agent is selected (or the inbound campaign uses the workspace Gatekeeper), its manager can open **Simulate in campaign** from the AI persona section. The shared drawer offers:

- **Type**, which runs the agent's AI Layer model with the campaign's saved script, qualifying questions, objections, closing, guardrails, hand-off rules and ideal customer profile.
- **Talk**, which starts a browser voice call through the agent's configured LiveKit or Vapi path and uses the same saved campaign context.

The drawer labels the provider used for Talk. Unsaved Setup changes block both modes until saved; the agent-profile simulator likewise blocks on unsaved voice-profile changes. The server checks campaign ownership, AI mode, direction and that the agent is the one actually selected for the campaign (including the inbound Gatekeeper fallback).

## Demo data

The seed gives *Plan renewal reminders* a full script, persona (Ava) and ICP, and *Billing hotline* a script. Databases seeded before this change (for example the hosted demo) start with empty setups that managers fill in.
