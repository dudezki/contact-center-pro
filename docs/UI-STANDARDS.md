# UI standards

These are Lucky's conventions for every screen. They apply to new pages and to any page you touch. When a rule here
and an older screen disagree, the rule wins: fix the screen as part of your change if it is small, otherwise note it
in HANDOFF.md under open items. Feature specs in `docs/NN-*.md` describe *what* a page shows; this file describes
*how* it looks and behaves.

Technical limits that shape all of this (strict CSP, no native `<select>`, colour tokens) are in CLAUDE.md,
"Frontend". In short: no inline styles in markup, use `web/UiSelect.vue`, and take every colour from the tokens in
`:root` of `web/style.css` (light and dark).

## Shared components: reuse, never rebuild

Every screen is built from these. Before writing markup or CSS for a drawer, dialog, dropdown, popover, tabs or a
loading state, use the component below. Do not add a new `<dialog>`, a custom drawer class, new slide/fade keyframes or
a one-off copy of these styles; if a shared piece lacks something, extend it in place so every screen gets it.

| Need | Use | Notes |
|---|---|---|
| Side drawer (details, settings, adapters, editors, simulator) | `web/QuickView.vue` inside `<Teleport to="body"><Transition name="slide"><div v-if class="panel-layer">` | Slide-in, backdrop, Escape, focus in and back, `wide` for wider content. Emit `drawer` (true/false) so App.vue makes the page inert. Reference: `web/Integrations.vue` |
| Popover surface (menus, dropdown lists, pickers, field popovers, notifications) | The shared popover rule at the end of `web/style.css` (`--shadow-pop`, `--radius-pop`, line border, short entrance) | Add a new popover's class to that rule; never give a popover its own shadow, radius or keyframes |
| List header (tabs, search, filters, bulk actions) | `.list-head` (underlined `.list-tab` buttons with counts, `.list-search`) then one `.list-bar`: inline `.text-filter` chips (`UiSelect variant="chip"`), replaced by bulk actions (`.bulk-count`, `.bulk-action`) while rows are selected | Adapted from the table and contacts specs (`assets/ui specs/`). Reference: Contacts in `web/App.vue` |
| Long lists | `web/TablePager.vue` under the table (25 rows a page, "Showing 1–25 of 48", Previous/Next) over rows already loaded | Select-all selects the rows on the current page |
| Row look | Shared `.inbox` CSS: tinted header row, 54px rows, tinted selected rows, row actions as one bordered `.view-actions` group; people get a toned initials avatar (`.person-cell`, `.row-avatar`) | Keep the detail line to one line (it ellipsizes); never let it widen the table |
| Drawer form fields | `.side-form` labels: "optional" next to the label, 42px fields, `.field-icon` wrapper for a leading icon, help text under the field; footer Cancel then the primary action (brand colour) | Adapted from the "Add contact" spec |
| Top bar actions and search | One plain row of 32px icon buttons at the right of the top bar, no border or dividers, hover fill only, names in tooltips and aria-labels: Search (`web/CommandSearch.vue`, also Cmd/Ctrl+K; pages plus contacts, leads, campaigns and members from the existing list APIs, so server role checks apply), Assistant, Dialer, Chats, Notifications, and last, at the far right, My time (`web/MyTimeChip.vue`: clock, status dot and worked time, with a menu) | Adapted from the top nav spec. Add a new header action to this row as an icon, never as a labelled button |
| On/off choice in a form | `web/UiSwitch.vue` (native checkbox, `role="switch"`), several under one legend in `.switch-group` | No tabs, pill groups or big option cards for data entry. A choice among many is a `UiSelect`. Reference: "Who dials" in New campaign (two switches over one `agentMode` field; one always stays on) |
| Create forms (New contact, New campaign, any "New …") | The shared drawer (`web/QuickView.vue`) with the form's submit and Cancel in its footer (`form="…-create-form"`), or a page of its own when the form is long | Never inline above a list. Reference: New campaign and New contact in `web/App.vue` |
| Who works a record (people, teams, AI agent) | `web/StaffStack.vue`: a pill of overlapping avatar circles ringed in `--surface`, three then "+N", one button that opens everyone in a popover on the shared surface with a link to where they are changed; `with-agent` tucks it under an AI agent card | Reference: the campaign header. No grid of staff cards on an overview |
| Live call marker | `web/LiveIndicator.vue` (`size="sm|md"`, `live`, `label`): red dot in a pulsing halo, or the grey idle dot | Tokens `--live`, `--live-row`, `--live-soft`, `--idle-dot`. Still under reduced motion. Reference: campaign lists |
| Row actions on a list | `web/RowMenu.vue`: one "⋯" button opening a menu on the shared popover surface, teleported so tables never clip it | Arrow keys, Home/End, Escape back to the button. Reference: campaign lists |
| Who works a row, in a table cell | `web/StaffAvatars.vue`: AI badge (optional dialer name), up to three avatars and "+N", or an "any agent" icon | For an overview header with a popover use `StaffStack.vue` |
| Avatars (people, teams, AI agents) | `web/AgentAvatar.vue`: picture or initials (words split on spaces and hyphens) on a name-derived `tone-*`, sizes `xs` 24, `sm` 30, `md` 38, `lg` 56; in a row use `.avatar-row` (overlap, ring) | Decorative (`aria-hidden`); the name is always beside it or in the control's label |
| Picking a few named things to assign (teams, agents) | Checkbox cards (`.pick-card` with a visually hidden native checkbox and `.pick-box`), as on the campaign Team tab (`web/CampaignTeam.vue`) | For assignment where members and coverage must stay visible; on/off settings stay `UiSwitch`, one choice among many stays `UiSelect` |
| One choice among a few that each need a description (data providers) | Radio cards (`.source-option` with a visually hidden native radio and a round `.source-check`), as in the Enrich drawer (`web/EnrichPanel.vue`) | Arrow keys still move the choice; long lists stay `UiSelect`. Every selected state with a check (radio cards, `.pick-box`, the `UiSelect` tick) uses the green `--check` token with a white tick on it |
| Expand-in-place sections | Don't: settings open in the drawer (`web/QuickView.vue`) from a summary card with an Edit button | No `<details>` fold-outs for forms (the Campaign persona is the reference) |
| Dropdown | `web/UiSelect.vue` | Never a native `<select>`; cell variant in tables, chip variant inside another control; `show-detail` shows the chosen option's detail (such as a role) under its label |
| Prompt or instruction text (Markdown) | `web/MarkdownEditor.vue` (TipTap, loaded on demand) | Formatted and Markdown views of one Markdown value, toolbar, character count. Use it for any AI prompt or instruction field |
| Chat or message input | `web/ChatInput.vue` | One rounded box, the text on top and the controls inside it underneath: attach and model picker on the left, microphone and Send (icon buttons) on the right. Never a text box followed by separate buttons. `compact` (one row) for small chat windows |
| Edit, clear or history of one field | `web/ContactField.vue` popover | Anchored popover on desktop, bottom sheet on phone |
| Tabs that may overflow | `web/OverflowTabs.vue` | Overflow goes into a More menu |
| Loading, error, not found on a page | `web/ProfileState.vue`, the `.skeleton` block | |
| Status pills | `.status` with `is-ready`, `is-open`, `is-pending`, `lead-lost`, `muted-status` | |
| Icons | `web/Icon.vue` | Add a path there, not an inline SVG |
| Product logo and favicon | `web/BrandLogo.vue`; favicons in `index.html` | Web-sized copies of `assets/images/logo-new.png` and `favicon-new.png` in `assets/images/web/` (light and dark logo). Regenerate them when the originals change; never ship the full-size originals |
| Motion | the `slide` transition and the existing keyframes in `web/style.css` | Short, purposeful, with a `prefers-reduced-motion` fallback |
| Feedback after an action (saved, updated, confirmed, deleted, or why it failed) | `toast.success(text)`, `toast.error(text)`, `toast.info(text)` from `web/toasts.ts`; the stack is `web/Toasts.vue`, mounted once in the App.vue shell | Bottom right (full width on phones), newest at the bottom, at most four; success and info leave after 4 s, errors after 7 s; hover or focus pauses the timer and its progress bar; a short Web Audio chime (rising for success, low for errors) with a mute toggle remembered per browser (`cc-toast-sound`). Polite live region for success and info, assertive for errors; never takes focus. Rules and tests: `web/toast-queue.ts`, `tests/toasts.test.ts`. See "Action feedback" below |
| Asking before an action | `await confirmAction({ title, body, confirmLabel, danger, typeToConfirm, matchCase })` or `confirmDiscard()` from `web/confirm.ts`; the dialog is `web/ConfirmDialog.vue`, mounted once in the App.vue shell | Never `window.confirm`. A small centered `alertdialog` over everything (drawers included): the rest of the page is inert, Tab stays inside, Escape or Cancel answer no, Enter confirms only when Confirm is enabled, focus starts in the type field or on Cancel and returns to the opener. See "Confirming actions" below |

## Action feedback is a toast, not inline

- The result of something the person did (save, update, confirm, delete, archive, link, sign) is a toast from
  `web/toasts.ts`, not a banner in the page or the drawer. Do not add `notice` refs or `<p class="notice" role="status">`
  for it, and do not show a save or delete failure as an inline alert: `toast.error(message)`.
- What stays inline: field validation next to its field (the field popover in `web/ContactField.vue`, the JSON check
  in Model providers), page-load errors with their Retry (`.alert` at the top of a page, `ProfileState`), empty states,
  standing warnings (`.notice.warn`, such as "This server cannot store API keys yet"), and live status inside a tool
  that is running (call and test-call status in the dialer, barge panel, simulator and test call, connection test
  results in a settings drawer).
- Write the toast as the outcome in plain words with the record's name: "Spring renewals archived.", "INC-1010
  approved.", "Amara Haddad updated.".

## Confirming actions

Two tiers, both through `confirmAction` (`web/confirm.ts`). The result afterwards is a toast, as above.

- **Plain Confirm and Cancel** for questions that are easy to undo or only change settings: discarding unsaved
  changes (`confirmDiscard`), saving an agent without data tools, saving a new model provider version that
  workspaces use, making an older version current, turning a model provider off, running voice calls on another
  service, disconnecting the Vapi bridge, removing an agent's picture. Destructive ones pass `danger: true`.
- **Type to confirm** (`typeToConfirm`) for sensitive or irreversible actions. Confirm stays disabled until the
  person types the phrase shown in a monospace chip ("Type `win-back-follow-ups` to confirm"). Surrounding spaces
  never count; case counts only for ids and slugs (`matchCase: false` for names). Use the shortest identifier the
  person can see on screen:

  | Action | Phrase |
  |---|---|
  | Mark a campaign completed, archive a campaign (campaign "⋯" menu) | the campaign slug |
  | Delete an AI agent (agent page, agent editor drawer) | the agent slug |
  | Delete a draft incentive quote | the quote number, such as `INC-1010` |
  | Remove a member's access (Members page, member quick edit) | the sign-in name on the Members page; the member's name in quick edit |
  | Move or release a phone number that already routes calls (Telephony numbers) | the number's last four digits |
  | Remove a telephony provider with its credentials, numbers and events | the provider name |
  | Remove a workspace LLM key | the provider name |
  | Revoke or replace the voice worker credential | the last characters of the credential shown in step 2 |
  | Remove a campaign knowledge document | the document name |

  Matching lives in `web/confirm-match.ts` (tested in `tests/toasts.test.ts`). Add a new sensitive action to this
  table when you add it.

## Layout and density

- **Lean and compact.** No decorative cards around content that is already a table or a list, no duplicated
  controls, no heavy shadows or effects. Hierarchy comes from type size, weight and spacing.
- **Tables run edge to edge** in their container: no outer card, no side padding around the table, dividers reach
  the container edges.
- **Compact rows, 44px** tall. One line per cell; truncate with an ellipsis and show the full value in a tooltip or
  the drawer, never wrap a row to two lines. `.cell-clip` ellipsizes one value; give the one flexible column
  (a subject or route) a percentage width with `max-width: 0` so it shrinks instead of making the table scroll
  sideways (reference: Call records and Quality, `web/style.css`).
- **Sticky table headers.** The header row stays visible while the body scrolls. Page-level controls (filters,
  tabs, the profile's pinned header) stay pinned above scrolling panels.
- **Thin scrollbars** everywhere (`web/scrollbars.ts`).
- **On phones, each table row becomes one card** (`web/cards.ts`): the primary field as the card title, the rest
  as label and value pairs, row actions at the card's end. No horizontal page scroll at 360px.

## Controls

- **In-cell dropdowns are borderless and fill the cell.** A status or owner picker inside a table cell has no border
  or box of its own; the cell is the control. Use `UiSelect` with its cell variant.
- **Human or AI agent type is an icon with a tooltip**, never a text label or a column of words.
- **Row actions**: the magnifier opens the quick view drawer, the pencil opens quick edit (docs/09-quick-view.md).
- **Field hover actions overlay the value.** On a profile field, the edit, clear and history buttons float over the
  end of the value on a gradient fade (`--prop-fade`, which defaults to `--surface`). Hover must never change the
  row's width, height or wrapping: no layout shift. On touch devices the buttons stay visible in the normal flow.
  `web/ContactField.vue` is the reference; the HR profile reuses it.
- **Edit in place, in a popover.** Editing or clearing a single field opens a small popover anchored to the field
  (desktop) or a bottom sheet (phone), with Save and Cancel. Do not swap the row into a form or open a full page for
  one value. Bigger edits use the quick edit drawer.
- **Respect reduced motion.** Motion is short and only signals feedback or a transition; every animation has a
  `prefers-reduced-motion` fallback. Everything works from the keyboard and has a visible focus state.

## Navigation

- **Sidebar by role** (docs/10-navigation-by-role.md). The brand and the workspace row (`web/WorkspaceSwitcher.vue`,
  the one place to switch workspaces) stay at the top, and the nav scrolls between them and the footer. The nav is a few
  pinned pages, then groups under category labels (Work, Insights, People, Admin: 11px semibold uppercase, muted, 8%
  tracking, not focusable). Rail 248 wide with 16 top and 12 side padding; rows 36 (32 for pages in a group, 44 on touch
  screens); row padding 10, icon 18, icon-label gap 10.
- **Sidebar groups are an accordion.** One group open at a time; opening a page opens its group; the open group is
  remembered per browser (`cc:nav-open`). The block animates with `grid-template-rows` 0fr → 1fr over 200ms
  (`cubic-bezier(.2,0,0,1)`), the closing group at the same time, and the chevron turns 90°; reduced motion makes it
  instant. When the opened block is not fully visible, the nav scrolls it to the centre once the animation ends. A closed
  group that holds the open page keeps a coral icon, an ink label and a dot. A closed block is `inert`.
- **Sidebar tree and current page.** In an open group the trunk runs from under the group icon (x 19) to the last page,
  and each page has its own elbow with a 6px rounded corner ending where the row starts (x 30; text at 38). Lines are
  1.25px `--line-strong`; the current page's elbow is 1.75px `--signal`. They are borders on the rows' pseudo-elements
  (`web/style.css`, "Sidebar tree"), so they need no markup and grow with the animation. A top-level current page has a
  surface fill, a 1px line, a 3px coral bar and semibold ink; inside a tree the coral elbow replaces the bar. The plan card floats over the end of the nav, like a chat composer over
  its messages: the links scroll on under it, a shade (`--rail-shade`, 30% black in dark mode, faint in light) darkens the
  rail from just above the card to the bottom, and the card's fill and shadow lift it off. App.vue publishes the card's
  height as `--plan-overlap` so the nav can reach under it, keep its last link scrollable clear of it
  (`scroll-padding-bottom` also keeps focused links above it), and stop the overlay scrollbar's track above it.
- **Collapsible sidebar (wide screens).** The round hamburger button on the sidebar's border, level with the top bar, switches
  between the full sidebar (248px) and an icon rail (72px); it turns into an arrow on hover to show the direction. The choice
  is remembered per browser (`cc:rail-collapsed` in localStorage). In the icon rail the brand shows the mark, links show icons
  with their name as a tooltip, a group's icon is marked when one of its pages is open, the plan card hides, and the user menu opens beside the rail. The width animates through the registered
  `--rail-w` property; every transition is off under reduced motion. A group's icon opens a **flyout menu** of its pages
  (`web/RailFlyout.vue`, on the shared popover surface): on hover after a short pause, closing about 280ms after the
  pointer leaves the icon and every panel; a click pins it until a press outside or Escape; from the keyboard Enter opens
  it with focus inside, arrows move, Right opens and Left closes a submenu, Escape returns to the icon. Items with
  `children` open their own flyout beside them, so menus nest to any depth. Phones keep the drawer. Code: `web/App.vue`
  (`railCollapsed`, `.rail-toggle`), `web/style.css` ("Collapsible sidebar").
- **The user menu is pinned to the bottom of the sidebar** (`web/UserMenu.vue`). Its 48px trigger shows a 32px avatar
  with a My time status dot (green clocked in, amber on break, none otherwise), the person's name, and "Role · status".
  The status comes from the header's My time chip (`web/MyTimeChip.vue` emits it), so there is no second fetch. The
  menu opens upward (beside the icon rail when collapsed): who they are (name, sign-in name), their My time status
  (opens My time), My profile and Workspace settings when the role allows, the theme as a Light · Dark · System
  segmented row (System clears the saved choice, `setTheme` in `web/theme.ts`; the menu stays open so the change shows),
  and Sign out. Workspaces are not in it. Keyboard shortcuts and Help join it once they have content.
- **Overflow tabs go in a More menu.** When tabs do not fit (phones, narrow columns), the extra ones move into a
  "More" or "…" dropdown measured by `ResizeObserver` (`web/OverflowTabs.vue`). Tabs never wrap to a second row
  and never scroll sideways.
- **New integration categories are a new tab** under Settings → Integrations, each with its own URL
  (docs/10-tenant-settings.md).
- **Clean URLs.** Lowercase, hyphenated slugs or opaque ids: `/workspaces/<id>/contacts/ana-cruz`. Never put
  personal data, secrets or tokens in a URL. A new deep link must be added to all three SPA fallbacks (CLAUDE.md).

## People and teams are shown by name

- Show a person by their name everywhere: a member or user by their full name, a CRM contact by theirs, a team by
  its team name, an AI agent by its name or nickname. This covers table cells, chips, avatar initials and tooltips,
  select options, drawer and window titles, activity feeds, notifications, chat headers, search results, CSV
  exports, aria-labels and assistant answers.
- Never show a sign-in name (`ns-agent`), a slug or a uuid as a label. Slugs and ids belong in URLs and keys only.
- The sign-in name appears only where it is the information itself: the identity row of the user menu, the sign-in
  column or row on the Members page and member/HR profiles, platform grants (which are keyed by sign-in), and demo
  account lists. Removed people read "Former member".
- The server returns the name (`name` fields, server/names.ts); the browser never derives a name from a sign-in.

## Records: pages vs drawers

- **Profile records get a slug page.** A contact, lead, member, employee or agent opens at its own URL.
- **Every maintained concept gets a profile page.** Anything HR or an admin sets up and maintains (a schedule template,
  an approval profile, and the like) opens at its own clean URL with the three-column layout: what it is and its
  policy on the left, who or what uses it in the middle, how it is doing and its change history (an Updates feed) on
  the right, with Edit and its main actions in the header. The list keeps the table and the create drawer. References:
  `web/ScheduleTemplateProfile.vue`, `web/ApprovalProfile.vue`. Older setup screens that still edit in a drawer only
  move over when they are next changed (HANDOFF.md lists them).
- **Summary rows open a right-side drawer.** Calls, conversations, queue items and scorecards are summaries: the
  magnifier opens them in the shared drawer on the right, over the list, with the URL unchanged.
- **The three-column profile layout** is shared by every profile page (`web/ContactPage.vue` is the reference; HR
  and agent profiles follow it):
  - **Left: details.** Basic fields with hover actions, grouped under small headings.
  - **Center: activity.** A pinned header, then the activity tabs in one full-width row at the top of the column
    (`web/OverflowTabs.vue`: at most four tabs, `max`, and fewer when they do not fit; the rest go into a "More ▾"
    menu, which shows the selected tab's name while one of its tabs is selected), the note or composer box, and the
    activity feed (calls, notes, field changes).
  - **Right: connections.** Linked records: company, campaigns, teams, owner, related people. On the contact page
    this is a full-height rail of cards (`.has-rail`, `.record-rail`): the pinned header covers only the left and
    center columns, the rail scrolls on its own, integrations add cards to it, and actions sit in their cards rather
    than in a button row (docs/09-quick-view.md). The contact page's activity head is edge to edge: underlined tabs
    and a borderless note box with no gaps.
  - On phones the columns stack: header, tabs, then details and connections as sections.
  - **Member profile** (`web/MemberPage.vue`) follows its own spec (`assets/ui specs/user profile specs.tiff`) instead
    of the three columns: a title with a summary of their counts and Share profile (copies the link); a profile card
    (photo or initials, quality score ring, title and department, Registered / Last activity / Last edited, Message,
    Send email, Edit access, then label and value rows with icons); an activity card with tabs (Activity, Campaigns,
    Teams, Direct reports, AI agents), filter chips with counts, a Timeframe and a timeline of cards. Real data only:
    an empty field says "Not set", and "Last activity" is the newest item in their activity (there is no sign-in
    tracking). The server returns the latest 40 of each kind (`memberProfile` in server/details.ts).

## Held for approval

- A save may answer 202 (docs/27-approvals.md): `api()` throws a `HeldError`, so the caller's normal error path keeps
  the old value and the form open. `web/approvals.ts` already shows the "sent for approval" toast, and
  `toast.error` ignores the held message, so callers need no extra code. Never show a held value as saved.
- A 409 `record_locked` reads "This record is locked while a change to it waits for approval.". Show it like any other error.

## Windows and chat

- **Floating chat-style windows.** Chats, the agent simulator and similar side tasks open as docked windows at the
  bottom right, like a messenger: they can be minimised to a header, several can be open, and they keep their place
  across page changes (docs/16-chat-windows.md). On phones they open full screen.
- The chat input stays pinned at the bottom and the list keeps the newest message in view.

## Assistants

- **One list of agents.** Assistants (`/workspaces/<id>/agents`) is a single table of every agent, whatever its
  type: data and chat agents and voice agents are rows in the same list (voice agents carry a call chip). There are
  no separate pages or tabs per type.
- **One multimodal conversation surface.** Agent simulation has one transcript and one pinned input: send typed text
  or use the microphone for a live voice session. Do not add separate Chat/Voice tabs.
- **Type-specific profiles.** Each agent opens on the shared `/agents/<slug>` profile layout, and the sections in it
  depend on its type: a voice agent gets the Voice section (voice, language, turn-taking, greeting,
  Gatekeeper/inbound role, the simulator); a data or chat agent keeps its tools sections.
- Assistants holds agents; their capabilities (voice backend, SIP trunk, your own LiveKit) live in Settings →
  Integrations → Telephony. See docs/BACKEND-SPECS.md.

## Checking a UI change

Check at phone (390px), laptop (1366px) and desktop (1920px) widths in light and dark mode, with the keyboard, and
with `CHECK_BROWSER=1 scripts/check-local.sh`. Report which of these you actually ran.
