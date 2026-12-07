# Companies

**Status:** built (migration 043, `server/companies.ts`, `web/Companies.vue`, `web/CompanyPage.vue`).

A company is a CRM record of its own: an organisation the workspace's contacts work for. Before this, a contact's
company was free text on the contact, with the company's industry, size and website copied onto every contact at it.
Now a company holds those details once, and contacts link to it.

Code:
- database: `db/migrations/043_companies.sql` (`companies`, `company_contacts`, `company_field_changes`,
  `companies_from_contacts()`), isolation test `db/tests/companies_isolation.sql`;
- server: `server/companies.ts` (list, create, edit, history, link and unlink), `companyProfile()` in
  `server/details.ts`, enrichment's company fields in `server/enrichment.ts`;
- pages: `web/Companies.vue` (list and New company drawer), `web/CompanyPage.vue` (record page), the Companies card
  and the Company field on `web/ContactPage.vue`.

## Model

- **Company.** `name` (1 to 120 characters, unique in the workspace whatever the case), `industry` (from the
  workspace's industry list, docs/09-quick-view.md, Industry), `company_size` (`1-10` to `1001+`), `website`,
  `linkedin_url` (a LinkedIn company page, `/company/…`), `facebook_url`, `instagram_url`, `youtube_url` (`@handle`,
  `channel/…` or `c/…`), `x_url` (x.com or twitter.com, a 1 to 15 character handle; migration 045), `location`, an
  optional photo (its logo, `photo_hash`; migration 046), and a `slug` for its page
  (`/workspaces/:id/companies/:slug`). Renaming keeps the slug, so links keep working.
- **Links.** `company_contacts` links contacts and companies many to many. Each contact has at most one **primary**
  company (a partial unique index). The primary company is what the Contacts list, prospecting, leads, campaigns and
  list drawers show as the contact's company (`primaryCompanySql()` in `server/companies.ts`).
- **History.** Each change to a company's details is a `company_field_changes` row (old value, new value, who,
  correlation id), like a contact's field history. Enrichment writes there too.
- **Photos.** A company's logo and a contact's photo live in `company_photos` and `person_photos` (migration 046),
  one per record, deleted with it. As for assistant avatars, the browser crops the picture to a centred square and
  scales it to 256×256, and the server takes only PNG, JPEG or WebP recognised by their bytes (never SVG), up to
  256 KB, and serves it with a sandbox CSP and `nosniff`. The record keeps the picture's SHA-256 (`photo_hash`), so a
  list names the picture without reading it and its URL (`…/photo?v=<hash>`) changes with it.
- **A contact's web pages.** A contact has the same `facebook_url`, `instagram_url`, `youtube_url` and `x_url` as a
  company, in the same shapes, beside its LinkedIn profile (migration 046); the contact field history accepts them.
- **Related records.** Leads, calls, conversations, notes, campaigns and prospect lists belong to contacts; a company
  reaches them through its linked contacts. Nothing is copied onto the company.
- **Isolation.** All three tables have `tenant_id`, row-level security on `dashboard.tenant_id`, grants for
  `dashboard_tenant` only (companies cannot be deleted from the app; field history is append-only), and nothing for
  `dashboard_control`. Links are foreign keys on `(tenant_id, …)`, so a contact can never link to another workspace's
  company.

## Moving from free text

`dashboard.companies_from_contacts()` turns the old free-text names into companies:

- one company per name in a workspace, matching case and spacing, spelled the way most of its contacts spell it;
- the industry, size and website its contacts hold most often;
- each of those contacts linked to it as primary, but only when it has no primary company yet, so running it again
  never moves anyone and returns 0.

Migration 043 runs it for every workspace; `scripts/seed.ts` runs it after adding the demo contacts, and
`scripts/vercel-db.ts` runs it on each build of an already seeded database, to pick up names that older code wrote
while a preview build had already migrated production.

`people.company`, `industry`, `company_size` and `website` stay in place but new code neither reads nor writes them,
so rolling back to the old code loses nothing (it sees the values as they were before 043).

## Ideal customers

Two kinds of ideal customer profile (ICP) share one shape: industries, company size bands, regions and the job titles
to reach (what a good fit looks like), plus pains, value proposition, talk track and disqualifiers (how to talk to
them).

- **Workspace profiles** (`icp_profiles`, migration 045): the customers the workspace itself wants. Edited on the
  Companies page's **Ideal customers** view (`?view=ideal-customers`). Names are unique per workspace whatever the case;
  lists hold up to 20 items of 60 characters; sizes use the company bands.
- **Campaign profiles**: the ideal customer profile on a campaign's Setup tab (docs/10-campaign-setup.md), which
  describes the customers of the client the campaign works for (its knowledge `companyName`).

**Fit scoring** (`scoreFit` in `server/icp.ts`, tested in `tests/icp.test.ts`) is plain code, no model:

| Factor | Weight | Matches when |
| --- | --- | --- |
| Industry | 40 | The company's industry loosely matches one in the profile |
| Size | 25 | The company's band is in the profile (a campaign's `1001-5000` and `5000+` both match `1001+`) |
| Region | 20 | The company's location loosely matches one in the profile |
| Contact title | 15 | One of the company's contacts has a title that loosely matches one in the profile |

"Loosely" means one text contains the other once case and spacing are gone ("Hospitals and health care" matches
"Healthcare"). Job titles also match when they share a word of five letters or more ("Head of operations" and
"Operations lead"); industries do not, so "Health, wellness and fitness" is not "Hospitals and health care". A factor the profile leaves empty does not count. A factor
the company has no data for is **unknown**, not a miss. When less than half of the profile's weight is known, the
company **needs data** instead of a score. Otherwise the score is matched weight over known weight, 0 to 100:
**strong** from 75, **partial** from 45, **off profile** below. A company whose industry is known and not in the
profile is **off profile** whatever its score, since industry is what a profile is about.

Where fit shows:

- **Companies list:** a fit pill per company (hover or focus lists the factors) and tabs by band, scored against the
  **Fit for** choice: any workspace profile or any live campaign with a profile (the first one by default).
- **Company page:** the **Ideal-customer fit** card: the best-scoring profile with its factors as a checklist, then
  every other profile and campaign with its band.
- **Contact page:** **How to talk to …**: the most recent live campaign the contact is in whose setup has a profile
  (its pains, value, disqualifiers and up to three objections), otherwise the workspace profile the contact's primary
  company fits best (strong or partial), with its talk track. A matching job title shows **Decision role**.
- **Campaign setup:** **Find matches** (docs/10-campaign-setup.md).

## Who can do what

| Action | Permission | Roles |
| --- | --- | --- |
| Open Companies and company pages | `crm` | admin, manager, supervisor |
| Add, edit, link and unlink; upload or remove a company's or contact's photo | `crm_manage` | admin, manager |
| Add the company's contacts to a campaign | `campaign_manage`, and running that campaign | admin, manager |
| Read ideal customer profiles and fit | `crm` | admin, manager, supervisor |
| Add, edit and delete workspace profiles | `crm_manage` | admin, manager |

A company in another workspace answers 404; a supervisor writing answers 403. Every write is audited:
`company.create`, `company.update`, `company.link`, `company.unlink`, `company.enrich`, `company.photo`,
`company.photo_remove`, `person.photo`, `person.photo_remove`, `icp.create`, `icp.update`, `icp.delete`.

## API

All under `/api/tenants/:tenant`.

| Route | Permission | Notes |
| --- | --- | --- |
| `GET companies?fit=` | `crm` | Every company with its web pages, `enrichedAt`, `contacts` and `openLeads` counts and `fit`, plus `canManage`, (for managers) `industries`, `fitTargets` (`{ key, kind, label, client }`) and `fitFor`, the target scored. `fit` is a target key, `icp:<id>` or `campaign:<id>`; an unknown key falls back to the first |
| `POST companies` | `crm_manage` | `name`, optional `industry`, `companySize`, `website`, `linkedinUrl`, `facebookUrl`, `instagramUrl`, `youtubeUrl`, `xUrl`, `location`. Answers `{ id, slug, name }`. 409 `company_exists` for a name already used in any case |
| `GET companies/:slug` | `crm` | The company page: details, `fits` (every target scored, best first), `contacts` (with `primary` and an open lead's status), `leads`, `campaigns` (people and reached per campaign), `lists`, `activity`, and for managers `industries` and `people` to link |
| `PATCH companies/:id` | `crm_manage` | Any of the fields above; null or `''` clears one (not the name). Validation: 400 `invalid_company`, `invalid_company_size`, `invalid_website`, `invalid_company_linkedin`, `invalid_company_facebook`, `invalid_company_instagram`, `invalid_company_youtube`, `invalid_company_x`, `invalid_location`, `unknown_industry`; 409 `company_exists` |
| `POST companies/:id/photo`, `POST contacts/:id/photo` | `crm_manage` | The picture as the raw body (`application/octet-stream`), not JSON. Answers `{ photo }`, its URL. 413 `avatar_too_large`, 415 `avatar_type_not_allowed`, 400 `avatar_empty`, 404 for a record outside the workspace |
| `DELETE companies/:id/photo`, `DELETE contacts/:id/photo` | `crm_manage` | Back to initials. Answers `{ photo: null }` |
| `GET companies/:id/photo`, `GET contacts/:id/photo` | `crm` | The picture. 404 `photo_not_found` when there is none |
| `GET companies/:id/history` | `crm` | `{ changes }` in the contact field history's shape |
| `POST companies/:id/contacts` | `crm_manage` | `{ personId, primary? }`. Links the contact; it becomes the primary company with `primary: true`, when the contact has none, or when it already was. Answers `{ primary }` |
| `DELETE companies/:id/contacts` | `crm_manage` | `{ personId }`. When it was the contact's primary company, the contact's longest-held other company becomes primary. 404 `company_link_not_found` |
| `GET icp-profiles` | `crm` | `{ canManage, sizes, profiles }`; each profile with `strong` and `partial`, how many companies fit it now |
| `POST icp-profiles` | `crm_manage` | `name`, `description`, `industries`, `companySizes`, `regions`, `jobTitles`, `painPoints`, `valueProposition`, `talkTrack`, `disqualifiers`. 400 `invalid_icp_name`, `invalid_icp`, `invalid_icp_size`; 409 `icp_exists` |
| `PUT icp-profiles/:id` | `crm_manage` | The whole profile, as for POST. 404 `icp_not_found` |
| `DELETE icp-profiles/:id` | `crm_manage` | 404 `icp_not_found`. Campaign profiles are not affected |

`GET contacts/:slug` also answers `talk`, the contact's talking points (null when neither a campaign nor a workspace
profile applies). Companies in `GET companies`, the company in `GET companies/:slug` and the person in
`GET contacts/:slug` carry `photo`, the picture's URL or null. `PATCH contacts/:id` also takes `facebookUrl`,
`instagramUrl`, `youtubeUrl` and `xUrl` (400 `invalid_facebook`, `invalid_instagram`, `invalid_youtube`, `invalid_x`).

On a contact, `PATCH contacts/:id` with `company` sets the **primary** company by name: it finds the company in any
case and spacing, or adds it, and replaces the old primary link. `company: null` removes the primary link, and
another company the contact belongs to (if any) becomes primary. The change is recorded in the contact's field
history as before. `industry`, `companySize` and `website` are no longer contact fields.

## Pages

- **Companies list** (CRM → Companies). Two views with their own address: **Companies** and **Ideal customers**.
  The list: tabs by fit band with counts, search by name, industry, place or website, **Fit for** and Industry
  filters. Each row: a square logo (the uploaded one, else initials), the name (a link) with the website under it (opens in a new tab), the web pages
  as icon links on the right, the fit pill, industry with size and location, linked contacts, open leads and when it
  was last enriched. Managers get **New company**, which opens the shared drawer.
- **Ideal customers.** One card per workspace profile: criteria as tags, how many companies fit strongly or
  partially, and how to talk to them. Managers add, edit and delete profiles in the shared drawer; workspace
  industries not yet in the profile are one click to add.
- **Company page.** The contact page's layout:
  - Head: logo, name, industry and location, and the website and web pages as icon links. See **Editing a profile**.
  - About: industry (the workspace's list, with "Add industry"), size, location, contacts count, who added it.
  - Activity: calls, conversations and notes of every linked contact, newest first, each titled with the contact's
    name. Notes are written on the contact's own page.
  - Rail: **Ideal-customer fit** (see Ideal customers), **Contacts** (primary chip; managers make this the contact's primary company, remove a contact, or link
    another), **Leads**, **Campaigns** (managers add every callable contact to an outbound campaign they run),
    **Prospect lists** (managers save every contact as a new list), and **Enrichment**, which opens the enrichment
    drawer for the company's contacts.
- **Contact page.** The company is not one of the contact's basic details. The **Companies** card at the top of the
  right column lists the contact's companies, primary first, three at a time; "View more" shows the rest in place.
  Managers press **Associate** to link an existing company or create one by name (`POST companies`, then
  `POST companies/:id/contacts`), and on each row make it the primary company or remove the association. Lead pages
  link the company. The head shows the contact's photo, name, and web pages as icon links; LinkedIn is no longer an
  About field.

### Editing a profile

On the company page and the contact page, the photo, the name and the web pages are edited together in one drawer,
**Edit profile** (`web/ProfileEditor.vue`, the shared drawer). Managers open it from the pencil that appears beside
the name on hover or keyboard focus (always shown on touch screens), or by pressing the photo. Others see no pencil,
and the photo is not a button for them.

- **Photo.** Upload, Replace and Remove apply right away (Remove asks first). The page's CSP allows no `blob:` images,
  so a picked picture cannot be previewed before it is uploaded; the drawer shows it once it is saved.
- **Name and web pages.** A company has website, LinkedIn, Facebook, Instagram, YouTube and X; a contact has the same
  without the website. **Save** sends one `PATCH` with only what changed, so an untouched address is never checked
  again; an emptied one is cleared. A rejected value keeps the drawer open with the server's message.
- **History.** Each saved change is in the record's field history as before, but the web pages no longer have a
  field row, so their history has nowhere to open in the page yet.

## Enrichment

Company, industry, company size and website are company fields now (docs/10-enrichment.md):

- the preview compares what a provider found with the contact's **primary company**;
- applying `company` first sets the primary company by name, like the Company field does;
- applying industry (in the industry list's spelling), size or website writes to the primary company, sets its
  `enriched_at` and records a `company_field_changes` row. Several contacts of one company bringing the same value in
  one run all count as applied; a different value from a later contact counts as stale. A contact without a primary
  company has nowhere to put them, so they count as stale.

## Limits and not built

- Companies cannot be deleted or merged from the app yet. Two companies that are really one (a rename collision is
  refused with 409) need a manual merge.
- The list shows up to 1,000 companies, and the link picker up to 1,000 contacts.
- The command search and the AI assistant's tools do not search companies yet.
- Fit is scored on each request (up to 1,000 companies); it is not stored, so it cannot be sorted on server-side yet.
- Finding new companies online for a campaign is not built: Data Hub and Apollo results carry no phone numbers, and
  every contact needs one.
