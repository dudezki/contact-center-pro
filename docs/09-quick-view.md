# Quick view and quick edit

Every data table has a control column at the end of each row with up to two icon buttons:

- **Magnifier (quick view).** Records with a full profile open their own page at a readable address. Summarized rows open the slide-out drawer.
- **Pencil (quick edit).** This button appears only for roles that may change the record. It opens the same drawer with a short form.

## Where each row opens

| Table | Magnifier opens | Pencil (who sees it) |
| --- | --- | --- |
| Contacts, campaign contacts, prospect list people | Contact page `/workspaces/:id/contacts/:slug` | Contacts table and contact page: admins and managers (`crm_manage`) |
| Leads | Lead page `/leads/:slug` | Admins and managers, open leads only |
| Campaigns (inbound and outbound) | Campaign page `/campaigns/:slug` | No pencil: status and staffing stay on the campaign page |
| Members | Member page `/members/:slug` (admins) | Admins, active members only |
| Conversations | Drawer: status, queue, assignee, handle time, scorecard | Roles with `update`. The assignee field appears only with `assign` |
| Live calls | Drawer: caller (masked), agent, queue, campaign, wait and talk time. It refreshes while the call is live | None |
| Queues (Call dashboard) | Drawer: queue figures and its live calls, each with its own magnifier | None |
| Scorecards | Drawer: breakdown, notes, reviewer, and a link to the conversation | None |
| Prospect lists | Drawer: people (each links to their contact page) and the campaigns dialing the list | None |
| Team performance | Drawer: channel breakdown, latest scorecards, teams, and a member profile link for admins | None |

Analytics legends are chart keys, not records, so they have no control column. The checkbox pickers used to build lists and add campaign contacts have none either, because opening a page there would lose the selection.

## Slugs

`db/migrations/009_slugs.sql` adds a `slug` column to `people`, `leads`, `campaigns` and `memberships`:

- A slug is generated on insert by a trigger, from the name only: `full_name`, the campaign name, the lead's person, or the member's username. It is never generated from a phone number or email.
- A slug is lowercase ASCII with hyphens, up to 60 characters. Common accented letters fold to plain letters, so "Rhéa" becomes `rhea`.
- A slug is unique per tenant and table. The second "Ana Cruz" becomes `ana-cruz-2`. A transaction-level advisory lock on the base slug serializes concurrent inserts of the same name.
- A slug never changes, even when the contact is renamed, so links keep working. Updating it raises an error.
- Campaign links from before this change used the campaign id (`/campaigns/<uuid>`). The app looks the id up and replaces the address with the slug.

A slug is not an access check. Every detail endpoint authorizes the caller first, with the same role, plan and workspace checks as the list the row came from. It then reads under the tenant-scoped role, so row-level security still applies. A slug from another workspace resolves to 404 or 403. Pages send `Referrer-Policy: no-referrer`, so names in addresses do not leak to other sites.

## Endpoints

| Method and path | Permission | Notes |
| --- | --- | --- |
| `GET contacts/:slug` | `crm` | Full phone, as on the Contacts list. Includes the `activity` timeline |
| `GET leads/:slug` | `crm` | Masked phone. Returns `owners` for managers |
| `GET campaigns/:slug` | `campaigns` | Agents see only the campaigns they work |
| `GET members/:slug` | `members` | Admins |
| `GET conversations/:id` | `conversations` | Agents see only their own conversations. The scorecard appears only with `quality` |
| `GET calls/:id` | `calls` | Agents see only their own calls. The transcript stays in the barge panel |
| `GET prospecting/:id` | `crm` | |
| `GET performance/:userId` | `performance` | Active agents only |
| `PATCH contacts/:id` | `crm_manage` | Optional `name`, `phone`, `email`, `company`, `title`, `segment`, `doNotCall`, `location` and `linkedinUrl`. Each is validated like a new contact. `company` sets the contact's primary company by name, finding or adding it (docs/24-companies.md). A phone number that belongs to another contact returns 409 |
| `POST industries` | `crm_manage` | `name`, 1 to 80 characters after trimming and collapsing spaces. Adds it to the workspace's industries, or finds the one already there in another case. Answers `{ name, created }` with the list's spelling. 409 `industry_limit` past 200. Audited as `industry.create` |
| `POST contacts/:id/notes` | `crm` | Plain-text `body`, 1 to 2,000 characters. Notes are never edited or deleted. Each one is audited as `person.note` |
| `PATCH leads/:id` | `crm_manage` | Optional `status` and `ownerId`. The owner must be an active admin, manager or supervisor. Closed leads return 409 |

Quick edit for conversations and members uses the existing `PATCH conversations/:id` and `PATCH members/:id`. The form sends only the fields that changed.

## Drawer

`web/QuickView.vue` is the shared drawer. The barge panel and every quick view and quick edit use it:

- It slides in from the right edge and is a modal dialog. The page behind it is inert.
- Escape, the close button or a tap outside it closes the drawer.
- Focus moves to the close button when it opens and returns to the button that opened it when it closes.
- With reduced motion turned on, it appears without sliding.
- Closing quick edit with unsaved changes asks for confirmation first.

## Tables on phones

At 640 px wide and below, every data table shows each row as a card, so no table scrolls sideways. The `v-cards` directive (`web/cards.ts`) marks a table for this. It copies each column heading onto its cells as a label and sets explicit table roles, so screen readers still read the cells as a table after the CSS changes their layout.

- The first cell is the card's title. The magnifier and pencil sit at its top right, and a selection checkbox at its top left.
- Other cells show their column name above the value, two to a line. A cell holding only a control, such as a status dropdown or the Barge button, takes the full width.
- Columns already hidden on small screens (`hide-sm`) stay hidden, and empty cells take no space.

## Contact record page

The contact page is a three-column record:

- **About (left).** Phone, email, job title, segment, owner, calling preference, source, last contact and created date.
- **Activity (center).** Edge to edge, with no padding around the head: an underlined tab row, the note box flush
  under it (no border of its own), then a timeline, newest first, with filters for notes, calls, conversations, and leads and campaigns. Calls and conversations open in the drawer, and leads and campaigns open their pages.
- **Rail (right).** A full-height column of cards with its own scroll. The pinned head (name, phone and email, the
  activity tabs and the note box) sits over About and Activity only, so the rail runs from the top bar to the bottom
  of the window. It has no buttons of its own; each action sits in its card. From the top: **Related** cards (companies: the first three, primary first, with View more, and Associate for managers; leads,
  campaigns, prospect lists, each with a count and an empty state; the Leads card's footer offers Make lead while the
  contact has no open lead), then **Integrations**: one card per source that has written to this contact, or, for
  managers, an Enrichment card with Enrich while nothing has. Today that is each enrichment source (Data Hub, Apollo): its mode (Built in, Sample data, Live), when it
  last ran, its latest three changes with "Show all", and Enrich again for managers. A new integration adds a card
  with the same parts (icon, title, status chip, rows, footer); the rail scrolls rather than squashing cards.

Managers change the basic details one field at a time in its popover (`web/ContactField.vue`). The photo, name and
web pages are the exception: they are edited together in the **Edit profile** drawer, opened from the pencil beside
the name or by pressing the photo (docs/24-companies.md, "Editing a profile"). The Contacts table keeps its row Quick edit. At 900 px and below the rail drops under the
activity as a plain section; on phones everything stacks.

### Industry

A company's Industry (a contact's, before companies; docs/24-companies.md) is picked from a list, so the same industry is spelled one way across the workspace and reports
and filters can group by it. Each workspace has its own list (`dashboard.industries`, migration 042, row-level
security like every tenant table): another workspace never sees or changes it.

- **Starting list.** Every workspace starts with a standard list of 24 industries (`dashboard.standard_industries()`),
  added by a trigger when the workspace is created. Migration 042 gave existing workspaces the same list plus every
  value their contacts already used, in its most used spelling, and rewrote contacts whose value differed from that
  spelling only in case or spacing.
- **Picking.** In the field's edit popover on the company page, people who can edit companies (`crm_manage`: admins and managers) choose
  from the list. The company page sends the list (`industries`) only to them. The server accepts an industry only
  if it is on the workspace's list, matching any case and spacing, and stores the list's spelling.
- **Adding.** "Add industry" under the list swaps it for a name box. Save adds the name (`POST industries`) and sets
  the company to it. Spacing is tidied and the first letter capitalised, like the standard list. A name already on the list in another spelling is simply chosen. Entries are not renamed or
  removed from the app, so a stored value never loses its entry.
- **Enrichment.** Applying an enriched industry stores it in the list's spelling and adds it to the list when the
  list lacks it, so every stored industry is on its workspace's list.

`db/migrations/010_contact_activity.sql` adds `contact_notes` and a nullable `person_id` on `calls` and `conversations`. The migration fills in `calls.person_id` for campaign calls that already name their contact, and the dialer now sets it on new calls. Each kind of activity appears only for roles that can read it on its own page.

## Sticky table headers

In the content area, a table's header row sticks under the top bar while the page scrolls. A wrapper becomes a sideways scroller only when its table is wider than the page. `web/cards.ts` measures this and adds the `scrolls` class, and those tables keep a header that does not stick. On laptop widths (1180 px and below), the Contacts table hides its Segment and Owner columns so that it still fits.
