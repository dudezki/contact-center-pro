# Contact enrichment

CRM managers (admin and manager roles, the `crm_manage` permission) can fill in missing contact details from a
data provider without losing what the team already entered.

## Flow

1. On **CRM, Contacts**, tick contacts (or use the header checkbox; up to 100 per lookup) and press **Enrich**
   above the table. A contact's own page has the same **Enrich** button.
2. The drawer lists the data providers the workspace can use. Pick one and press **Find matches**.
3. The server looks the contacts up and stores a preview: for each contact and field, the value now and the value
   found, with a match confidence. Values equal to what the contact already has are left out.
4. Review. Fields that are empty today are ticked (**Fill**); fields that would overwrite a value start unticked
   (**Replace**). **Apply** writes only the ticked fields.
5. Applying checks each field against the value the preview saw. If someone changed the contact in the meantime,
   that field is skipped (reported as "changed after the preview"), never overwritten. A preview can be applied
   once, only by the person who ran it, within 30 minutes.

Enrichable fields: email, company, job title, location, industry, company size, LinkedIn, website. Company, industry, company size and website are the contact's primary company's (docs/24-companies.md): the preview compares with that company and applying writes to it, recording its field history and `company.enrich`. An applied industry is stored in the spelling of the workspace's industry list and joins the list when it is not on it (docs/09-quick-view.md, Industry). Name, phone,
segment, calling preference and owner are never enriched. Values from any provider are cleaned and validated
(`sanitize` in `server/enrichment.ts`) before they are stored.

## History and audit

Each lookup is a row in `enrichment_runs`; each proposed field is a row in `enrichment_proposals` with its old value,
new value, confidence and outcome (`applied`, `kept`, `stale`). Applied rows are shown on the contact's page as
one integration card per source in the right rail (field, old to new, who, when), and sandbox values are labelled
"Sample data".
The audit log records `enrichment.preview`, `enrichment.apply`, one `person.enrich` per changed contact, and
`enrichment_source.update` / `key_set` / `key_removed`.

## Providers

| Provider | Kind | What it uses |
| --- | --- | --- |
| Data Hub | Built in, always on | `dashboard.data_hub_people`, the platform's own reference directory. Matches by email, then by name and company. |
| Apollo | External, per workspace | Sandbox mode returns stable sample data with no network call. Live mode calls Apollo's People bulk match with the workspace's own key. |

Only a contact's name, email and company are sent to an external provider, never the phone number.

The Apollo live adapter (`apolloLive`) follows Apollo's documented `POST /api/v1/people/bulk_match` (10 people per
request, `x-api-key` header). It has been tested against a local stand-in (`tests/mock-anthropic.ts`), not the
real API, so check the first live lookup after adding a key. `APOLLO_BASE_URL` overrides the host for tests.

## Isolation

- **Data Hub holds no tenant data.** It has no tenant column and is never built from any workspace's contacts, so
  enriching cannot reveal another tenant's people. In the demo, `scripts/seed-data-hub.ts` generates synthetic
  directory entries that line up with the synthetic Northstar people; a real deployment loads curated data.
- **External sources are per tenant and separate from other integrations.** `enrichment_sources` is its own table
  under row-level security, apart from the tenant integrations in Settings (LLM providers).
- **Keys are write-only.** The server seals each key with AES-256-GCM (`server/secrets.ts`) bound to
  `tenant:enrichment:provider`. The tenant database role cannot select the key column; only the definer function
  `dashboard.enrichment_secret(provider)` returns it, for the tenant in the current transaction. The API returns
  only `hasKey` and the last four characters.
- Runs and proposals are tenant-scoped with composite foreign keys, so a proposal cannot point at another
  tenant's contact (`db/tests/tenant_isolation.sql`).

## Configuration

Set `INTEGRATIONS_SECRET` (any long random string) on the server before storing API keys. On Vercel, when it is
unset, the key is derived from the database owner password. Without either, saving a key returns
`secret_storage_unavailable`. Changing the secret makes stored keys unreadable (`source_key_unreadable`); admins
then enter them again.

## API

| Method and path | Who | Notes |
| --- | --- | --- |
| `GET /api/tenants/:id/enrichment/sources` | CRM roles, admins | `{ canEnrich, canConfigure, secretStorage, sources: [{ provider, label, kind, description, enabled, mode, hasKey, keyHint, updatedAt }] }` |
| `PUT /api/tenants/:id/enrichment/sources/:provider` | Admins | `{ enabled?, mode?: 'sandbox' \| 'live', apiKey? }`. Omit `apiKey` to keep it, `''` removes it and returns to sandbox. Live needs a key (409). Data Hub cannot be configured (400). |
| `POST /api/tenants/:id/enrichment/runs` | CRM managers | `{ provider, personIds }` (1 to 100). Returns the preview. |
| `POST /api/tenants/:id/enrichment/runs/:run/apply` | The requester | `{ accept: [{ personId, field }] }`. Returns `{ applied, kept, stale, people }`. |

Settings, Integrations (tenant settings) manages the sources through the GET and PUT endpoints above.
