import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, type Page } from 'playwright-core';

const origin = process.env.CHECK_URL ?? 'http://127.0.0.1:4173';
const credentials = JSON.parse(await readFile(process.env.TEST_CREDENTIALS!, 'utf8')) as { user: string; password: string }[];
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true
});

// The sidebar's groups are an accordion (docs/UI-STANDARDS.md): a page inside a closed group is hidden until its group
// opens, so open the group holding the page first. Pinned pages and one-page groups are plain links.
async function navLink(page: Page, name: string) {
  const menu = page.locator('#workspace-menu');
  await menu.getByRole('navigation', { name: 'Workspace' }).waitFor();
  const link = menu.getByRole('link', { name, exact: true });
  // Wait until the entry is rendered (the menu fills in once the workspace context loads), visible or not.
  await menu.locator('a', { hasText: new RegExp('^' + name + '$') }).first().waitFor({ state: 'attached' });
  if (await link.count() === 0) {
    const group = menu.locator('.nav-group').filter({ has: page.locator('.nav-sub a', { hasText: new RegExp('^' + name + '$') }) });
    if (await group.count()) await group.locator('.nav-group-toggle').click();
  }
  return link;
}

// The workspace row at the top of the sidebar names the workspace this tab is in and the person's role there.
const inWorkspace = (page: Page, name: string, role: string) => page.locator('.workspace-trigger').filter({ hasText: name }).filter({ hasText: role }).waitFor();

async function login(page: Page, user: string, route = '/login') {
  const account = credentials.find((item) => item.user === user);
  assert.ok(account);
  await page.goto(origin + route);
  await page.getByLabel('Username').fill(user);
  await page.getByLabel('Password').fill(account.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await desktop.newPage();
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  // Signed out, the bare address is the public home page (web/Home.vue); its pricing links open the sign-up page.
  await page.goto(origin + '/');
  await page.getByRole('heading', { level: 1, name: /Run every client floor/ }).waitFor();
  await page.locator('#pricing').getByRole('link', { name: 'Choose Pro' }).click();
  await page.getByRole('heading', { name: 'Start with Pro' }).waitFor();
  assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, '/signup?plan=pro');
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  assert.equal(await page.getByRole('alert').count(), 0);
  // The product logo and favicon load (web/BrandLogo.vue, index.html), as hashed assets the server serves.
  await page.locator('.brand-logo img').first().waitFor();
  assert.deepEqual(await page.evaluate(() => [...document.images].filter((img) => img.complete && !img.naturalWidth).map((img) => img.src)), [], 'no broken images');
  const favicon = await page.evaluate(() => document.querySelector('link[rel="icon"]')?.getAttribute('href'));
  assert.ok(favicon && (await fetch(origin + favicon)).headers.get('content-type') === 'image/png', 'the favicon is served as a PNG');
  await page.getByRole('button', { name: 'Choose a demo account' }).click();
  await page.getByRole('option', { name: /beacon-admin/ }).waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await page.getByLabel('Username').inputValue(), 'atlas-agent');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('autocomplete')), 'current-password');
  // Sign-in lands on a Command Center even for people in several workspaces; ?choose=1 still lists them.
  await login(page,'jordan');
  await page.getByRole('heading', { name: 'Command Center' }).waitFor();
  await page.goto(origin + '/?choose=1');
  await page.getByRole('heading', { name: 'Your workspaces' }).waitFor();
  await page.getByRole('link', { name: 'Beacon CX' }).click();
  await inWorkspace(page, 'Beacon CX', 'Supervisor');
  const beacon = new URL(page.url()).pathname;
  await (await navLink(page, 'Analytics')).waitFor();
  const tab = await desktop.newPage();
  await tab.goto(origin + beacon);
  await inWorkspace(tab, 'Beacon CX', 'Supervisor');
  let releaseResponse!: () => void;
  let startDelay!: () => void;
  const delayStarted = new Promise<void>((resolve) => { startDelay = resolve; });
  const responseDelay = new Promise<void>((resolve) => { releaseResponse = resolve; });
  await page.route('**/api/tenants/' + beacon.split('/')[2] + '/conversations', async (route) => {
    startDelay();
    await responseDelay;
    await route.fulfill({ json: [{ id: 'stale', status: 'open', queue: 'Old tenant response', subject: 'Old tenant response' }] }).catch(() => {});
  });
  await (await navLink(page, 'Conversations')).click();
  await delayStarted;
  // Workspaces are switched from the row at the top of the sidebar: left-aligned items, the current workspace checked.
  await page.locator('.workspace-trigger').click();
  const atlas = page.getByRole('menuitemradio', { name: /Atlas Support/ });
  assert.equal(await page.locator('#workspace-switch-menu [role="menuitemradio"][aria-checked="true"]').count(), 1, 'the current workspace is checked');
  assert.match(await atlas.evaluate((element) => getComputedStyle(element).justifyContent), /start/, 'menu items are left-aligned');
  await atlas.click();
  await inWorkspace(page, 'Atlas Support', 'Agent');
  releaseResponse();
  assert.equal(await page.getByText('Old tenant response').count(), 0);
  assert.equal(await page.locator('#workspace-menu a', { hasText: /^Analytics$/ }).count(), 0);
  await inWorkspace(tab, 'Beacon CX', 'Supervisor');
  await (await navLink(page, 'Conversations')).click();
  await page.getByText('Account support').first().waitFor();
  assert.equal(await page.getByText('Priority care').count(), 0);
  assert.equal(await page.locator('main').evaluate((element) => document.activeElement === element), true);
  // Atlas is on Starter, which has no Analytics: leave through the pinned Command Center, then come back.
  await (await navLink(page, 'Command Center')).click();
  await page.getByRole('heading', { name: 'Command Center' }).waitFor();
  await page.goBack();
  await page.getByRole('heading', { name: 'Conversations' }).waitFor();
  // The retired Overview page: the sidebar no longer lists it, and its old address lands on Analytics when the role and
  // plan have it, otherwise on the Command Center (this Starter agent; docs/10-navigation-by-role.md).
  assert.equal(await page.getByRole('link', { name: 'Overview' }).count(), 0);
  await page.goto(page.url().replace(/\/conversations$/, '/overview'));
  await page.waitForURL(/\/command(\?.*)?$/);
  await page.getByRole('heading', { name: 'Command Center' }).waitFor();
  // Scrollbars stay hidden until the area scrolls, then hide again once it is idle.
  const scrollFlag = () => page.evaluate(() => document.querySelector('.stage')!.classList.contains('cc-scroll-active'));
  await page.setViewportSize({ width: 1440, height: 360 });
  assert.equal(await scrollFlag(), false);
  await page.locator('.stage').evaluate((element) => element.scrollBy(0, 120));
  await page.waitForFunction(() => document.querySelector('.stage')!.classList.contains('cc-scroll-active'));
  await page.waitForFunction(() => !document.querySelector('.stage')!.classList.contains('cc-scroll-active'), undefined, { timeout: 3000 });
  await page.locator('.stage').evaluate((element) => element.scrollTo(0, 0));
  await page.setViewportSize({ width: 1440, height: 900 });
  // The user menu's theme row sets Light or Dark, remembers it, and System clears the saved choice.
  const surface = () => page.locator('.stage').evaluate((element) => getComputedStyle(element).backgroundColor);
  const light = await surface();
  await page.locator('.user-trigger').click();
  await page.getByRole('menuitemradio', { name: 'Dark' }).click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.notEqual(await surface(), light);
  await page.reload();
  await page.locator('.user-trigger').click();
  assert.equal(await page.getByRole('menuitemradio', { name: 'Dark' }).getAttribute('aria-checked'), 'true');
  await page.getByRole('menuitemradio', { name: 'Light' }).click();
  assert.equal(await surface(), light);
  await page.getByRole('menuitemradio', { name: 'System' }).click();
  assert.equal(await page.evaluate(() => [document.documentElement.dataset.theme ?? null, localStorage.getItem('cc-theme')]).then(String), ',');
  await page.keyboard.press('Escape');

  const mobile = await browser.newContext({
    viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce'
  });
  const small = await mobile.newPage();
  await login(small, 'atlas-agent', beacon);
  await small.getByRole('heading', { name: 'Workspace unavailable' }).waitFor();
  await small.getByRole('link', { name: 'Atlas Support' }).click();
  await small.getByRole('heading', { name: 'Command Center' }).waitFor();
  await small.getByRole('button', { name: 'Give me a quick briefing on the workspace.' }).click();
  await small.getByText('Checked 2 sources.').waitFor();
  await small.getByText('From Workload, Conversations').waitFor();
  assert.equal(await small.getByLabel('Ask the assistant').evaluate((element) => document.activeElement === element), true);
  // The answer folds its activity log into one line; opening it shows the reasoning and the steps it took.
  await small.locator('.cc-activity summary').last().click();
  await small.getByText('Reading Workload').waitFor();
  await small.getByText('read each source first').waitFor();
  // A screenshot can be pasted or a file attached; both upload at once and show in the composer.
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  await small.getByLabel('Ask the assistant').evaluate((element, data) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], 'image.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, png);
  await small.getByRole('button', { name: /^Remove Pasted image/ }).click();
  await small.locator('.cc-dock input[type=file]').setInputFiles({ name: 'floor.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await small.locator('.cc-chip-thumb').waitFor();
  assert.ok(await small.locator('.cc-chip-thumb').evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0), 'thumbnail loads from the API');
  await small.getByLabel('Ask the assistant').fill('What is on this screenshot?');
  await small.getByLabel('Ask the assistant').press('Enter');
  await small.getByText('Attachments: an image.').waitFor();
  await small.locator('.cc-turn-files img[alt="floor.png"]').waitFor();
  assert.equal(await small.locator('.cc-chip').count(), 0);
  // A short chat still pins the input to the bottom of the view.
  const composeGap = await small.locator('.cc-dock .cc-compose').evaluate((element) => innerHeight - element.getBoundingClientRect().bottom);
  assert.ok(composeGap >= 0 && composeGap < 40, 'chat input is pinned to the bottom, gap ' + composeGap);
  assert.equal(await small.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  // On phones the sidebar is a drawer: closed it is out of the tab order, open it keeps focus and Escape closes it.
  assert.equal(await small.getByRole('link', { name: 'Conversations' }).count(), 0);
  await small.getByRole('button', { name: 'Open menu' }).click();
  const drawer = small.getByRole('dialog', { name: 'Menu' });
  await drawer.getByRole('link', { name: 'Command Center' }).waitFor();
  assert.equal(await drawer.evaluate((element) => element.contains(document.activeElement)), true);
  await small.keyboard.press('Escape');
  await drawer.waitFor({ state: 'hidden' });
  assert.equal(await small.getByRole('button', { name: 'Open menu' }).evaluate((element) => document.activeElement === element), true);
  await small.getByRole('button', { name: 'Open menu' }).click();
  await (await navLink(small, 'Conversations')).click();
  await small.getByRole('heading', { name: 'Conversations' }).waitFor();
  assert.equal(await small.getByRole('dialog', { name: 'Menu' }).count(), 0);
  await small.getByText('Account support').first().waitFor();
  assert.equal(await small.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  // The conversation follows to other pages as a floating chat: a button on phones that opens a small window.
  await small.getByRole('button', { name: 'Open chat' }).click();
  const floating = small.getByRole('region', { name: 'Assistant' });
  await floating.getByText('Checked 2 sources.').first().waitFor();
  await floating.getByRole('button', { name: 'Minimize chat' }).click();
  await small.getByRole('button', { name: 'Open chat' }).waitFor();
  const adminContext = await browser.newContext();
  const admin = await adminContext.newPage();
  await login(admin, 'atlas-admin');
  await (await navLink(admin, 'Members')).click();
  const memberRow = admin.getByRole('row').filter({ hasText: 'atlas-agent' });
  await memberRow.getByRole('checkbox', { name: 'Active' }).uncheck();
  const revokedAt = Date.now();
  await memberRow.getByRole('button', { name: 'Save access' }).click();
  // Removing access is a sensitive action: Confirm stays disabled until the sign-in name is typed (web/ConfirmDialog.vue).
  const removal = admin.getByRole('alertdialog');
  const removeButton = removal.getByRole('button', { name: 'Remove access' });
  assert.equal(await removeButton.isDisabled(), true);
  await removal.getByLabel('Type atlas-agent to confirm').fill('atlas-agent');
  await removeButton.click();
  await small.getByRole('heading', { name: 'Workspace unavailable' }).waitFor({ timeout: 25_000 });
  assert.ok(Date.now() - revokedAt < 25_000);
  assert.equal(await small.getByText('Account support').count(), 0);
  // Restore the account before the API suite using the same invitation flow available in the app.
  await admin.getByLabel('Demo username').fill('atlas-agent');
  await admin.getByRole('button', { name: 'Create invitation' }).click();
  const token = await admin.getByLabel('Invitation token').inputValue();
  await small.getByLabel('Invitation token').fill(token);
  await small.getByRole('button', { name: 'Accept invitation' }).click();
  await small.getByRole('heading', { name: 'Command Center' }).waitFor();
  await small.getByRole('button', { name: 'Open menu' }).click();
  await small.locator('.user-trigger').click();
  await small.getByRole('menuitem', { name: 'Sign out' }).click();
  await small.getByRole('heading', { name: 'Sign in' }).waitFor();
  // Barge opens a slide-out panel with the call status and transcript; Escape hides it and returns focus.
  const managerContext = await browser.newContext({ deviceScaleFactor: process.env.CHECK_SHOTS ? 2 : 1, reducedMotion: 'reduce' });
  const manager = await managerContext.newPage();
  await login(manager, 'ns-manager');
  await manager.getByRole('heading', { name: 'Command Center' }).waitFor();
  await (await navLink(manager, 'Call dashboard')).click();
  await manager.getByRole('button', { name: /^Barge into call with/ }).first().click();
  const bargePanel = manager.getByRole('dialog', { name: /call/ });
  await bargePanel.getByText('You’re on this call').waitFor();
  await bargePanel.getByRole('heading', { name: 'Transcript' }).waitFor();
  await bargePanel.locator('.line-text').first().waitFor();
  assert.equal(await bargePanel.evaluate((element) => element.contains(document.activeElement)), true);
  await manager.keyboard.press('Escape');
  await bargePanel.waitFor({ state: 'hidden' });
  await manager.getByRole('button', { name: /^Open call with/ }).first().click();
  await bargePanel.getByRole('button', { name: 'Leave call' }).click();
  await bargePanel.waitFor({ state: 'hidden' });
  await manager.locator('.toast-list').getByText('You left the call.').waitFor();
  // Quick view: the magnifier opens a drawer for summarized rows and a slug page for profiles; the page survives a reload.
  const viewCall = manager.getByRole('button', { name: /^Quick view of the (inbound|outbound) call/ }).first();
  await viewCall.click();
  const callDrawer = manager.getByRole('dialog', { name: /call$/ });
  await callDrawer.getByText('Caller').waitFor();
  assert.equal(await callDrawer.evaluate((element) => element.contains(document.activeElement)), true);
  await manager.keyboard.press('Escape');
  await callDrawer.waitFor({ state: 'hidden' });
  assert.equal(await viewCall.evaluate((element) => document.activeElement === element), true);
  await (await navLink(manager, 'Contacts')).click();
  await manager.getByRole('heading', { name: 'Contacts' }).waitFor();
  // Table headers stick under the top bar while the page scrolls. The heading shows before the rows load, so wait for
  // them: scrolling an empty page does nothing and the header stays where it started.
  await manager.locator('.content table tbody tr').nth(10).waitFor();
  await manager.locator('.stage').evaluate((element) => element.scrollTo(0, 1200));
  await manager.waitForTimeout(400); // let the page transition finish moving the content
  const [headerTop, barBottom] = await manager.evaluate(() => [document.querySelector('.content table thead th')!.getBoundingClientRect().top,
    document.querySelector('.stage-head')!.getBoundingClientRect().bottom]);
  assert.ok(Math.abs(headerTop - barBottom) <= 1, `table header at ${headerTop}, top bar ends at ${barBottom}`);
  // On desktop a table stays a table: its header cells line up with the cells below them.
  assert.deepEqual(await manager.evaluate(() => { const table = document.querySelector<HTMLTableElement>('.content table')!;
    return [getComputedStyle(table).display, Math.round(table.tHead!.rows[0]!.cells[1]!.getBoundingClientRect().x) === Math.round(table.tBodies[0]!.rows[0]!.cells[1]!.getBoundingClientRect().x)]; }), ['table', true]);
  await manager.getByRole('link', { name: /^Open contact / }).first().click();
  await manager.getByRole('heading', { name: 'Leads' }).waitFor();
  assert.match(new URL(manager.url()).pathname, /\/contacts\/[a-z0-9]+(?:-[a-z0-9]+)*$/);
  const contactName = await manager.getByRole('heading', { level: 1 }).textContent();
  await manager.reload();
  await manager.getByRole('heading', { level: 1, name: contactName ?? '' }).waitFor();
  // The record page: add a note and it appears at the top of the activity timeline.
  await manager.getByRole('heading', { name: 'Activity' }).waitFor();
  await manager.getByLabel('Add a note').fill('Browser check note');
  await manager.getByRole('button', { name: 'Save note' }).click();
  await manager.locator('.timeline > li').first().getByText('Browser check note').waitFor();
  // The page has no Edit button or edit drawer: each property is edited on its own in the anchored popover.
  assert.equal(await manager.getByRole('button', { name: 'Edit', exact: true }).count(), 0);
  const companyProp = manager.locator('.record-props .prop').filter({ has: manager.getByRole('button', { name: 'Edit company' }) }).first();
  await companyProp.hover();
  await companyProp.getByRole('button', { name: 'Edit company' }).click();
  const companyPop = manager.locator('.field-pop[role=dialog]');
  await companyPop.getByLabel('Company').fill('Quick edit check');
  await companyPop.getByRole('button', { name: 'Save' }).click();
  await companyPop.waitFor({ state: 'hidden' });
  await manager.locator('.record-props').getByText('Quick edit check').waitFor();
  // The right rail runs the full height beside the pinned head and scrolls on its own.
  const rail = await manager.locator('.record-rail').evaluate((element) => [getComputedStyle(element).overflowY,
    Math.round(element.getBoundingClientRect().top) === Math.round(document.querySelector('.record-head')!.getBoundingClientRect().top)]);
  assert.deepEqual(rail, ['auto', true]);
  // A field's history opens in the anchored popover, like edit and clear: nothing on the page moves, Escape closes
  // it and focus returns to the History button.
  const companyRow = manager.locator('.record-props .prop').filter({ has: manager.getByRole('button', { name: 'Change history of company' }) }).first();
  const nextRow = companyRow.locator('xpath=following-sibling::*[1]');
  const before = await nextRow.boundingBox();
  await companyRow.hover();
  const historyButton = companyRow.getByRole('button', { name: 'Change history of company' });
  await historyButton.click();
  const historyPop = manager.getByRole('dialog', { name: 'Company history' });
  await historyPop.getByText('Quick edit check').waitFor();
  const lightShadow = await historyPop.evaluate((popover) => getComputedStyle(popover).boxShadow);
  assert.notEqual(lightShadow, 'none');
  const darkShadow = await historyPop.evaluate((popover) => {
    const root = document.documentElement;
    const saved = root.getAttribute('data-theme');
    root.setAttribute('data-theme', 'dark');
    const shadow = getComputedStyle(popover).boxShadow;
    if (saved === null) root.removeAttribute('data-theme'); else root.setAttribute('data-theme', saved);
    return shadow;
  });
  assert.notEqual(darkShadow, 'none');
  assert.notEqual(darkShadow, lightShadow);
  const after = await nextRow.boundingBox();
  if (before && after && Math.abs(before.y - after.y) > 1) throw new Error('Opening a field history moved the rows below it');
  await manager.keyboard.press('Escape');
  await historyPop.waitFor({ state: 'hidden' });
  if (!await historyButton.evaluate((button) => button === document.activeElement)) throw new Error('Focus did not return to the History button');
  // Enrichment: select contacts, pick Data Hub, review the fields found and apply the empty ones.
  const shots = process.env.CHECK_SHOTS;
  await (await navLink(manager, 'Contacts')).click();
  await manager.getByRole('heading', { name: 'Contacts' }).waitFor();
  const boxes = manager.locator('tbody .check-col input[type=checkbox]');
  for (let index = 0; index < 8; index++) await boxes.nth(index).check();
  await manager.getByRole('button', { name: 'Enrich 8 selected contacts' }).click();
  const enrichDrawer = manager.getByRole('dialog', { name: 'Enrich contacts' });
  await enrichDrawer.getByRole('radio', { name: /Data Hub/ }).waitFor();
  assert.equal(await enrichDrawer.getByRole('radio', { name: /Data Hub/ }).isChecked(), true);
  if (shots) { await manager.waitForTimeout(400); await manager.screenshot({ path: shots + '/enrich-providers.png' }); }
  await enrichDrawer.getByRole('button', { name: 'Find matches' }).click();
  const review = manager.getByRole('dialog', { name: 'Review Data Hub results' });
  await review.getByText(/matched/).waitFor();
  if (shots) await manager.screenshot({ path: shots + '/enrich-review.png' });
  await review.getByRole('button', { name: /^Apply \d+ change/ }).click();
  await review.waitFor({ state: 'hidden' });
  await manager.locator('.toast-list').getByText(/^Updated \d+ fields? on \d+ contacts? from Data Hub\./).waitFor();
  if (shots) {
    await manager.getByRole('link', { name: /^Open contact / }).nth(1).click();
    await manager.getByRole('heading', { name: 'Integrations' }).waitFor();
    await manager.waitForTimeout(400);
    await manager.getByRole('heading', { name: 'Integrations' }).scrollIntoViewIfNeeded();
    await manager.screenshot({ path: shots + '/enrich-profile.png' });
  }
  await managerContext.close();

  // Platform staff land on the platform Command Center, and the sidebar lists only the pages their grant opens.
  const staffContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const staff = await staffContext.newPage();
  staff.on('pageerror', (error) => failures.push(error.message));
  await login(staff, 'subscription-admin');
  await staff.getByRole('heading', { name: 'Command Center' }).waitFor();
  assert.equal(new URL(staff.url()).pathname, '/platform');
  const platformNav = staff.getByRole('navigation', { name: 'Platform' });
  await platformNav.getByRole('link', { name: 'Subscriptions' }).waitFor();
  assert.equal(await platformNav.getByRole('link', { name: 'Platform grants' }).count(), 0);
  assert.equal(await platformNav.getByRole('link', { name: 'Workspaces' }).count(), 0);
  await platformNav.getByRole('link', { name: 'Subscriptions' }).click();
  await staff.getByRole('heading', { name: 'Subscriptions', level: 1 }).waitFor();
  await staff.goto(origin + '/platform/grants');
  await staff.getByText('Your platform role does not allow this page.').waitFor();
  await staffContext.close();

  // Platform admins edit model provider definitions as versioned JSON and see usage across workspaces.
  const modelsContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const models = await modelsContext.newPage();
  models.on('pageerror', (error) => failures.push(error.message));
  await login(models, 'platform-admin');
  await models.getByRole('heading', { name: 'Command Center' }).waitFor();
  await models.getByRole('navigation', { name: 'Platform' }).getByRole('link', { name: 'Model providers' }).click();
  await models.getByRole('heading', { name: 'Model providers', level: 1 }).waitFor();
  await models.getByRole('button', { name: 'Edit Microsoft Azure OpenAI' }).click();
  await models.getByLabel('Definition').waitFor();
  assert.match(await models.getByLabel('Definition').inputValue(), /"api-version"/);
  await models.getByRole('button', { name: 'Run test' }).waitFor();
  await models.getByText('Version 1', { exact: true }).waitFor();
  if (shots) { await models.waitForTimeout(400); await models.screenshot({ path: shots + '/model-providers.png' }); }
  await models.keyboard.press('Escape');
  await models.goto(origin + '/platform/usage');
  await models.getByRole('heading', { name: 'AI usage', level: 1 }).waitFor();
  await models.getByRole('heading', { name: 'By workspace' }).waitFor();
  await modelsContext.close();

  // Assistants: table edits use a drawer; profile fields are directly editable without switching views.
  const aiContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const ai = await aiContext.newPage();
  ai.on('pageerror', (error) => failures.push(error.message));
  await login(ai, 'ns-admin');
  await ai.getByRole('heading', { name: 'Command Center' }).waitFor();
  await (await navLink(ai, 'Assistants')).click();
  await ai.getByRole('button', { name: 'Edit QA reviewer' }).click();
  await ai.getByRole('textbox', { name: 'General instructions' }).waitFor();
  // Models come from Settings, Integrations; none are saved on a fresh database, so the agent uses the default.
  await ai.getByText('Set up a provider in Settings, Integrations to choose models here.').waitFor();
  assert.equal(await ai.getByRole('checkbox', { name: 'Quality', exact: true }).first().isChecked(), true);
  await ai.keyboard.press('Escape');
  await ai.getByRole('button', { name: 'New agent' }).waitFor();
  // Voice agents are rows in the one list: no separate Voice agents block, and the Gatekeeper is made from the top.
  await ai.getByRole('button', { name: 'New Gatekeeper' }).waitFor();
  assert.equal(await ai.getByRole('heading', { name: 'Voice agents' }).count(), 0);
  // The magnifier opens the agent's profile by slug; its canonical setup fields are editable in place.
  await ai.getByRole('link', { name: 'Open Campaign analyst' }).click();
  await ai.getByLabel('Nickname').waitFor();
  // The nickname is the agent's display name; its role title is the line under it.
  assert.equal(await ai.getByLabel('Nickname').inputValue(), 'Cara');
  assert.equal(await ai.getByLabel('Role').inputValue(), 'Campaign analyst');
  assert.match(ai.url(), /\/agents\/campaign-analyst$/);
  await ai.getByRole('tab', { name: 'General' }).waitFor();
  await ai.getByRole('button', { name: /Chat Adapter/ }).click();
  const chatAdapter = ai.getByRole('dialog', { name: 'Chat Adapter' });
  await chatAdapter.getByRole('heading', { name: 'Model route' }).waitFor();
  await chatAdapter.getByRole('link', { name: 'Connect a model in Settings, Integrations' }).waitFor();
  await ai.keyboard.press('Escape');
  await chatAdapter.waitFor({ state: 'hidden' });
  await ai.getByRole('button', { name: /Voice Adapter/ }).click();
  const voiceAdapter = ai.getByRole('dialog', { name: 'Voice Adapter' });
  // Drawer content keeps the shared drawer's inset: nothing touches the panel's edges.
  await voiceAdapter.getByRole('combobox', { name: 'Voice integration' }).waitFor();
  const inset = await voiceAdapter.evaluate((panel) => {
    const box = panel.getBoundingClientRect();
    const field = panel.querySelector('.side-panel-body input, .side-panel-body button')!.getBoundingClientRect();
    return { left: field.left - box.left, right: box.right - field.right };
  });
  assert.ok(inset.left >= 16 && inset.right >= 16, `drawer content needs padding, got ${JSON.stringify(inset)}`);
  await voiceAdapter.getByRole('combobox', { name: 'Voice integration' }).click();
  await ai.getByRole('option', { name: /Vapi/ }).waitFor();
  // Escape closes the dropdown only; the drawer (the shared QuickView) stays open until closed.
  await ai.keyboard.press('Escape');
  await ai.getByRole('option', { name: /Vapi/ }).waitFor({ state: 'hidden' });
  assert.ok(await voiceAdapter.isVisible(), 'Escape on an open dropdown must not close the drawer');
  await voiceAdapter.getByRole('button', { name: 'Close panel' }).click();
  await voiceAdapter.waitFor({ state: 'hidden' });
  await ai.getByRole('heading', { name: 'System prompt' }).waitFor();
  await ai.getByRole('heading', { name: 'Knowledge and memory' }).waitFor();
  const configOrder = await ai.locator('.assistant-adapters, .agent-system-prompt, .agent-core')
    .evaluateAll((nodes) => nodes.map((node) => node.className));
  assert.deepEqual(configOrder, ['assistant-adapters', 'agent-system-prompt', 'agent-core']);
  for (const duplicate of ['Chat', 'Talk', 'Deployments']) {
    assert.equal(await ai.getByRole('tab', { name: duplicate, exact: true }).count(), 0, `${duplicate} must not be a profile tab`);
  }
  await ai.getByText('You can use it in the Command Center, edit it and delete it.').waitFor();
  // The canonical agent definition is the default profile view; activity and usage are separate from modalities.
  await ai.getByRole('heading', { name: 'Agent identity' }).waitFor();
  await ai.getByRole('heading', { name: 'Data tools' }).waitFor();
  await ai.getByRole('tab', { name: /^Traffic/ }).click();
  await ai.getByRole('tab', { name: /^Logs/ }).click();
  // Simulate opens one chat-style drawer; typing is available even when voice is not configured.
  await ai.getByRole('button', { name: 'Simulate' }).click();
  const sim = ai.getByRole('dialog', { name: /LiveKit simulation/ });
  await sim.getByText('Voice is off for this agent.').waitFor();
  assert.equal(await sim.getByRole('tab').count(), 0, 'simulation should not split chat and voice into tabs');
  await sim.getByLabel('Your reply').waitFor();
  assert.equal(await sim.getByRole('button', { name: 'Set up voice to call' }).isDisabled(), true);
  assert.equal(await sim.getByRole('button', { name: 'Edit agent' }).count(), 0, 'simulation should not open a separate agent editor');
  if (shots) { await ai.waitForTimeout(400); await ai.screenshot({ path: shots + '/agent-simulator.png' }); }
  await sim.getByRole('button', { name: 'Set up voice', exact: true }).click();
  await ai.getByLabel('Introduces itself as').waitFor();
  await sim.waitFor({ state: 'hidden' });
  assert.equal(await sim.count(), 0);
  await ai.getByRole('combobox', { name: 'Takes calls' }).click();
  await ai.getByRole('option', { name: /Inbound/ }).click();
  await ai.getByRole('button', { name: 'Save voice profile' }).click();
  await ai.locator('.toast-list').getByText('Voice profile saved. New calls and simulations use it.').waitFor();
  await voiceAdapter.getByRole('button', { name: 'Close panel' }).click();
  await ai.getByRole('tab', { name: /^Logs/ }).click();
  await ai.getByRole('button', { name: 'Simulate' }).click();
  const unifiedSim = ai.getByRole('dialog', { name: /LiveKit simulation/ });
  assert.equal(await unifiedSim.getByRole('tab').count(), 0, 'chat and voice share one conversation surface');
  await unifiedSim.getByRole('button', { name: /^Call [A-Z]/ }).waitFor();
  const compose = unifiedSim.getByLabel('Your reply');
  await unifiedSim.locator('.sim-compose textarea:not(:disabled)').waitFor();
  const composeBox = await unifiedSim.locator('.side-panel-foot').boundingBox();
  const panelBox = await unifiedSim.boundingBox();
  assert.ok(composeBox && panelBox && composeBox.y + composeBox.height >= panelBox.y + panelBox.height - 8,
    'the unified composer should stay pinned to the bottom of the simulator');
  if (shots) { await ai.waitForTimeout(300); await ai.screenshot({ path: shots + '/agent-simulator-unified.png' }); }
  await compose.fill('When are you open?');
  await unifiedSim.locator('.sim-compose button[type="submit"]:not(:disabled)').waitFor();
  await unifiedSim.getByRole('button', { name: 'Send' }).click();
  const transcript = unifiedSim.getByRole('list', { name: 'Conversation transcript' });
  await transcript.locator('li').nth(0).waitFor();
  const writingBubble = transcript.locator('.sim-writing .chat-bubble');
  await writingBubble.waitFor();
  const firstPart = await writingBubble.innerText();
  await ai.waitForTimeout(45);
  assert.ok((await writingBubble.innerText()).length > firstPart.length, 'the reply should grow while streaming');
  await transcript.locator('li').nth(1).waitFor();
  await writingBubble.waitFor({ state: 'hidden' });
  // The thread groups messages by sender (web/ChatThread.vue): the caller's group is "mine", the agent's "theirs".
  const callerBubble = await transcript.locator('li.mine .chat-bubble').first().boundingBox();
  const agentBubble = await transcript.locator('li.theirs .chat-bubble').first().boundingBox();
  assert.ok(agentBubble && callerBubble && callerBubble.x > agentBubble.x, 'agent bubbles should be left and caller bubbles right');
  if (shots) { await ai.waitForTimeout(300); await ai.screenshot({ path: shots + '/agent-simulator-response.png' }); }
  // A call starts only from the green phone: after a call, closing and reopening the drawer must not dial again.
  let callStarts = 0;
  const countStarts = (request: import('playwright-core').Request) => { if (request.method() === 'POST' && /\/voice\/(test|simulate)$/.test(request.url())) callStarts++; };
  ai.on('request', countStarts);
  // Counted here but stopped in the browser, so it uses none of the person's daily test calls the API tests rely on.
  const callRoute = /\/voice\/(test|simulate)$/;
  await ai.route(callRoute, (route) => route.request().method() === 'POST' ? route.abort() : route.continue());
  await unifiedSim.getByRole('button', { name: /^Call [A-Z]/ }).click();
  await ai.waitForTimeout(800);
  assert.equal(callStarts, 1, 'the green phone starts one call');
  if (await unifiedSim.getByRole('button', { name: 'End call' }).count()) await unifiedSim.getByRole('button', { name: 'End call' }).click();
  await unifiedSim.getByRole('button', { name: 'Close panel' }).click();
  await unifiedSim.waitFor({ state: 'hidden' });
  await ai.getByRole('button', { name: 'Simulate' }).click();
  await unifiedSim.getByRole('button', { name: /^Call ([A-Z]|again$)/ }).waitFor();
  await ai.waitForTimeout(1000);
  assert.equal(callStarts, 1, 'reopening the simulator must not start a call');
  ai.off('request', countStarts);
  await ai.unroute(callRoute);
  await unifiedSim.getByRole('button', { name: 'Close panel' }).click();
  await unifiedSim.waitFor({ state: 'hidden' });
  if (shots) { await ai.waitForTimeout(400); await ai.screenshot({ path: shots + '/agent-profile.png' }); }
  // On a phone the simulation drawer fills the screen.
  await ai.setViewportSize({ width: 390, height: 844 });
  await ai.getByRole('tab', { name: 'General' }).click();
  await ai.locator('.agent-system-prompt').waitFor();
  assert.ok(await ai.evaluate(() => document.documentElement.scrollWidth <= 390),
    'the in-place assistant profile should not scroll horizontally on a phone');
  if (shots) { await ai.waitForTimeout(300); await ai.screenshot({ path: shots + '/agent-profile-phone.png' }); }
  await ai.getByRole('button', { name: 'Simulate' }).click();
  const simBox = await ai.locator('.side-panel').boundingBox();
  assert.ok(simBox && simBox.width >= 389 && simBox.height >= 700, 'simulator should fill a phone screen');
  if (shots) { await ai.waitForTimeout(300); await ai.screenshot({ path: shots + '/agent-simulator-phone.png' }); }
  await ai.keyboard.press('Escape');
  await sim.waitFor({ state: 'hidden' });
  assert.equal(await sim.count(), 0);
  await ai.setViewportSize({ width: 1440, height: 900 });
  await ai.getByRole('tab', { name: 'General' }).click();
  // The system prompt uses the shared Markdown editor: a formatted view and a Markdown (code) view of one value.
  const promptEditor = ai.locator('.agent-system-prompt .md-editor');
  await promptEditor.locator('.ProseMirror').waitFor();
  await promptEditor.getByRole('button', { name: 'Markdown view' }).click();
  const instructions = ai.getByRole('textbox', { name: 'System prompt' });
  await instructions.waitFor();
  const markdownBefore = await instructions.inputValue();
  await instructions.fill('## Browser rules\n\n- First rule');
  await promptEditor.getByRole('button', { name: 'Formatted view' }).click();
  await promptEditor.locator('.ProseMirror h2', { hasText: 'Browser rules' }).waitFor();
  await promptEditor.locator('.ProseMirror li', { hasText: 'First rule' }).waitFor();
  await promptEditor.getByRole('button', { name: 'Markdown view' }).click();
  await instructions.fill(markdownBefore);
  await ai.getByRole('button', { name: 'Save changes' }).waitFor();
  assert.equal(await ai.getByRole('button', { name: 'Edit agent' }).count(), 0, 'the profile should not have a separate edit action');
  assert.equal(await ai.getByRole('dialog').count(), 0, 'profile fields should not open a modal');
  assert.equal(await ai.locator('.panel-backdrop').count(), 0, 'profile editing should not add a drawer backdrop');
  assert.equal(await ai.locator('.shell').getAttribute('inert'), null, 'profile fields should leave the page shell active');
  if (shots) { await ai.waitForTimeout(300); await ai.screenshot({ path: shots + '/agent-profile-editable.png' }); }
  const originalInstructions = await instructions.inputValue();
  await instructions.fill('Browser-check inline instructions.');
  await ai.getByRole('button', { name: 'Save changes' }).click();
  await ai.waitForFunction(() => {
    const button = document.querySelector('button[form="agent-config-form"][type="submit"]');
    return button instanceof HTMLButtonElement && button.disabled && button.textContent?.trim() === 'Save changes';
  });
  assert.equal(await instructions.inputValue(), 'Browser-check inline instructions.');
  await instructions.fill(originalInstructions);
  await ai.getByRole('button', { name: 'Save changes' }).click();
  await ai.waitForFunction(() => {
    const button = document.querySelector('button[form="agent-config-form"][type="submit"]');
    return button instanceof HTMLButtonElement && button.disabled && button.textContent?.trim() === 'Save changes';
  });
  await ai.getByRole('textbox', { name: 'System prompt' }).fill('Unsaved browser-check text');
  // The in-app confirm dialog (web/ConfirmDialog.vue) asks instead of window.confirm.
  await ai.getByRole('button', { name: 'Discard', exact: true }).click();
  const discardDialog = ai.getByRole('alertdialog', { name: 'Discard unsaved agent changes?' });
  await discardDialog.getByRole('button', { name: 'Discard', exact: true }).click();
  await discardDialog.waitFor({ state: 'detached' });
  assert.equal(await instructions.inputValue(), originalInstructions);
  await ai.reload();
  await ai.getByLabel('Nickname').waitFor();
  // The nickname is the agent's display name; its role title is the line under it.
  assert.equal(await ai.getByLabel('Nickname').inputValue(), 'Cara');
  assert.equal(await ai.getByLabel('Role').inputValue(), 'Campaign analyst');
  // The agent's Logs tab and Settings, System Logs read the one unified log: setup changes made above are event runs.
  await ai.getByRole('tab', { name: /^Logs/ }).click();
  await ai.locator('.run-log > li').first().waitFor();
  await ai.goto(ai.url().replace(/\/agents\/[^/]+$/, '/system-logs'));
  await ai.getByRole('heading', { name: 'System Logs', level: 1 }).waitFor();
  await ai.locator('.run-log > li').first().waitFor();
  await ai.getByRole('combobox', { name: 'Type' }).click();
  await ai.getByRole('option', { name: /Platform events/ }).click();
  await ai.locator('.run-log > li.run-event').first().waitFor();
  // The filtered list replaces the unfiltered one when its request returns.
  await ai.waitForFunction(() => !document.querySelector('.run-log > li:not(.run-event)'), undefined, { timeout: 10_000 })
    .catch(() => assert.fail('the type filter keeps only platform events'));
  await ai.locator('.run-log .run-row').first().click();
  await ai.locator('.run-log .run-detail').first().getByText('Trace').waitFor();
  if (shots) { await ai.waitForTimeout(300); await ai.screenshot({ path: shots + '/system-logs.png' }); }
  assert.ok(await ai.evaluate(() => document.documentElement.scrollWidth <= 1440));
  // The campaign's voice agent is picked from a popover grid of avatar cards (adapter and model on each); once an AI
  // Layer agent speaks on the campaign, its header offers Simulate (chat and voice), not the Setup tab.
  await ai.goto(ai.url().replace(/\/system-logs$/, '/campaigns/after-hours-tech-line'));
  await ai.getByRole('button', { name: 'Setup', exact: true }).or(ai.getByRole('tab', { name: 'Setup' })).first().click();
  await ai.getByRole('heading', { name: 'Goal and script' }).waitFor();
  assert.equal(await ai.getByRole('button', { name: 'Simulate in campaign' }).count(), 0, 'Simulate lives in the header');
  // Campaigns have no persona: their knowledge is summary cards whose fields open in the shared drawer (no fold-outs).
  assert.equal(await ai.locator('details').count(), 0, 'no fold-out sections on the campaign setup');
  assert.equal(await ai.getByRole('button', { name: 'Edit persona' }).count(), 0, 'campaigns have no persona');
  await ai.getByRole('button', { name: 'Edit Company' }).click();
  const personaDrawer = ai.getByRole('dialog', { name: 'Company' });
  await personaDrawer.getByLabel('Company name').waitFor();
  // The app never scrolls as a whole: visually hidden elements in scrolled panels must not stretch the document
  // (that showed as a gap under the app with a drawer open).
  assert.ok(await ai.evaluate(() => document.scrollingElement!.scrollHeight <= innerHeight + 1), 'the document stays one screen tall');
  await personaDrawer.getByRole('button', { name: 'Done' }).click();
  await personaDrawer.waitFor({ state: 'hidden' });
  const voicePicker = ai.getByRole('combobox', { name: 'Voice agent' });
  await voicePicker.click();
  const analystCard = ai.getByRole('option', { name: /Campaign analyst/ });
  await analystCard.waitFor();
  assert.match(await analystCard.innerText(), /LiveKit|Vapi/, 'each card names its voice adapter');
  await analystCard.click();
  const campaignSim = ai.locator('.campaign-head-sim');
  await campaignSim.getByText('Campaign analyst').waitFor();
  await campaignSim.getByRole('button', { name: 'Simulate' }).click();
  await ai.getByRole('dialog', { name: /simulation/ }).waitFor();
  assert.equal(await ai.getByRole('button', { name: /^Call ([A-Z].*|again)$/ }).count(), 1, 'the simulator offers chat and voice');
  // "View prompt" shows the one compiled prompt the agent gets for this campaign.
  await ai.getByRole('button', { name: 'Prompt', exact: true }).click();
  await ai.locator('.sim-prompt-text').waitFor();
  assert.match(await ai.locator('.sim-prompt-text').innerText(), /After-hours tech line/);
  await ai.getByRole('button', { name: 'Conversation' }).click();
  await ai.getByRole('dialog', { name: /simulation/ }).getByRole('button', { name: 'Close panel' }).click();
  // Back to the campaign's default, so the API tests find it as seeded.
  await voicePicker.click();
  await ai.getByRole('option').first().click();
  await campaignSim.waitFor({ state: 'detached' }).catch(() => {});
  await aiContext.close();
  const aiPhone = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', isMobile: true, hasTouch: true });
  const aiAgent = await aiPhone.newPage();
  await login(aiAgent, 'ns-agent');
  await aiAgent.getByRole('heading', { name: 'Command Center' }).waitFor();
  // Old /ai links land on the assistants' new address.
  await aiAgent.goto(aiAgent.url().replace(/\/command$/, '/ai'));
  await aiAgent.waitForURL(/\/agents$/);
  await aiAgent.getByText('Reads for you').first().waitFor();
  assert.equal(await aiAgent.getByText('QA reviewer').count(), 0);
  assert.equal(await aiAgent.getByRole('button', { name: 'New agent' }).count(), 0);
  await aiAgent.getByRole('link', { name: 'Open Floor monitor' }).click();
  await aiAgent.getByRole('heading', { name: 'Max', level: 1 }).waitFor();
  await aiAgent.locator('.agent-role-line', { hasText: 'Floor monitor' }).waitFor();
  assert.equal(await aiAgent.getByRole('button', { name: 'Edit agent' }).count(), 0);
  assert.equal(await aiAgent.getByRole('button', { name: 'Delete' }).count(), 0);
  await aiAgent.getByText('You can use it in the Command Center.').waitFor();
  assert.equal(await aiAgent.getByRole('tab', { name: /^Chat$/ }).count(), 0);
  assert.equal(await aiAgent.getByRole('button', { name: 'Simulate' }).count(), 0);
  await aiAgent.getByRole('heading', { name: 'Reads for you' }).waitFor();
  assert.ok(await aiAgent.evaluate(() => document.documentElement.scrollWidth <= 390));
  await aiPhone.close();

  // Chats: the header's chat button opens the contact list; picking someone opens a chat window at the bottom right,
  // which can be minimized and closed. The other person sees the message when they open the same chat.
  const chatDesk = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const chatter = await chatDesk.newPage();
  chatter.on('pageerror', (error) => failures.push(error.message));
  await login(chatter, 'ns-manager');
  await chatter.getByRole('heading', { name: 'Command Center' }).waitFor();
  await chatter.getByRole('button', { name: /^Chats/ }).click();
  const list = chatter.getByRole('dialog', { name: 'Chats', exact: true });
  // The contact list is a full-height drawer on the right, not a menu under the button.
  const chatDrawer = await list.boundingBox();
  assert.ok(chatDrawer && Math.round(chatDrawer.x + chatDrawer.width) === 1440 && chatDrawer.y === 0 && chatDrawer.height === 900, 'contact list is a right drawer');
  await list.getByLabel('Search people').fill('quality');
  await list.getByRole('button', { name: /Quinn Alvarez/ }).waitFor();
  assert.equal(await list.getByRole('button', { name: /Sam Okafor/ }).count(), 0);
  await list.getByLabel('Search people').fill('Sam');
  if (process.env.CHECK_CHAT_SHOTS) {
    await list.getByLabel('Search people').fill('');
    await chatter.screenshot({ path: process.env.CHECK_CHAT_SHOTS + '/chat-list.png' });
    await list.getByLabel('Search people').fill('Sam');
  }
  await list.getByRole('button', { name: /Sam Okafor/ }).click();
  await list.waitFor({ state: 'detached' });
  const chatWindow = chatter.getByRole('region', { name: 'Sam Okafor' });
  await chatWindow.getByText('Only the two of you can read this chat.').waitFor();
  await chatWindow.getByLabel('Message Sam Okafor').fill('Can you take the 3pm callback?');
  await chatWindow.getByLabel('Message Sam Okafor').press('Enter');
  await chatWindow.locator('.chat-bubble', { hasText: 'Can you take the 3pm callback?' }).waitFor();
  if (process.env.CHECK_CHAT_SHOTS) {
    await chatWindow.getByLabel('Message Sam Okafor').fill('Thanks! Also, the Q4 list is ready.');
    await chatWindow.getByLabel('Message Sam Okafor').press('Enter');
    await chatWindow.locator('.chat-bubble', { hasText: 'Q4 list' }).waitFor();
    await chatter.screenshot({ path: process.env.CHECK_CHAT_SHOTS + '/chat-window.png' });
  }
  const box = await chatWindow.boundingBox();
  assert.ok(box && Math.round(1440 - box.x - box.width) >= 20 && Math.round(900 - box.y - box.height) === 20, 'window floats 20px off the bottom right');
  await chatWindow.getByRole('button', { name: 'Minimize', exact: true }).click();
  await chatWindow.getByLabel('Message Sam Okafor').waitFor({ state: 'detached' });
  const head = chatWindow.locator('.chat-head');
  const headBox = await head.boundingBox();
  assert.ok(headBox && headBox.width === 52 && headBox.height === 52, 'a minimized chat is a 52px round head');
  await head.click();
  await chatWindow.getByLabel('Message Sam Okafor').waitFor();
  await chatWindow.getByRole('button', { name: 'Close chat with Sam Okafor' }).click();
  await chatter.locator('.chat-window').waitFor({ state: 'detached' });
  // A long chat opens on its newest message with the composer pinned at the bottom of the window.
  await chatter.evaluate(async (path) => {
    for (let i = 0; i < 25; i++) await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dashboard-action': '1' }, body: JSON.stringify({ body: 'Backlog note ' + i }) });
  }, '/api/tenants/' + chatter.url().split('/')[4] + '/messages/ns-agent');
  await chatter.getByRole('button', { name: /^Chats/ }).click();
  await chatter.getByRole('dialog', { name: 'Chats', exact: true }).getByRole('button', { name: /Sam Okafor/ }).click();
  await chatter.locator('.chat-bubble', { hasText: 'Backlog note 24' }).waitFor();
  await chatter.waitForFunction(() => { const b = document.querySelector('.chat-window-body')!; return b.scrollHeight - b.scrollTop - b.clientHeight < 2; });
  const pinned = await chatter.evaluate(() => [document.querySelector('.chat-compose')!.getBoundingClientRect().bottom, document.querySelector('.chat-window')!.getBoundingClientRect().bottom - 1]);
  assert.ok(Math.abs(pinned[0]! - pinned[1]!) < 1, 'composer sits at the bottom of the window');
  await chatter.getByRole('button', { name: 'Close chat with Sam Okafor' }).click();
  // The full-page view still works for direct links.
  await chatter.goto(chatter.url().replace(/\/command$/, '/messages/ns-agent'));
  await chatter.locator('.dm-log .chat-bubble', { hasText: 'Backlog note 24' }).waitFor();
  // The page itself does not scroll: the list of messages does, and the composer stays in view.
  await chatter.waitForFunction(() => { const l = document.querySelector('.dm-log')!; return l.scrollHeight - l.scrollTop - l.clientHeight < 2; });
  assert.ok(await chatter.evaluate(() => { const stage = document.querySelector('.stage')!; return stage.scrollHeight <= stage.clientHeight + 1; }), 'Messages page fits the screen');
  await chatDesk.close();
  const chatPhone = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', isMobile: true, hasTouch: true });
  const reader = await chatPhone.newPage();
  reader.on('pageerror', (error) => failures.push(error.message));
  await login(reader, 'ns-agent');
  await reader.getByRole('heading', { name: 'Command Center' }).waitFor();
  await reader.getByRole('button', { name: /^Chats, \d+ unread$/ }).click();
  await reader.getByRole('dialog', { name: 'Chats', exact: true }).getByRole('button', { name: /Nate Mercer.*unread/ }).click();
  const phoneWindow = reader.getByRole('region', { name: 'Nate Mercer' });
  await phoneWindow.locator('.chat-bubble', { hasText: 'Can you take the 3pm callback?' }).waitFor();
  const phoneBox = await phoneWindow.locator('.chat-panel').boundingBox();
  assert.ok(phoneBox && phoneBox.width === 390 && phoneBox.height >= 840, 'chat fills the phone screen');
  // The page behind a full-screen chat does not scroll.
  assert.equal(await reader.evaluate(() => document.documentElement.classList.contains('sheet-lock')), true);
  await reader.getByRole('button', { name: 'Chats' }).waitFor({ state: 'attached' });
  assert.ok(await reader.evaluate(() => document.documentElement.scrollWidth <= 390));
  if (process.env.CHECK_CHAT_SHOTS) {
    await reader.screenshot({ path: process.env.CHECK_CHAT_SHOTS + '/chat-phone.png' });
  }
  await chatPhone.close();
  // Settings, Integrations: one tab per category, each at its own address that survives a refresh.
  const settingsDesk = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', deviceScaleFactor: process.env.CHECK_SHOTS ? 2 : 1 });
  const settings = await settingsDesk.newPage();
  settings.on('pageerror', (error) => failures.push(error.message));
  await login(settings, 'ns-admin');
  await settings.getByRole('heading', { name: 'Command Center' }).waitFor();
  const workspaceBase = new URL(settings.url()).pathname.replace(/\/command$/, '');
  await settings.goto(origin + workspaceBase + '/integrations');
  const categories = settings.getByRole('navigation', { name: 'Integration categories' });
  await categories.getByRole('link', { name: 'Assistant' }).and(settings.locator('[aria-current="page"]')).waitFor();
  await settings.getByRole('heading', { name: 'Command Center assistant' }).waitFor();
  assert.equal(await settings.getByRole('heading', { name: 'Telephony' }).count(), 0, 'other categories stay on their own tabs');
  await categories.getByRole('link', { name: 'Telephony' }).click();
  await settings.waitForURL('**/integrations/telephony');
  await settings.getByRole('heading', { name: 'Telephony' }).waitFor();
  assert.equal(await settings.getByRole('heading', { name: 'Command Center assistant' }).count(), 0);
  if (process.env.CHECK_SHOTS) await settings.screenshot({ path: process.env.CHECK_SHOTS + '/integrations-telephony.png' });
  // Voice call settings live in each voice service's own drawer, not in a block under the list.
  assert.equal(await settings.getByRole('heading', { name: 'Voice calls' }).count(), 0, 'no Voice calls block on the Telephony page');
  await settings.getByRole('button', { name: /^(Set up|Edit) LiveKit$/ }).click();
  const liveKitDrawer = settings.getByRole('dialog', { name: 'LiveKit' });
  await liveKitDrawer.getByRole('heading', { name: 'Voice calls' }).waitFor();
  await liveKitDrawer.getByLabel(/SIP outbound trunk/).waitFor();
  await liveKitDrawer.getByRole('button', { name: 'Close panel' }).click();
  await liveKitDrawer.waitFor({ state: 'hidden' });
  await settings.reload();
  await settings.getByRole('heading', { name: 'Telephony' }).waitFor();
  await categories.getByRole('link', { name: 'Webhooks' }).click();
  await settings.getByRole('heading', { name: 'Webhook events' }).waitFor();
  await settings.goBack();
  await settings.waitForURL('**/integrations/telephony');
  await settings.getByRole('heading', { name: 'Telephony' }).waitFor();
  await settings.goto(origin + workspaceBase + '/integrations/nonsense');
  await settings.getByText('Your role or plan does not allow this page.').waitFor();
  await settingsDesk.close();
  const settingsPhone = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', isMobile: true, hasTouch: true });
  const phoneSettings = await settingsPhone.newPage();
  phoneSettings.on('pageerror', (error) => failures.push(error.message));
  await login(phoneSettings, 'ns-admin', workspaceBase + '/integrations/enrichment');
  await phoneSettings.getByRole('heading', { name: 'Data providers', level: 2 }).waitFor();
  const phoneTabs = phoneSettings.getByRole('navigation', { name: 'Integration categories' });
  // Later tabs move into More on a phone.
  assert.equal(await phoneTabs.getByRole('link', { name: 'Phone numbers' }).isVisible(), false);
  await phoneTabs.getByRole('button', { name: 'More' }).click();
  await phoneTabs.getByRole('link', { name: 'Phone numbers' }).click();
  await phoneSettings.waitForURL('**/integrations/numbers');
  await phoneSettings.getByRole('heading', { name: 'Phone numbers' }).waitFor();
  assert.equal(await phoneTabs.getByRole('button', { name: 'More' }).getAttribute('aria-pressed'), 'true');
  assert.ok(await phoneSettings.evaluate(() => document.documentElement.scrollWidth <= 390), 'Integrations fits the phone width');
  if (process.env.CHECK_SHOTS) {
    await phoneTabs.getByRole('button', { name: 'More' }).click();
    await phoneSettings.screenshot({ path: process.env.CHECK_SHOTS + '/integrations-phone.png' });
  }
  await settingsPhone.close();

  // Quality drawer: Recording, Transcript and Scoring tabs. The waveform (wavesurfer.js) draws under the strict CSP,
  // zooms, and a stretch marked at the playhead is cut and attached to the scorecard.
  const qualityDesk = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const reviewer = await qualityDesk.newPage();
  const blocked: string[] = [];
  reviewer.on('pageerror', (error) => failures.push(error.message));
  reviewer.on('console', (message) => { if (/Content.Security.Policy|Refused to/i.test(message.text())) blocked.push(message.text()); });
  await login(reviewer, 'ns-quality');
  await reviewer.getByRole('heading', { name: 'Command Center' }).waitFor();
  await (await navLink(reviewer, 'Quality')).click();
  await reviewer.getByRole('button', { name: 'Score Order spotlights for delivery' }).click();
  const scoreDrawer = reviewer.getByRole('dialog', { name: 'Order spotlights for delivery' });
  const reviewTabs = scoreDrawer.getByRole('tablist', { name: 'Review' });
  assert.deepEqual(await reviewTabs.getByRole('tab').allTextContents(), ['Recording', 'Transcript', 'Scoring']);
  await scoreDrawer.locator('.quality-wave canvas').first().waitFor({ timeout: 15_000 });
  const zoomSlider = scoreDrawer.getByLabel('Zoom the waveform');
  await zoomSlider.evaluate((input: HTMLInputElement) => { input.value = '120'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await scoreDrawer.getByRole('button', { name: 'Set start' }).click();
  await scoreDrawer.getByText(/^Selection/).waitFor();
  await scoreDrawer.getByRole('button', { name: 'Attach to scorecard' }).click();
  await reviewTabs.getByRole('tab', { name: /Scoring/ }).click();
  await scoreDrawer.getByRole('heading', { name: /Clips\s+1 of 3/ }).waitFor();
  await scoreDrawer.getByLabel('Label').fill('Greeting');
  for (const area of ['Greeting', 'Accuracy', 'Compliance', 'Empathy', 'Resolution']) {
    await scoreDrawer.getByRole('group', { name: area }).getByText('4', { exact: true }).click();
  }
  // Saving is covered by tests/dashboard.test.ts, which needs this call still unscored.
  assert.equal(await scoreDrawer.getByRole('button', { name: 'Save scorecard' }).isEnabled(), true);
  assert.equal(await scoreDrawer.locator('.quality-clips audio').count(), 1);
  assert.deepEqual(blocked, [], 'the Quality drawer runs under the CSP');
  await qualityDesk.close();

  // Operations → Call records: the CDR table with totals; filters live in the address and survive a reload.
  const recordsDesk = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const recordsPage = await recordsDesk.newPage();
  recordsPage.on('pageerror', (error) => failures.push(error.message));
  await login(recordsPage, 'ns-manager');
  await recordsPage.getByRole('heading', { name: 'Command Center' }).waitFor();
  await (await navLink(recordsPage, 'Call records')).click();
  await recordsPage.getByRole('heading', { name: 'Call records', level: 1 }).waitFor();
  assert.match(recordsPage.url(), /\/call-records$/);
  await recordsPage.locator('.records-table tbody tr').first().waitFor();
  // Period is a chip select (web/UiSelect.vue), not a button group.
  await recordsPage.getByRole('combobox', { name: 'Period' }).click();
  await recordsPage.getByRole('option', { name: '30 days' }).click();
  await recordsPage.waitForURL(/\/call-records\?range=30d$/);
  await recordsPage.reload();
  await recordsPage.getByRole('heading', { name: 'Call records', level: 1 }).waitFor();
  assert.match(await recordsPage.getByRole('combobox', { name: 'Period' }).innerText(), /30 days/);
  await recordsPage.getByRole('link', { name: 'Export CSV' }).waitFor();
  await recordsDesk.close();

  // Self-serve sign-up (server/accounts.ts): a Basic trial, the email link (from the Resend stand-in), one click to
  // confirm, and the new workspace opens on its trial.
  const trialDesk = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const trial = await trialDesk.newPage();
  trial.on('pageerror', (error) => failures.push(error.message));
  const ownerEmail = `browser.${Date.now()}@example.test`;
  await trial.goto(origin + '/signup?plan=basic');
  await trial.getByRole('heading', { name: 'Start your 14-day free trial' }).waitFor();
  await trial.getByLabel('Full name').fill('Avery Lindqvist');
  await trial.getByLabel('Work email').fill(ownerEmail);
  await trial.getByLabel('Company').fill('Lindqvist Care');
  await trial.getByRole('combobox', { name: 'Team size' }).click();
  await trial.getByRole('option', { name: '1–10 seats' }).click();
  await trial.getByLabel('Password').fill('browser check passphrase');
  await trial.getByLabel(/I agree/).check();
  await trial.getByRole('button', { name: 'Start free trial' }).click();
  await trial.getByRole('heading', { name: 'Check your email' }).waitFor();
  const outbox = await (await fetch((process.env.MOCK_ANTHROPIC_URL ?? 'http://127.0.0.1:4181') + '/email-log')).json() as { to: string[]; text: string }[];
  const verifyLink = /https?:\/\/\S+\/verify#token=[\w-]{43}/.exec(outbox.filter((item) => item.to.includes(ownerEmail)).at(-1)?.text ?? '')?.[0];
  assert.ok(verifyLink, 'the sign-up sent a verification link');
  await trial.goto(verifyLink);
  await trial.getByRole('heading', { name: 'Confirm your email' }).waitFor();
  assert.equal(new URL(trial.url()).hash, '', 'the token leaves the address bar');
  await trial.getByRole('button', { name: 'Open my workspace' }).click();
  await trial.getByRole('heading', { name: 'Command Center' }).waitFor();
  assert.match(trial.url(), /\/workspaces\/[0-9a-f-]{36}\/command$/);
  await trial.getByText('Trial · 14 days left').waitFor();
  await trialDesk.close();
  assert.deepEqual(failures, []);
  if (process.env.CHECK_SCREENSHOT) await page.screenshot({ path: process.env.CHECK_SCREENSHOT });
  console.log('Chrome passed the demo account picker, desktop workspace switching, per-tab scope, keyboard focus, mobile layout, deep-link denial, stale response handling, revoked access, quick view, slug pages and quick edit, sticky table headers, contact notes, platform sidebar by grant, model providers and AI usage, contact enrichment, the Assistants page by role, chat list and chat windows on desktop and phone, Integrations tabs, Quality drawer waveform clips, sign-out, and self-serve sign-up into a trial workspace.');
} finally {
  await browser.close();
}
