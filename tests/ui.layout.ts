/**
 * Layout check on the BUILT site (run `npm run build` first):
 *   npm run test:layout
 * Seeds sample records into a throw-away in-memory database, then opens every page at
 * 1920, 1366, tablet and phone widths and checks:
 *  - no horizontal page overflow
 *  - no error screens / console errors
 *  - desktop sidebar: menu fits, or scrolls inside itself without a layout-taking scrollbar
 * Screenshots: test-output/layout/
 */
import { chromium } from 'playwright-core';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { mkdirSync, existsSync } from 'node:fs';
import { connect } from '../server/db.js';
import { migrate } from '../server/migrate.js';
import { createApp } from '../server/app.js';
import { pageGate } from '../server/auth.js';
import { loginCookie, TEST_AUTH } from './testAuth.js';

const PORT = 8897;
const BASE = `http://localhost:${PORT}`;
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = 'test-output/layout';
mkdirSync(OUT, { recursive: true });
if (!existsSync('dist/index.html')) { console.error('Run "npm run build" first'); process.exit(1); }

const db = await connect('memory:');
await migrate(db);
const app = createApp(db, { auth: TEST_AUTH, localOnly: true });
app.use('/assets/*', serveStatic({ root: './dist' }));
app.get('*', pageGate({ db, config: TEST_AUTH, now: Date.now })); // same as npm start
app.get('*', serveStatic({ root: './dist', rewriteRequestPath: () => '/index.html' }));
const server = serve({ fetch: app.fetch, port: PORT, hostname: '127.0.0.1' });

// one owner session for the seed data and every browser window
const cookie = await loginCookie(fetch, BASE);
const [cookieName, cookieValue] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
async function api(method: string, path: string, body?: unknown) {
  const r = await fetch(`${BASE}/api${path}`, { method, headers: { 'x-sscr-client': '1', 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json();
  if (!r.ok) throw new Error(`${method} ${path}: ${JSON.stringify(d)}`);
  return d;
}

// ---------- sample data ----------
const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const zinc = await api('POST', '/m/parties', { name: 'Hindustan Zinc Ltd (Rajpura Dariba Complex)', gstin: '08AAACH7354K1ZJ', address: 'Rajpura Dariba, Rajsamand', party_type: 'both', mobile: '9414000001' });
const steel = await api('POST', '/m/parties', { name: 'Sirhind Steels Pvt Ltd', gstin: '27AAACS1234K1ZP', address: 'MIDC Taloja, Navi Mumbai', party_type: 'both' });
const vehicle = await api('POST', '/m/vehicles', { vehicle_number: 'RJ27GB7723', insurance_expiry: today });
const driver = await api('POST', '/m/drivers', { name: 'Ramesh Kumar', mobile: '9876543210', licence_number: 'RJ2720190001234', assigned_vehicle_id: vehicle.id });
await api('POST', '/m/stations', { name: 'Rajpura Dariba', state: 'Rajasthan' });
await api('POST', '/m/stations', { name: 'Taloja', state: 'Maharashtra' });
await api('POST', '/m/materials', { name: 'Zinc Ingots', hsn_code: '7901' });
const lrBody = (freight: number) => ({
  lr: { lr_number: '', lr_date: today, vehicle_number: 'RJ27GB7723', driver_id: driver.id, driver_name: driver.name,
    loading_station: 'Rajpura Dariba', delivery_station: 'Taloja',
    consignor_id: zinc.id, consignor_name: zinc.name, consignor_gstin: zinc.gstin, consignor_address: zinc.address,
    consignee_id: steel.id, consignee_name: steel.name, consignee_gstin: steel.gstin,
    billing_party_type: 'consignor', billing_party_id: zinc.id, billing_party_name: zinc.name,
    charged_weight: 25000, charged_weight_unit: 'KG', freight_amount: freight, loading_charges: 500, advance_amount: 5000 },
  materials: [{ description: 'Zinc Ingots', packages: 20 }], auto_number: true,
});
const lrs = [];
for (const f of [15000, 18500, 22000, 12500]) {
  const lr = await api('POST', '/lrs', lrBody(f));
  await api('POST', `/lrs/${lr.id}/finalize`);
  lrs.push(lr);
}
await api('POST', '/lrs', lrBody(9000)); // a draft
const inv = await api('POST', '/invoices', { party_id: zinc.id, auto_number: true, lines: [{ lr_id: lrs[0].id }, { lr_id: lrs[1].id }] });
const pay = await api('POST', '/payments', { party_id: zinc.id, amount: 20000, mode: 'NEFT/RTGS', reference_no: 'UTR00012345', allocations: [{ invoice_id: inv.id, amount: 20000 }] });
const trip = await api('POST', '/trips', { vehicle_id: vehicle.id, driver_id: driver.id, start_date: today, from_station: 'Rajpura Dariba', to_station: 'Taloja', status: 'in_transit', lr_ids: [lrs[0].id] });
const cats = (await api('GET', '/m/expense_categories?pageSize=200')).rows;
const cat = (n: string) => cats.find((c: any) => c.name === n).id;
await api('POST', '/expenses', { category_id: cat('Diesel'), amount: 8400, trip_id: trip.id, payment_mode: 'Cash' });
const vendor = await api('POST', '/m/vendors', { name: 'Rajsamand Tyre House', vendor_type: 'Tyres' });
const bill = await api('POST', '/expenses', { category_id: cat('Tyres'), amount: 32000, payment_type: 'credit', vendor_id: vendor.id, bill_no: 'TH-55' });
await api('POST', '/vendor-payments', { vendor_id: vendor.id, amount: 10000, mode: 'Cash', allocations: [{ expense_id: bill.id, amount: 10000 }] });

const ROUTES: [string, string][] = [
  ['/', 'dashboard'], ['/lr/new', 'lr-new'], ['/lr', 'lr-register'], [`/lr/${lrs[0].id}`, 'lr-view'], ['/trips', 'trips'], [`/trips/${trip.id}`, 'trip-view'],
  ['/billing', 'billing'], ['/billing/new', 'invoice-new'], [`/billing/${inv.id}`, 'invoice-view'], ['/billing/notes', 'notes'],
  ['/payments', 'payments'], ['/payments/new', 'payment-new'], [`/payments/${pay.id}`, 'payment-view'], [`/ledger/${zinc.id}`, 'ledger'],
  ['/expenses', 'expenses'], ['/vendors/payments', 'vendor-payments'], ['/reports', 'reports'], ['/reports?r=pnl', 'report-pnl'],
  ['/parties', 'parties'], ['/vehicles', 'vehicles'], ['/drivers', 'drivers'], ['/materials', 'materials'], ['/stations', 'stations'], ['/vendors', 'vendors'],
  ['/documents', 'documents'], ['/import', 'import'], ['/backup', 'backup'], ['/alerts', 'alerts'], ['/settings', 'settings'],
];
const VIEWPORTS = [
  // desktop heights = what is left for the page in a maximised browser on a 1920×1080 / 1366×768 screen
  { name: '1920', width: 1920, height: 945 },
  { name: '1366', width: 1366, height: 657 },
  { name: 'tablet', width: 820, height: 1180, mobile: true },
  { name: 'phone', width: 390, height: 844, mobile: true },
];
const SHOTS = new Set(process.argv.includes('--all-shots') ? ROUTES.map((r) => r[1]) : ['dashboard', 'lr-new', 'lr-register', 'invoice-view', 'parties', 'reports', 'settings', 'expenses']);

const browser = await chromium.launch({ executablePath: EDGE, headless: true });
const problems: string[] = [];
for (const vp of VIEWPORTS) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, ...(vp.mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|404|401/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  // login page (not logged in yet)
  await page.goto(BASE + '/');
  await page.waitForURL(/\/login/);
  await page.locator('input[name="email"]').waitFor();
  const loginOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (loginOverflow > 1) problems.push(`${vp.name} /login: page is ${loginOverflow}px wider than the screen`);
  await page.screenshot({ path: `${OUT}/${vp.name}-login.png` });
  await ctx.addCookies([{ name: cookieName, value: cookieValue, url: BASE }]);
  for (const [route, name] of ROUTES) {
    const before = errors.length;
    await page.goto(BASE + route);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(150);
    const m = await page.evaluate(() => {
      const doc = document.documentElement;
      const wide = Array.from(document.querySelectorAll('body *')).filter((el) => {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.right <= window.innerWidth + 1) return false;
        // ignore content inside an element that scrolls horizontally by itself (tables)
        for (let p = el.parentElement; p; p = p.parentElement) {
          const s = getComputedStyle(p);
          if ((s.overflowX === 'auto' || s.overflowX === 'scroll' || s.overflowX === 'hidden') && p.scrollWidth > p.clientWidth) return false;
        }
        return true;
      }).slice(0, 3).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}`);
      return { overflow: doc.scrollWidth - window.innerWidth, wide, error: !!document.body.innerText.match(/Something went wrong|Cannot reach the (SSCR )?server/) };
    });
    if (m.overflow > 1) problems.push(`${vp.name} ${route}: page is ${m.overflow}px wider than the screen (${m.wide.join(', ')})`);
    if (m.error) problems.push(`${vp.name} ${route}: error screen`);
    if (errors.length > before) problems.push(`${vp.name} ${route}: console error: ${errors[errors.length - 1].slice(0, 120)}`);
    if (SHOTS.has(name)) await page.screenshot({ path: `${OUT}/${vp.name}-${name}.png`, fullPage: name === 'dashboard' });
    if (name === 'dashboard') await page.locator('svg[aria-label^="Monthly"]').screenshot({ path: `${OUT}/${vp.name}-chart.png` });
  }
  if (!vp.mobile) {
    await page.goto(BASE + '/settings');
    await page.waitForLoadState('networkidle');
    const s = await page.evaluate(() => {
      const nav = document.querySelector('aside nav') as HTMLElement | null;
      const active = nav?.querySelector('[aria-current="page"]')?.getBoundingClientRect();
      const nr = nav?.getBoundingClientRect();
      return nav && nr ? {
        overflows: nav.scrollHeight > nav.clientHeight, gutter: nav.offsetWidth - nav.clientWidth,
        activeVisible: !!active && active.top >= nr.top - 1 && active.bottom <= nr.bottom + 1,
        asideHeight: (nav.closest('aside') as HTMLElement).getBoundingClientRect().height,
      } : null;
    });
    if (!s) problems.push(`${vp.name}: sidebar nav not found`);
    else {
      console.log(`  ${vp.name}: sidebar ${s.overflows ? 'scrolls inside itself' : 'fits without scrolling'}, scrollbar width ${s.gutter}px, active item visible: ${s.activeVisible}`);
      if (Math.abs(s.asideHeight - vp.height) > 1) problems.push(`${vp.name}: sidebar is ${s.asideHeight}px tall, screen is ${vp.height}px`);
      if (!s.activeVisible) problems.push(`${vp.name}: active menu item (Settings) is scrolled out of view`);
      if (s.overflows) problems.push(`${vp.name}: sidebar menu needs scrolling`);
    }
    await page.screenshot({ path: `${OUT}/${vp.name}-sidebar-settings.png` });

    // every menu item: open its section if folded, click, land on the right page
    const nav = page.getByRole('navigation', { name: 'Main menu' });
    await page.goto(BASE + '/');
    await page.waitForLoadState('networkidle');
    let total = 0; // counted per section after opening it (folded sections hide their links)
    let clicked = 0;
    for (const id of ['overview', 'transport', 'accounts', 'masters', 'system']) {
      const section = nav.locator(`[data-section="${id}"]`);
      const header = section.locator('button');
      const expand = async () => { if ((await header.count()) && (await header.getAttribute('aria-expanded')) === 'false') await header.click(); };
      await expand();
      const n = await section.locator('a').count();
      total += n;
      for (let i = 0; i < n; i++) {
        await expand(); // re-query each time: the menu re-renders after every navigation
        const link = section.locator('a').nth(i);
        const href = await link.getAttribute('href');
        await link.click();
        await page.waitForURL((u) => u.pathname === href, { timeout: 5000 }).catch(() => problems.push(`${vp.name}: menu link ${href} did not open its page`));
        if ((await section.locator(`a[href="${href}"]`).getAttribute('aria-current')) !== 'page') problems.push(`${vp.name}: menu link ${href} not highlighted after click`);
        clicked++;
      }
    }
    if (clicked !== total) problems.push(`${vp.name}: clicked ${clicked} of ${total} menu links`);
    else console.log(`  ${vp.name}: all ${clicked} menu links open the right page and are highlighted`);
  } else {
    await page.goto(BASE + '/');
    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${OUT}/${vp.name}-menu-open.png` });
  }
  await ctx.close();
}

console.log(problems.length ? `\n${problems.length} layout problem(s):\n  ${problems.join('\n  ')}` : '\nNo layout problems found.');
process.on('unhandledRejection', () => {});
await browser.close().catch(() => {});
server.close();
await db.close();
process.exit(problems.length ? 1 : 0);
