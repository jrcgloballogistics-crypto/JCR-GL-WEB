/**
 * Real-browser UI test (Microsoft Edge via playwright-core) against the BUILT site
 * + API on a throw-away in-memory database. Run `npm run build` first.
 *   npm run test:ui
 * Screenshots: test-output/ui/
 */
import { chromium, type Page } from 'playwright-core';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { connect } from '../server/db.js';
import { migrate } from '../server/migrate.js';
import { createApp } from '../server/app.js';
import { pageGate } from '../server/auth.js';
import { loginCookie, TEST_AUTH } from './testAuth.js';

const PORT = 8899;
const BASE = `http://localhost:${PORT}`;
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const OUT = 'test-output/ui';
mkdirSync(OUT, { recursive: true });

let passed = 0; let failed = 0;
const results: string[] = [];
async function step(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; results.push(`  ✔ ${name}`); console.log(`  ✔ ${name}`); }
  catch (e) { failed++; results.push(`  ✖ ${name}: ${(e as Error).message.split('\n')[0]}`); console.log(`  ✖ ${name}\n      ${(e as Error).message.split('\n').slice(0, 3).join('\n      ')}`); }
}
const ensure = (cond: unknown, msg: string) => { if (!cond) throw new Error(msg); };

if (!existsSync('dist/index.html')) { console.error('Run "npm run build" first'); process.exit(1); }

const db = await connect('memory:');
await migrate(db);
const app = createApp(db, { auth: TEST_AUTH, localOnly: true });
app.use('/assets/*', serveStatic({ root: './dist' }));
app.get('*', pageGate({ db, config: TEST_AUTH, now: Date.now })); // same as npm start
app.get('*', serveStatic({ root: './dist', rewriteRequestPath: () => '/index.html' }));
const server = serve({ fetch: app.fetch, port: PORT, hostname: '127.0.0.1' });

// test-data calls go through the API with their own owner session
const apiCookie = await loginCookie(fetch, BASE);
const api = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`${BASE}/api${path}`, { method, headers: { 'x-sscr-client': '1', 'content-type': 'application/json', cookie: apiCookie }, body: body ? JSON.stringify(body) : undefined });
  return r.json();
};

const browser = await chromium.launch({ executablePath: EDGE, headless: true });
const consoleErrors: string[] = [];
function watch(page: Page, tag: string) {
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource.*(404|401)/.test(m.text())) consoleErrors.push(`[${tag}] ${m.text()}`); });
  page.on('pageerror', (e) => consoleErrors.push(`[${tag}] pageerror ${e.message}`));
}
/** Logs in through the real login page. */
async function uiLogin(p: Page) {
  if (!/\/login/.test(p.url())) await p.goto(`${BASE}/login`);
  await p.locator('input[name="email"]').fill(TEST_AUTH.email);
  await p.locator('input[name="password"]').fill(TEST_AUTH.password);
  await p.getByRole('button', { name: 'Log in' }).click();
  await p.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
}
const fieldInput = (page: Page, label: string) => page.locator(`label:has-text("${label}") + input, label:has-text("${label}") + div input`).first();

console.log('\nUI workflow (desktop 1366×800)');
const ctx = await browser.newContext({ viewport: { width: 1366, height: 800 }, acceptDownloads: true });
const page = await ctx.newPage();
watch(page, 'desktop');

await step('without a login, typed page addresses go to the login page', async () => {
  for (const r of ['/', '/lr', '/billing', '/settings', '/backup']) {
    await page.goto(BASE + r);
    await page.waitForURL(/\/login/, { timeout: 15000 });
    ensure(!(await page.getByText('Total LRs').count()), `${r}: business page shown without login`);
  }
  await page.locator('input[name="email"]').waitFor();
  await page.screenshot({ path: `${OUT}/00-login.png` });
});

await step('login: wrong password shows an error; show/hide password works', async () => {
  await page.goto(`${BASE}/login`);
  await page.locator('input[name="email"]').fill(TEST_AUTH.email);
  const pw = page.locator('input[name="password"]');
  await pw.fill('wrong password 123');
  ensure((await pw.getAttribute('type')) === 'password', 'password visible by default');
  await page.getByRole('button', { name: 'Show password' }).click();
  ensure((await pw.getAttribute('type')) === 'text', 'show password did not work');
  await page.getByRole('button', { name: 'Hide password' }).click();
  ensure((await pw.getAttribute('type')) === 'password', 'hide password did not work');
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.getByRole('alert').getByText('Invalid email or password.').waitFor({ timeout: 15000 });
  ensure(/\/login/.test(page.url()), 'left the login page with a wrong password');
});

await step('login with the right credentials opens the dashboard', async () => {
  await page.goto(BASE);
  await page.waitForURL(/\/login/);
  await uiLogin(page);
  ensure(new URL(page.url()).pathname === '/', `landed on ${page.url()}`);
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor({ timeout: 15000 });
  await page.getByText('Total LRs').waitFor();
  await page.screenshot({ path: `${OUT}/01-dashboard-empty.png`, fullPage: true });
});

await step('page refresh keeps the login; a requested page opens after login', async () => {
  await page.reload();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor({ timeout: 15000 });
  ensure(!/\/login/.test(page.url()), 'refresh logged out');
  // a fresh browser asking for /settings goes there after logging in
  const c2 = await browser.newContext();
  const p2 = await c2.newPage();
  await p2.goto(`${BASE}/settings`);
  await p2.waitForURL(/\/login\?next=%2Fsettings/, { timeout: 15000 });
  await uiLogin(p2);
  ensure(new URL(p2.url()).pathname === '/settings', `landed on ${p2.url()}`);
  await c2.close();
});

await step('add a party through the Party Master form (GSTIN auto-fills state)', async () => {
  await page.goto(`${BASE}/parties`);
  await page.getByRole('button', { name: 'Add Party' }).first().click();
  await page.getByPlaceholder('e.g. Sirhind Steels').fill('UI Test Steels Pvt Ltd');
  await page.getByPlaceholder('22AAAAA0000A1Z5').fill('GSTIN/UIN : 27BNLPK2192N1ZE');
  const state = page.locator('label:has-text("State") + select').first();
  ensure((await state.inputValue()) === 'Maharashtra', `state not auto-filled (${await state.inputValue()})`);
  await page.screenshot({ path: `${OUT}/02-party-form.png` });
  await page.getByRole('button', { name: 'Save Party' }).click();
  await page.getByText('Party saved').waitFor();
  await page.getByRole('cell', { name: /UI Test Steels Pvt Ltd/ }).waitFor();
});

await step('invalid GSTIN is rejected in the form', async () => {
  await page.getByRole('button', { name: 'Add Party' }).first().click();
  await page.getByPlaceholder('e.g. Sirhind Steels').fill('Bad GST Party');
  await page.getByPlaceholder('22AAAAA0000A1Z5').fill('08ABC123');
  await page.getByRole('button', { name: 'Save Party' }).click();
  await page.getByText(/GSTIN must be 15 characters/).waitFor();
  await page.keyboard.press('Escape');
});

// supporting masters via API (consignee / billing party in Rajasthan)
await api('POST', '/m/parties', { name: 'UI Rajasthan Buyer', gstin: '08AAACZ5678L1Z3', address: 'Rajpura Dariba', mobile: '9000000003' });

let lrUrl = '';
await step('create an LR through the LR form, save & finalise', async () => {
  await page.goto(`${BASE}/lr/new`);
  await fieldInput(page, 'GR / LR number').fill('436');
  await page.getByPlaceholder('e.g. RJ27GB7723').fill('rj 27 gb 7723');
  const parties = page.getByPlaceholder('Search party by name / GSTIN / mobile');
  await parties.nth(0).fill('UI Rajasthan');
  await page.getByRole('option', { name: /UI Rajasthan Buyer/ }).click();
  await parties.nth(1).fill('UI Test Steels');
  await page.getByRole('option', { name: /UI Test Steels Pvt Ltd/ }).click();
  await page.getByPlaceholder('e.g. Udaipur').fill('Rajpura Dariba');
  await page.getByPlaceholder('e.g. Hazira').fill('Taloja');
  await page.keyboard.press('Escape');
  await page.getByPlaceholder('Material description').first().fill('Zinc Ingots');
  await page.keyboard.press('Escape');
  await fieldInput(page, 'Charged weight').fill('25000');
  await fieldInput(page, 'Freight amount (₹)').fill('15000');
  await fieldInput(page, 'Loading charges (₹)').fill('500');
  await fieldInput(page, 'Advance (₹)').fill('5000');
  await page.getByText('Total').filter({ hasText: '15,500' }).first().waitFor();
  await page.screenshot({ path: `${OUT}/03-lr-form.png`, fullPage: true });
  await page.getByRole('button', { name: 'Save & finalise' }).click();
  await page.waitForURL(/\/lr\/[0-9a-f-]{36}$/, { timeout: 15000 });
  await page.getByRole('heading', { name: 'LR / GR No. 436' }).waitFor();
  lrUrl = page.url();
  await page.screenshot({ path: `${OUT}/04-lr-view.png`, fullPage: true });
});

await step('duplicate GR number is flagged in the form', async () => {
  await page.goto(`${BASE}/lr/new`);
  await fieldInput(page, 'GR / LR number').fill('436');
  await page.getByText('Already used').waitFor({ timeout: 5000 });
});

await step('download LR PDF from the LR page', async () => {
  await page.goto(lrUrl);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.getByRole('button', { name: 'Download' }).click()]);
  const path = `${OUT}/LR-436-from-ui.pdf`;
  await dl.saveAs(path);
  const buf = readFileSync(path);
  ensure(buf.subarray(0, 4).toString() === '%PDF' && buf.length > 10000, `not a PDF (${buf.length} bytes)`);
});

let invUrl = '';
await step('create an invoice from the LR (intra-state GST)', async () => {
  await page.goto(`${BASE}/billing/new`);
  await page.getByPlaceholder('Search party').fill('UI Rajasthan');
  await page.getByRole('option', { name: /UI Rajasthan Buyer/ }).click();
  await page.getByRole('checkbox', { name: 'Bill LR 436' }).waitFor();
  await page.getByRole('cell', { name: '436', exact: true }).click();
  await fieldInput(page, 'Invoice number').fill('384');
  await page.getByText('Grand total').locator('..').filter({ hasText: '18,290' }).first().waitFor();
  await page.screenshot({ path: `${OUT}/05-invoice-form.png`, fullPage: true });
  await page.getByRole('button', { name: 'Create invoice' }).click();
  await page.waitForURL(/\/billing\/[0-9a-f-]{36}$/, { timeout: 15000 });
  await page.getByRole('heading', { name: 'Invoice 384' }).waitFor();
  invUrl = page.url();
  await page.screenshot({ path: `${OUT}/06-invoice-view.png`, fullPage: true });
});

await step('LR is no longer offered for billing', async () => {
  await page.goto(`${BASE}/billing/new`);
  await page.getByPlaceholder('Search party').fill('UI Rajasthan');
  await page.getByRole('option', { name: /UI Rajasthan Buyer/ }).click();
  await page.getByText('No unbilled final LRs').waitFor();
});

await step('record full payment from the invoice; balance becomes zero', async () => {
  await page.goto(invUrl);
  await page.getByRole('button', { name: 'Record payment' }).click();
  await page.waitForURL(/\/payments\/new/);
  await page.getByRole('textbox', { name: 'Adjust 384' }).waitFor();
  ensure((await page.getByRole('textbox', { name: 'Adjust 384' }).inputValue()) === '18290', 'allocation not prefilled');
  await page.screenshot({ path: `${OUT}/07-payment-form.png`, fullPage: true });
  await page.getByRole('button', { name: 'Save receipt' }).click();
  await page.waitForURL(/\/payments\/[0-9a-f-]{36}$/, { timeout: 15000 });
  await page.goto(invUrl);
  await page.getByText('Balance due').locator('..').filter({ hasText: '₹0.00' }).waitFor();
});

await step('party ledger shows invoice debit, receipt credit, zero balance', async () => {
  await page.goto(`${BASE}/ledger`);
  await page.getByPlaceholder('Choose party…').fill('UI Rajasthan');
  await page.getByRole('option', { name: /UI Rajasthan Buyer/ }).click();
  await page.getByRole('cell', { name: 'Invoice', exact: true }).waitFor();
  await page.getByRole('cell', { name: 'Receipt', exact: true }).waitFor();
  await page.screenshot({ path: `${OUT}/08-ledger.png`, fullPage: true });
});

await step('global search finds the LR and navigates to it', async () => {
  await page.goto(BASE);
  await page.getByRole('textbox', { name: 'Global search' }).fill('436');
  await page.getByRole('button', { name: /^436/ }).first().click();
  await page.waitForURL(/\/lr\//);
});

await step('invoice with reporting / unloading times and a confirmed detention line', async () => {
  await api('PUT', '/settings', { detention_free_hours: 24, detention_basis: 'day', detention_rate_per_day: 2000 });
  const buyer = (await api('GET', '/m/parties?q=UI%20Rajasthan')).rows[0];
  await api('POST', '/lrs', { lr: { lr_number: '901', lr_date: '2026-11-10', vehicle_number: 'RJ27GB7723', loading_station: 'Rajpura Dariba', delivery_station: 'Kota',
    consignor_name: 'UI Rajasthan Buyer', consignee_name: 'UI Test Steels Pvt Ltd', charged_weight: 20, charged_weight_unit: 'MT', freight_amount: 10000,
    billing_party_id: buyer.id, billing_party_name: buyer.name }, materials: [{ description: 'Zinc', packages: 1 }], finalize: true });
  await page.goto(`${BASE}/billing/new`);
  await page.getByPlaceholder('Search party').fill('UI Rajasthan');
  await page.getByRole('option', { name: /UI Rajasthan Buyer/ }).click();
  await page.getByRole('cell', { name: '901', exact: true }).click();
  await page.getByLabel('Reporting at unloading point').fill('2026-11-10T10:00');
  await page.getByLabel('Unloading completed').fill('2026-11-12T16:00');
  await page.getByText(/Waiting\s*54 h/).first().waitFor();
  ensure(!(await page.getByText('Detention claim').count()), 'detention must not be added without confirmation');
  await page.getByRole('button', { name: 'Add detention line' }).click();
  await page.getByText(/Detention claim · LR 901/).waitFor();
  ensure((await page.getByLabel('Detention amount').inputValue()) === '4000', 'detention amount should be 2 days × 2000');
  await page.screenshot({ path: `${OUT}/11-invoice-detention.png`, fullPage: true });
  await fieldInput(page, 'Invoice number').fill('902');
  await page.getByRole('button', { name: 'Create invoice' }).click();
  await page.waitForURL(/\/billing\/[0-9a-f-]{36}$/, { timeout: 15000 });
  await page.getByRole('heading', { name: 'Invoice 902' }).waitFor();
  await page.getByText(/chargeable 30 h/).waitFor();
  await page.getByRole('cell', { name: /12-11-2026/ }).first().waitFor();
});

await step('reports page renders profit & loss', async () => {
  await page.goto(`${BASE}/reports?r=pnl`);
  await page.getByText('Net profit / (loss)').waitFor();
  await page.screenshot({ path: `${OUT}/09-reports.png`, fullPage: true });
});

const ROUTES = ['/', '/lr', '/lr/new', '/trips', '/billing', '/billing/notes', '/payments', '/ledger', '/expenses', '/vendors/payments', '/reports',
  '/parties', '/vehicles', '/drivers', '/materials', '/stations', '/vendors', '/documents', '/import', '/backup', '/alerts', '/settings'];

await step('every page loads without errors (desktop)', async () => {
  const bad: string[] = [];
  for (const r of ROUTES) {
    const before = consoleErrors.length;
    await page.goto(BASE + r);
    await page.waitForLoadState('networkidle');
    if (await page.getByText(/Something went wrong|Cannot reach the (SSCR )?server/).count()) bad.push(r);
    if (consoleErrors.length > before) bad.push(`${r} (console)`);
  }
  await page.goto(`${BASE}/`);
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: `${OUT}/10-dashboard-with-data.png`, fullPage: true });
  ensure(!bad.length, `problems on: ${bad.join(', ')}`);
});

await step('data survives reload and a brand-new browser session', async () => {
  await page.reload();
  const ctx2 = await browser.newContext();
  const p2 = await ctx2.newPage();
  await p2.goto(`${BASE}/lr`);
  await uiLogin(p2);
  await p2.getByRole('link', { name: '436', exact: true }).waitFor({ timeout: 15000 });
  await ctx2.close();
});

console.log('\nMobile layout (390×844)');
const m = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const mp = await m.newPage();
watch(mp, 'mobile');
await step('login page fits a phone; login works there', async () => {
  await mp.goto(BASE);
  await mp.waitForURL(/\/login/, { timeout: 15000 });
  const overflow = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ensure(overflow <= 1, `login page scrolls sideways (+${overflow}px)`);
  await mp.screenshot({ path: `${OUT}/m-login.png` });
  await uiLogin(mp);
});
await step('no sideways scrolling on any page (phone width)', async () => {
  const wide: string[] = [];
  for (const r of ROUTES) {
    await mp.goto(BASE + r);
    await mp.waitForLoadState('networkidle');
    const overflow = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 1) wide.push(`${r} (+${overflow}px)`);
  }
  ensure(!wide.length, `horizontal overflow: ${wide.join(', ')}`);
});
await step('mobile menu opens and navigates', async () => {
  await mp.goto(BASE);
  await mp.getByRole('button', { name: 'Open menu' }).click();
  await mp.getByRole('navigation', { name: 'Main menu' }).getByRole('link', { name: 'LR Register' }).click();
  await mp.waitForURL(/\/lr$/);
});
for (const [r, name] of [['/', 'm-dashboard'], ['/lr/new', 'm-lr-form'], ['/lr', 'm-lr-register'], [new URL(invUrl || BASE).pathname, 'm-invoice']] as const) {
  await mp.goto(BASE + r);
  await mp.waitForLoadState('networkidle');
  await mp.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
}

await step('log out returns to the login page; pages and data are closed again', async () => {
  await page.goto(`${BASE}/lr`);
  await page.getByRole('button', { name: 'Log out' }).click();
  await page.waitForURL(/\/login/, { timeout: 15000 });
  await page.goto(`${BASE}/lr`);
  await page.waitForURL(/\/login/, { timeout: 15000 });
  const status = await page.evaluate(async () => (await fetch('/api/lrs', { headers: { 'x-sscr-client': '1' } })).status);
  ensure(status === 401, `API answered ${status} after logout`);
});

await step('no browser console errors during the whole run', async () => {
  ensure(!consoleErrors.length, consoleErrors.slice(0, 5).join(' | '));
});

console.log(`\n${passed} passed, ${failed} failed`);
// playwright-core on Node 26 can raise TargetClosedError from its own teardown; it is not a test failure
process.on('unhandledRejection', (e) => { if ((e as Error)?.name !== 'TargetClosedError') { console.error(e); process.exit(1); } });
process.on('uncaughtException', (e) => { if (e?.name !== 'TargetClosedError') { console.error(e); process.exit(1); } });
await browser.close().catch(() => {});
server.close();
await db.close();
process.exit(failed ? 1 : 0);
