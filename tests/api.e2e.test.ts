/**
 * End-to-end business workflow through the real HTTP API on a throw-away
 * in-memory PostgreSQL (PGlite). Sample data exists only inside this test.
 *   npm test
 */
import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { connect, type Db } from '../server/db.js';
import { migrate } from '../server/migrate.js';
import { createApp } from '../server/app.js';
import { loginCookie, TEST_AUTH } from './testAuth.js';

let db: Db;
let app: ReturnType<typeof createApp>;
let cookie = '';

async function call<T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: T }> {
  const res = await app.request(path, {
    method,
    headers: { 'x-sscr-client': '1', host: 'localhost:8080', cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, data };
}
const ok = async <T = any>(method: string, path: string, body?: unknown) => {
  const r = await call<T>(method, path, body);
  assert.ok(r.status >= 200 && r.status < 300, `${method} ${path} -> ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
};
const fails = async (method: string, path: string, body: unknown, status: number, match?: RegExp) => {
  const r = await call(method, path, body);
  assert.equal(r.status, status, `${method} ${path} expected ${status}, got ${r.status} ${JSON.stringify(r.data)}`);
  if (match) assert.match(String(r.data.error), match);
  return r.data;
};

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

const S: Record<string, any> = {};

before(async () => {
  db = await connect('memory:');
  await migrate(db);
  app = createApp(db, { localOnly: true, auth: TEST_AUTH });
  cookie = await loginCookie((u, i) => app.request(u, { ...i, headers: { ...(i?.headers as any), host: 'localhost:8080' } }));
});
after(async () => { await db.close(); });

describe('Security', () => {
  it('rejects API calls without the client header (cross-site protection)', async () => {
    const r = await app.request('/api/m/parties', { headers: { host: 'localhost' } });
    assert.equal(r.status, 403);
  });
  it('rejects requests addressed to another host name (DNS-rebinding protection)', async () => {
    const r = await app.request('/api/m/parties', { headers: { host: 'evil.example.com', 'x-sscr-client': '1' } });
    assert.equal(r.status, 403);
  });
  it('requires the owner login (no cookie = 401, valid cookie = 200)', async () => {
    assert.equal((await app.request('/api/m/parties', { headers: { host: 'localhost', 'x-sscr-client': '1' } })).status, 401);
    assert.equal((await app.request('/api/m/parties', { headers: { host: 'localhost', 'x-sscr-client': '1', cookie } })).status, 200);
  });
  it('Supabase public API roles have no access to business tables', async () => {
    const r = await db.query<{ n: number }>(`select count(*)::int n from information_schema.role_table_grants where grantee in ('anon','authenticated') and table_schema = 'public'`);
    assert.equal(r[0].n, 0);
    const f = await db.query<{ ok: boolean }>(`select has_function_privilege('anon', 'public.take_document_number(text)', 'execute') ok`);
    assert.equal(f[0].ok, false);
  });
});

describe('Business workflow (steps 1-20)', () => {
  it('0. starts with NO company details; the owner enters them (and starting numbers) in Settings', async () => {
    const fresh = await ok('GET', '/api/settings');
    assert.equal(fresh.company_name, '');
    for (const k of ['gstin', 'pan', 'phones', 'address_line1', 'city', 'bank_name', 'bank_account_no', 'bank_ifsc', 'header_blessing']) assert.equal(fresh[k], null, k);
    assert.equal((await ok('GET', '/api/settings/sequences/lr/next')).next, '1');
    assert.equal((await ok('GET', '/api/settings/sequences/invoice/next')).next, '1');
    await fails('PUT', '/api/settings', { company_name: '  ' }, 400, /Company name is required/);
    const s = await ok('PUT', '/api/settings', {
      company_name: 'TEST ROADLINES', address_line1: '1 Test Road', city: 'Udaipur', state: 'Rajasthan', state_code: '08', pin_code: '313001',
      gstin: '08aabct1234q1z5', pan: 'AABCT1234Q', phones: '9000000000',
      bank_name: 'Test Bank', bank_account_no: '123456789012', bank_ifsc: 'test0001234', bank_branch: 'Udaipur',
    });
    assert.equal(s.gstin, '08AABCT1234Q1Z5');
    assert.equal(s.bank_ifsc, 'TEST0001234');
    // continue numbering from the paper books
    await ok('PUT', '/api/settings/sequences/lr', { mode: 'manual', next_number: 436 });
    await ok('PUT', '/api/settings/sequences/invoice', { mode: 'manual', next_number: 384 });
  });

  it('1. adds parties (GSTIN cleaned, state derived) and rejects invalid GSTIN', async () => {
    S.consignor = await ok('POST', '/api/m/parties', { name: '  Test  Steels Pvt Ltd ', gstin: 'GSTIN/UIN : 27aaacs1234k1zp', address: 'Plot 1, MIDC', party_type: 'consignor' });
    assert.equal(S.consignor.name, 'Test Steels Pvt Ltd');
    assert.equal(S.consignor.gstin, '27AAACS1234K1ZP');
    assert.equal(S.consignor.state, 'Maharashtra');
    assert.equal(S.consignor.state_code, '27');
    S.consignee = await ok('POST', '/api/m/parties', { name: 'Sample Zinc Plant', gstin: '08AAACZ5678L1Z3', address: 'Dariba', party_type: 'both' });
    S.payer = await ok('POST', '/api/m/parties', { name: 'Rajasthan Billing Co', gstin: '08AAACR9999M1Z1', party_type: 'both' });
    await fails('POST', '/api/m/parties', { name: 'Bad', gstin: '08ABC' }, 400, /GSTIN/);
    await fails('POST', '/api/m/parties', { gstin: '08AAACR9999M1Z1' }, 400, /name is required/);
    // the form sends blank optional fields as null / '' (opening balance left empty -> 0)
    const blank = await ok('POST', '/api/m/parties', { name: 'Blank Balance Party', opening_balance: null, opening_balance_date: null });
    assert.equal(Number(blank.opening_balance), 0);
    const blankVendor = await ok('POST', '/api/m/vendors', { name: 'Blank Balance Vendor', opening_balance: '' });
    assert.equal(Number(blankVendor.opening_balance), 0);
    const dup = await ok('GET', `/api/check/party-duplicates?name=${encodeURIComponent('test steels pvt ltd')}`);
    assert.equal(dup.length, 1);
    const list = await ok('GET', '/api/m/parties?q=27AAACS');
    assert.equal(list.count, 1);
    const consignees = await ok('GET', '/api/m/parties?party_type=consignee');
    assert.ok(consignees.rows.every((p: any) => p.party_type !== 'consignor'));
  });

  it('2. adds a vehicle (number normalised) and blocks duplicates', async () => {
    S.vehicle = await ok('POST', '/api/m/vehicles', { vehicle_number: 'rj 27 gb-7723', vehicle_type: 'Trailer', capacity: '30', capacity_unit: 'MT', category: 'own', insurance_expiry: addDays(today(), 10) });
    assert.equal(S.vehicle.vehicle_number, 'RJ27GB7723');
    await fails('POST', '/api/m/vehicles', { vehicle_number: 'RJ27 GB 7723' }, 409, /already exists/);
    const found = await ok('GET', '/api/m/vehicles?q=RJ 27 GB');
    assert.equal(found.count, 1);
  });

  it('3. adds a driver with assigned vehicle', async () => {
    S.driver = await ok('POST', '/api/m/drivers', { name: 'Ramesh Kumar', mobile: '9876543210', licence_number: 'rj2720190001234', licence_expiry: addDays(today(), -1), assigned_vehicle_id: S.vehicle.id });
    assert.equal(S.driver.licence_number, 'RJ2720190001234');
    assert.equal(S.driver.assigned_vehicle.vehicle_number, 'RJ27GB7723');
  });

  it('4. adds material and stations', async () => {
    S.material = await ok('POST', '/api/m/materials', { name: 'Zinc Ingots', hsn_code: '7901', default_unit: 'MT' });
    S.from = await ok('POST', '/api/m/stations', { name: 'Rajpura Dariba', state: 'Rajasthan' });
    S.to = await ok('POST', '/api/m/stations', { name: 'Taloja', state: 'Maharashtra', default_distance_km: 900 });
    assert.equal(S.from.state_code, '08');
    await fails('POST', '/api/m/stations', { name: 'taloja' }, 409);
    // search works on every master (most only use the name pattern)
    for (const m of ['parties', 'vehicles', 'drivers', 'materials', 'stations', 'vendors', 'expense_categories']) {
      const r = await ok('GET', `/api/m/${m}?q=a`);
      assert.ok(Array.isArray(r.rows), m);
    }
    assert.equal((await ok('GET', '/api/m/stations?q=talo')).count, 1);
  });

  const lrBody = (over: Record<string, unknown> = {}) => ({
    lr: {
      lr_number: '', lr_date: today(), vehicle_number: 'rj27gb7723', driver_id: S.driver.id, driver_name: 'Ramesh Kumar',
      loading_station: 'Rajpura Dariba', delivery_station: 'Taloja', from_station_id: S.from.id, to_station_id: S.to.id,
      consignor_id: S.consignee.id, consignor_name: 'Sample Zinc Plant', consignor_gstin: '08AAACZ5678L1Z3', consignor_address: 'Dariba',
      consignee_id: S.consignor.id, consignee_name: 'Test Steels Pvt Ltd', consignee_gstin: '27AAACS1234K1ZP',
      billing_party_type: 'other', billing_party_id: S.payer.id, billing_party_name: 'Rajasthan Billing Co',
      charged_weight: 25000, charged_weight_unit: 'KG', net_weight: 24.8, net_weight_unit: 'MT', actual_loading_weight: 25100,
      freight_amount: 15000, loading_charges: 500, advance_amount: 5000, rate_per_mt: 600, eway_bill_no: '1234 5678 9012',
      payment_status: 'To Be Billed', ...over,
    },
    materials: [
      { material_id: S.material.id, description: 'Zinc Ingots', hsn_code: '7901', packages: 20, packing_method: 'Bundles', goods_value: 5000000, invoice_no: 'INV-1' },
      { description: 'Zinc Alloy', packages: 5, goods_value: 100000 },
    ],
    documents: [{ doc_type: 'Delivery Challan', doc_number: 'DC-9' }],
    auto_number: true,
  });

  it('5. creates an LR (auto number continues from 436, totals computed by the database)', async () => {
    S.lr = await ok('POST', '/api/lrs', lrBody());
    assert.equal(S.lr.lr_number, '436');
    assert.equal(S.lr.status, 'draft');
    assert.equal(S.lr.vehicle_number, 'RJ27GB7723');
    assert.equal(S.lr.vehicle_id, S.vehicle.id, 'vehicle auto-linked to master');
    assert.equal(Number(S.lr.total_amount), 15500);
    assert.equal(Number(S.lr.balance_amount), 10500);
    assert.equal(S.lr.materials.length, 2);
    assert.equal(S.lr.company_snapshot.gstin, '08AABCT1234Q1Z5');
    // weights stay exactly as entered, in their own units
    assert.equal(Number(S.lr.charged_weight), 25000);
    assert.equal(S.lr.net_weight_unit, 'MT');
  });

  it('6. edits the draft, blocks duplicate LR numbers and incomplete finalisation', async () => {
    const b = lrBody({ lr_number: '436', freight_amount: 16000 });
    S.lr = await ok('PUT', `/api/lrs/${S.lr.id}`, b);
    assert.equal(Number(S.lr.total_amount), 16500);
    await fails('POST', '/api/lrs', lrBody({ lr_number: ' 436 ' }), 409, /already used/);
    const incomplete = await ok('POST', '/api/lrs', { lr: { lr_number: 'X-1', consignor_name: 'Someone' }, materials: [] });
    const r = await fails('POST', `/api/lrs/${incomplete.id}/finalize`, {}, 400, /To finalise/);
    assert.ok(r.details.missing.includes('vehicle number'));
    await ok('DELETE', `/api/lrs/${incomplete.id}`);
    const chk = await ok('GET', '/api/lrs/check-number?number=436');
    assert.equal(chk.exists, true);
  });

  it('7. finalises the LR; final LR cannot be deleted', async () => {
    S.lr = await ok('POST', `/api/lrs/${S.lr.id}/finalize`);
    assert.equal(S.lr.status, 'final');
    assert.ok(S.lr.finalized_at);
    await fails('DELETE', `/api/lrs/${S.lr.id}`, undefined, 409, /Only draft/);
  });

  it('7b. master edits do not change the saved LR', async () => {
    await ok('PUT', `/api/m/parties/${S.consignee.id}`, { name: 'Sample Zinc Plant (Renamed)', address: 'New address' });
    const lr = await ok('GET', `/api/lrs/${S.lr.id}`);
    assert.equal(lr.consignor_name, 'Sample Zinc Plant');
    assert.equal(lr.consignor_address, 'Dariba');
  });

  it('9-10. creates an invoice from the LR with correct intra-state GST', async () => {
    const unbilled = await ok('GET', `/api/lrs/unbilled?party_id=${S.payer.id}`);
    assert.equal(unbilled.length, 1);
    S.inv = await ok('POST', '/api/invoices', { party_id: S.payer.id, auto_number: true, lines: [{ lr_id: S.lr.id }] });
    assert.equal(S.inv.invoice_number, '384');
    assert.equal(S.inv.tax_type, 'intra');
    assert.equal(Number(S.inv.taxable_value), 16500);
    assert.equal(Number(S.inv.cgst_amount), 1485);
    assert.equal(Number(S.inv.sgst_amount), 1485);
    assert.equal(Number(S.inv.igst_amount), 0);
    assert.equal(Number(S.inv.grand_total), 19470);
    assert.equal(S.inv.amount_in_words, 'Rupees Nineteen Thousand Four Hundred Seventy Only');
    assert.equal(S.inv.lines[0].lr_number, '436');
    assert.equal(S.inv.lines[0].vehicle_number, 'RJ27GB7723');
    assert.equal(S.inv.company_snapshot.bank_account_no, '123456789012');
    assert.equal((await ok('GET', `/api/lrs/unbilled?party_id=${S.payer.id}`)).length, 0);
  });

  it('10b. inter-state invoice uses IGST, and GST rates are configurable', async () => {
    const lr2 = await ok('POST', '/api/lrs', lrBody({ billing_party_id: S.consignor.id, billing_party_name: 'Test Steels Pvt Ltd', freight_amount: 10000, loading_charges: null, advance_amount: null }));
    await ok('POST', `/api/lrs/${lr2.id}/finalize`);
    const inv = await ok('POST', '/api/invoices', { party_id: S.consignor.id, invoice_number: 'SSCR/T/1', lines: [{ lr_id: lr2.id }] });
    assert.equal(inv.tax_type, 'inter');
    assert.equal(Number(inv.igst_amount), 1800);
    assert.equal(Number(inv.grand_total), 11800);
    const rcm = await ok('POST', '/api/invoices', { party_id: S.consignor.id, invoice_number: 'SSCR/T/2', tax_type: 'rcm', lines: [{ description: 'Detention charges', freight_amount: 2000 }] });
    assert.equal(Number(rcm.grand_total), 2000, 'RCM invoice carries no GST');
    const custom = await ok('POST', '/api/invoices', { party_id: S.payer.id, invoice_number: 'SSCR/T/3', cgst_rate: 2.5, sgst_rate: 2.5, lines: [{ description: 'GTA 5%', freight_amount: 1000 }] });
    assert.equal(Number(custom.grand_total), 1050);
    S.lr2 = lr2; S.invInter = inv;
  });

  it('11. prevents billing the same LR twice, draft LRs and cancelled LRs', async () => {
    await fails('POST', '/api/invoices', { party_id: S.payer.id, invoice_number: 'X-9', lines: [{ lr_id: S.lr.id }] }, 409, /already billed/);
    const d = await ok('POST', '/api/lrs', lrBody({ lr_number: 'D-1' }));
    await fails('POST', '/api/invoices', { party_id: S.payer.id, invoice_number: 'X-10', lines: [{ lr_id: d.id }] }, 400, /draft/);
    await ok('POST', `/api/lrs/${d.id}/finalize`);
    await ok('POST', `/api/lrs/${d.id}/cancel`, { reason: 'Vehicle changed' });
    await fails('POST', '/api/invoices', { party_id: S.payer.id, invoice_number: 'X-11', lines: [{ lr_id: d.id }] }, 400, /cancelled/);
    await fails('POST', `/api/lrs/${S.lr.id}/cancel`, { reason: 'x' }, 400, /already billed/);
    await fails('PUT', `/api/lrs/${S.lr.id}`, lrBody({ lr_number: '436', freight_amount: 1 }), 400, /already billed/);
    await fails('POST', '/api/invoices', { party_id: S.payer.id, invoice_number: '384', lines: [{ description: 'x', freight_amount: 1 }] }, 409, /invoice number is already used/);
  });

  it('12-14. records partial and remaining payment; balance reaches zero; over-payment blocked', async () => {
    S.p1 = await ok('POST', '/api/payments', { party_id: S.payer.id, amount: 10000, mode: 'UPI', reference_no: 'UTR111', allocations: [{ invoice_id: S.inv.id, amount: 10000 }] });
    let inv = await ok('GET', `/api/invoices/${S.inv.id}`);
    assert.equal(Number(inv.balance), 9470);
    await fails('POST', '/api/payments', { party_id: S.payer.id, amount: 50, mode: 'UPI', reference_no: 'utr111' }, 409, /reference/);
    await fails('POST', '/api/payments', { party_id: S.payer.id, amount: 9500, mode: 'Cash', allocations: [{ invoice_id: S.inv.id, amount: 9500 }] }, 400, /over-paid/);
    S.p2 = await ok('POST', '/api/payments', { party_id: S.payer.id, amount: 9000, tds_amount: 470, mode: 'Cheque', reference_no: 'CHQ 000123', allocations: [{ invoice_id: S.inv.id, amount: 9470 }] });
    inv = await ok('GET', `/api/invoices/${S.inv.id}`);
    assert.equal(Number(inv.amount_paid), 19470);
    assert.equal(Number(inv.balance), 0);
    // duplicate-looking receipt (same party, date, amount, no reference) needs confirmation
    await ok('POST', '/api/payments', { party_id: S.payer.id, amount: 777, mode: 'Cash' });
    await fails('POST', '/api/payments', { party_id: S.payer.id, amount: 777, mode: 'Cash' }, 409, /already exists/);
    const adv = await ok('POST', '/api/payments', { party_id: S.payer.id, amount: 777, mode: 'Cash', force: true });
    assert.equal(Number(adv.unallocated), 777, 'unallocated receipt = advance');
    await ok('POST', `/api/payments/${adv.id}/cancel`, { reason: 'Entered twice' });
  });

  it('14b. invoice with payments cannot be cancelled or edited; cancelling another invoice frees its LR', async () => {
    await fails('POST', `/api/invoices/${S.inv.id}/cancel`, { reason: 'x' }, 400, /payments allocated/);
    await fails('PUT', `/api/invoices/${S.inv.id}`, { party_id: S.payer.id, lines: [{ lr_id: S.lr.id }] }, 409, /payments/);
    await ok('POST', `/api/invoices/${S.invInter.id}/cancel`, { reason: 'Wrong rate' });
    const again = await ok('GET', `/api/lrs/unbilled?party_id=${S.consignor.id}`);
    assert.equal(again.length, 1, 'LR available for billing again');
    const re = await ok('POST', '/api/invoices', { party_id: S.consignor.id, invoice_number: 'SSCR/T/4', lines: [{ lr_id: S.lr2.id, freight_amount: 9000 }] });
    assert.equal(Number(re.taxable_value), 9000, 'partial billing amount allowed');
    S.invInter2 = re;
  });

  it('15. party ledger shows invoice debits, receipt credits and a running balance', async () => {
    const l = await ok('GET', `/api/ledger/party/${S.payer.id}`);
    const inv = l.entries.find((e: any) => e.type === 'Invoice' && e.number === '384');
    assert.equal(inv.debit, 19470);
    const credits = l.entries.filter((e: any) => e.type === 'Receipt').reduce((s: number, e: any) => s + e.credit, 0);
    assert.equal(credits, 10000 + 9470 + 777);
    // 19470 (384) + 1050 (T/3) - 20247 receipts = 273
    assert.equal(l.closing, 273);
    const cn = await ok('POST', '/api/notes', { note_type: 'credit', party_id: S.payer.id, invoice_id: (await ok('GET', '/api/invoices?q=SSCR/T/3')).rows[0].id, reason: 'Rate difference', taxable_value: 100 });
    assert.equal(Number(cn.total), 105);
    const l2 = await ok('GET', `/api/ledger/party/${S.payer.id}`);
    assert.equal(l2.closing, 168);
    await fails('POST', '/api/notes', { note_type: 'credit', party_id: S.payer.id, invoice_id: S.inv.id, reason: 'x', taxable_value: 100 }, 400, /larger than the remaining/);
  });

  it('16-17. trips, trip & business expenses, vendor bills and partial vendor payment', async () => {
    S.trip = await ok('POST', '/api/trips', { vehicle_id: S.vehicle.id, driver_id: S.driver.id, start_date: today(), from_station: 'Rajpura Dariba', to_station: 'Taloja', status: 'in_transit', lr_ids: [S.lr.id] });
    assert.equal(S.trip.trip_number, 'TRIP-1');
    const cats = (await ok('GET', '/api/m/expense_categories?pageSize=100')).rows;
    const cat = (n: string) => cats.find((c: any) => c.name === n).id;
    await ok('POST', '/api/expenses', { category_id: cat('Diesel'), amount: 4000, trip_id: S.trip.id, payment_mode: 'Cash' });
    await ok('POST', '/api/expenses', { category_id: cat('Office Expenses'), amount: 600, payment_mode: 'UPI' });
    S.vendor = await ok('POST', '/api/m/vendors', { name: 'Tyre House', vendor_type: 'Tyres' });
    await fails('POST', '/api/expenses', { category_id: cat('Tyres'), amount: 3000, payment_type: 'credit' }, 400, /vendor/);
    S.bill = await ok('POST', '/api/expenses', { category_id: cat('Tyres'), amount: 3000, payment_type: 'credit', vendor_id: S.vendor.id, vehicle_id: S.vehicle.id, bill_no: 'TH-55' });
    S.vp = await ok('POST', '/api/vendor-payments', { vendor_id: S.vendor.id, amount: 1000, mode: 'Cash', allocations: [{ expense_id: S.bill.id, amount: 1000 }] });
    await fails('POST', '/api/vendor-payments', { vendor_id: S.vendor.id, amount: 5000, mode: 'Cash', allocations: [{ expense_id: S.bill.id, amount: 5000 }] }, 400, /over-paid/);
    const vl = await ok('GET', `/api/ledger/vendor/${S.vendor.id}`);
    assert.equal(vl.payable, 2000);
    await fails('DELETE', `/api/expenses/${S.bill.id}`, undefined, 400, /payments recorded/);
    const trip = await ok('GET', `/api/trips/${S.trip.id}`);
    assert.equal(Number(trip.revenue), 16500);
    assert.equal(Number(trip.expenses), 4000);
    assert.equal(Number(trip.profit), 12500);
  });

  it('18. reports & profit calculations match the transactions', async () => {
    const pnl = await ok('GET', `/api/reports/pnl?from=${today().slice(0, 8)}01&to=${today()}`);
    const v = (item: string) => pnl.rows.find((r: any) => r.item === item).amount;
    // invoiced taxable (non-cancelled): 16500 + 2000 + 1000 + 9000 = 28500 ; credit note 100
    assert.equal(v('Freight invoiced (taxable value)'), 28500);
    assert.equal(v('Net revenue'), 28400);
    assert.equal(v('Total expenses'), -7600, 'vendor payment not counted again');
    assert.equal(v('Net profit / (loss)'), 20800);
    assert.equal(v('Cash received from parties'), 10000 + 9000 + 777, 'TDS (470) and cancelled receipts are not cash');
    const out = await ok('GET', '/api/reports/outstanding');
    assert.ok(out.rows.some((r: any) => r.invoice_number === 'SSCR/T/4'));
    const cash = await ok('GET', '/api/reports/cash_bank');
    assert.equal(cash.totals.received, 19777);
    assert.equal(cash.totals.paid_vendors, 1000);
    const trip = await ok('GET', '/api/reports/trip_profit');
    assert.equal(trip.totals.profit, 12500);
    const gst = await ok('GET', '/api/reports/gst');
    assert.equal(gst.totals.cgst, 1485 + 25 - 2.5);
    for (const r of (await ok('GET', '/api/reports')) as any[]) await ok('GET', `/api/reports/${r.key}`);
    const dash = await ok('GET', '/api/dashboard');
    assert.equal(dash.kpis.total_lr, 2);
    assert.equal(dash.kpis.pending_billing, 0);
    assert.equal(dash.kpis.vendor_payable, 2000);
  });

  it('alerts: expiring insurance, expired licence; resolve hides them', async () => {
    const alerts = await ok('GET', '/api/alerts');
    const ins = alerts.find((a: any) => a.kind === 'vehicle');
    assert.match(ins.title, /Insurance expires in 10/);
    assert.ok(alerts.find((a: any) => a.kind === 'driver' && /expired/.test(a.title)));
    await ok('POST', '/api/alerts/resolve', { key: ins.key, note: 'Renewal in process' });
    assert.ok(!(await ok('GET', '/api/alerts')).some((a: any) => a.key === ins.key));
  });

  it('alerts: resolve exactly as the UI does (key only, no note); stays resolved; can be shown again', async () => {
    const lic = (await ok('GET', '/api/alerts')).find((a: any) => a.kind === 'driver');
    const r = await ok('POST', '/api/alerts/resolve', { key: lic.key }); // the Alerts page sends only the key
    assert.equal(r.resolved.alert_key, lic.key);
    assert.equal(r.resolved.note, null);
    // "page refresh": fresh reads
    assert.ok(!(await ok('GET', '/api/alerts')).some((a: any) => a.key === lic.key));
    const resolved = await ok('GET', '/api/alerts/resolved');
    assert.ok(resolved.some((x: any) => x.alert_key === lic.key && x.note === null));
    // resolving twice is fine (updates the time), validation errors are 400, not 500
    await ok('POST', '/api/alerts/resolve', { key: lic.key });
    await fails('POST', '/api/alerts/resolve', {}, 400, /key is required/);
    await fails('POST', '/api/alerts/resolve', { key: '   ' }, 400, /key is required/);
    // show again → it comes back; unknown key → 404
    await ok('POST', '/api/alerts/unresolve', { key: lic.key });
    assert.ok((await ok('GET', '/api/alerts')).some((a: any) => a.key === lic.key));
    await fails('POST', '/api/alerts/unresolve', { key: lic.key }, 404);
  });

  it('global search finds LR, invoice, vehicle, party and payment reference', async () => {
    const r = await ok('GET', '/api/search?q=436');
    assert.equal(r.lrs[0].title, '436');
    assert.equal((await ok('GET', '/api/search?q=rj27 gb')).vehicles.length, 1);
    assert.equal((await ok('GET', '/api/search?q=UTR111')).payments.length, 1);
    assert.equal((await ok('GET', '/api/search?q=27AAACS1234K1ZP')).parties.length, 1);
  });

  it('documents: accepts a real PDF, rejects a disguised file', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.4\n%test\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
    const fd = new FormData();
    fd.append('file', new Blob([pdf], { type: 'application/pdf' }), 'insurance.pdf');
    const up = await app.request('/api/files', { method: 'POST', body: fd, headers: { 'x-sscr-client': '1', host: 'localhost', cookie } });
    assert.equal(up.status, 201);
    const file = await up.json();
    const doc = await ok('POST', '/api/documents', { file_id: file.id, category: 'Vehicle insurance', title: 'Policy 2026', vehicle_id: S.vehicle.id });
    assert.equal(doc.vehicle_number, 'RJ27GB7723');
    const bad = new FormData();
    bad.append('file', new Blob([new TextEncoder().encode('MZ executable')]), 'policy.pdf');
    const r2 = await app.request('/api/files', { method: 'POST', body: bad, headers: { 'x-sscr-client': '1', host: 'localhost', cookie } });
    assert.equal(r2.status, 400);
    const dl = await app.request(`/api/files/${file.id}`, { headers: { 'x-sscr-client': '1', host: 'localhost', cookie } });
    assert.equal(dl.headers.get('content-type'), 'application/pdf');
    S.fileBytes = pdf.length;
  });

  it('20. backup and restore round-trip (with automatic safety copy)', async () => {
    const res = await app.request('/api/backup', { headers: { 'x-sscr-client': '1', host: 'localhost', cookie } });
    assert.equal(res.status, 200);
    const backup = await res.json();
    assert.equal(backup.format, 'sscr-tms-backup');
    assert.ok(backup.tables.files[0].data, 'file bytes included');
    const before = await ok('GET', `/api/invoices/${S.inv.id}`);
    // change data after the backup
    await ok('POST', '/api/m/parties', { name: 'Added After Backup' });
    await fails('POST', '/api/backup/restore', backup, 409);
    const r = await app.request('/api/backup/restore?confirm=REPLACE-ALL-DATA', {
      method: 'POST', body: JSON.stringify(backup), headers: { 'x-sscr-client': '1', host: 'localhost', cookie, 'content-type': 'application/json' },
    });
    assert.equal(r.status, 200, await r.clone().text());
    assert.equal((await ok('GET', '/api/m/parties?q=Added After')).count, 0, 'post-backup change rolled back');
    const after = await ok('GET', `/api/invoices/${S.inv.id}`);
    assert.equal(after.grand_total, before.grand_total);
    assert.equal(after.amount_paid, before.amount_paid);
    assert.equal(after.created_at, before.created_at, 'timestamps preserved');
    const lr = await ok('GET', `/api/lrs/${S.lr.id}`);
    assert.equal(lr.materials.length, 2);
    const p = await ok('POST', '/api/m/parties', { name: 'After Restore Party' });
    assert.ok(p.party_code > 3, 'identity counters continue after restore');
    const snaps = await ok('GET', '/api/backup/snapshots');
    assert.ok(snaps.some((s: any) => /before restore/.test(s.reason)));
    const log = await ok('GET', '/api/backup/log');
    assert.ok(log.some((l: any) => l.kind === 'restore' && l.status === 'completed'));
    // still enforces rules after restore (triggers re-enabled)
    await fails('POST', '/api/invoices', { party_id: S.payer.id, invoice_number: 'Z-1', lines: [{ lr_id: S.lr.id }] }, 409, /already billed/);
    const dl = await app.request(`/api/files/${backup.tables.files[0].id}`, { headers: { 'x-sscr-client': '1', host: 'localhost', cookie } });
    assert.equal((await dl.arrayBuffer()).byteLength, S.fileBytes);
  });

  it('numbering continues after the highest number used', async () => {
    await ok('POST', '/api/lrs', lrBody({ lr_number: '500' }));
    assert.equal((await ok('GET', '/api/settings/sequences/lr/next')).next, '501');
  });
});

describe('Invoice reporting / unloading times and detention claims', () => {
  const D: Record<string, any> = {};
  const rep = '2026-11-10T04:30:00.000Z'; // 10 Nov 10:00 IST
  const unl = '2026-11-12T10:30:00.000Z'; // 12 Nov 16:00 IST (54 h)
  it('settings: detention rules are saved and validated', async () => {
    await fails('PUT', '/api/settings', { detention_rate_per_day: -5 }, 400, /negative/);
    await fails('PUT', '/api/settings', { detention_basis: 'week' }, 400, /hour or per day/);
    const st = await ok('PUT', '/api/settings', { detention_free_hours: 24, detention_basis: 'day', detention_rate_per_day: 2500, detention_rate_per_hour: '', bank_upi_id: 'test@upi' });
    assert.equal(Number(st.detention_rate_per_day), 2500);
    assert.equal(Number(st.detention_rate_per_hour), 0, 'blank rate is saved as 0');
    D.party = await ok('POST', '/api/m/parties', { name: 'Detention Test Buyer', gstin: '08AAACD1234E1Z5' });
    const mk = async (n: string) => ok('POST', '/api/lrs', {
      lr: { lr_number: n, lr_date: '2026-11-10', vehicle_number: 'RJ27GB7723', loading_station: 'Rajpura Dariba', delivery_station: 'Kota',
        consignor_name: 'X', consignee_name: 'Y', charged_weight: 20, charged_weight_unit: 'MT', freight_amount: 20000, billing_party_id: D.party.id, billing_party_name: D.party.name },
      materials: [{ description: 'Zinc', packages: 1 }], finalize: true,
    });
    D.lr1 = await mk('DT-1');
    D.lr2 = await mk('DT-2');
  });

  it('rejects unloading earlier than reporting; detention needs times, an LR on the invoice and a reason for changes', async () => {
    const base = { party_id: D.party.id, auto_number: true };
    await fails('POST', '/api/invoices', { ...base, lines: [{ lr_id: D.lr1.id, reporting_at: unl, unloading_at: rep }] }, 400, /cannot be earlier/);
    await fails('POST', '/api/invoices', { ...base, lines: [{ lr_id: D.lr1.id }, { line_type: 'detention', detention_lr_id: D.lr1.id, detention_charges: 5000 }] }, 400, /reporting and unloading/);
    await fails('POST', '/api/invoices', { ...base, lines: [{ lr_id: D.lr1.id, reporting_at: rep, unloading_at: unl }, { line_type: 'detention', detention_lr_id: D.lr2.id, detention_charges: 5000 }] }, 400, /LR on this invoice/);
    await fails('POST', '/api/invoices', { ...base, lines: [{ lr_id: D.lr1.id, reporting_at: rep, unloading_at: unl }, { line_type: 'detention', detention_lr_id: D.lr1.id, detention_charges: 3000 }] }, 400, /differs from the calculated/);
  });

  it('saves times, records the detention claim with its calculation, includes it in GST, and shows it on the LR', async () => {
    const inv = await ok('POST', '/api/invoices', { party_id: D.party.id, auto_number: true, lines: [
      { lr_id: D.lr1.id, reporting_at: rep, unloading_at: unl },
      { line_type: 'detention', detention_lr_id: D.lr1.id, detention_charges: 4000, detention_adjustment_reason: 'Agreed with party: Rs 2000 per day' },
    ] });
    const [lrLine, det] = inv.lines;
    assert.equal(new Date(lrLine.reporting_at).toISOString(), rep);
    assert.equal(new Date(lrLine.unloading_at).toISOString(), unl);
    assert.equal(det.line_type, 'detention');
    assert.equal(det.lr_id, null, 'a detention line does not bill the LR a second time');
    assert.equal(det.detention_lr_number, 'DT-1');
    assert.equal(Number(det.detention_total_hours), 54);
    assert.equal(Number(det.detention_chargeable_hours), 30);
    assert.equal(Number(det.detention_units), 2);
    assert.equal(Number(det.detention_calculated_amount), 5000); // 2 days × 2500
    assert.equal(Number(det.detention_charges), 4000);           // claimed, with reason
    assert.match(det.detention_adjustment_reason, /Agreed/);
    assert.equal(Number(inv.taxable_value), 24000);
    assert.equal(Number(inv.grand_total), 28320); // + 9% + 9%
    const lr = await ok('GET', `/api/lrs/${D.lr1.id}`);
    assert.equal(new Date(lr.unloaded_at).toISOString(), unl);
    assert.equal(lr.detention_claimed, 4000);
    const report = await ok('GET', '/api/reports/detention');
    assert.ok(report.rows.some((r: any) => r.invoice_number === inv.invoice_number && Number(r.claimed) === 4000));
    // editing keeps the claim; the calculated amount can be claimed without a reason
    const edited = await ok('PUT', `/api/invoices/${inv.id}`, { party_id: D.party.id, lines: [
      { lr_id: D.lr1.id, reporting_at: rep, unloading_at: unl }, { line_type: 'detention', detention_lr_id: D.lr1.id, detention_charges: 5000 },
    ] });
    assert.equal(Number(edited.lines[1].detention_charges), 5000);
    assert.equal(edited.lines[1].detention_adjustment_reason, null);
  });

  it('an extra line with no weight unit is accepted (blank unit = none)', async () => {
    const inv = await ok('POST', '/api/invoices', { party_id: D.party.id, auto_number: true, lines: [{ lr_id: D.lr2.id }, { description: 'Material shifting', freight_amount: '500', weight_unit: '' }] });
    assert.equal(inv.lines[1].weight_unit, null);
  });

  it('invoices made before this change still load (no times, standard lines, no detention)', async () => {
    const old = await ok('GET', `/api/invoices/${S.inv.id}`);
    assert.ok(old.lines.every((l: any) => l.line_type === 'standard' && Number(l.detention_charges) === 0 && l.reporting_at === null));
  });
});

describe('Excel import', () => {
  it('validates, flags duplicates/errors, and imports only clean rows', async () => {
    const rows = [
      { name: 'Welspun Corp Limited - Steel Division', gstin: ' GSTIN/UIN :24AAACW0744L3ZA', address: 'Anjar' },
      { name: 'Welspun Corp Limited - Steel Division', gstin: 'GSTIN/UIN :24AAACW0744L3ZA' },
      { name: '03:KAYAD MINE SAMPLE', address: 'Ajmer' },
      { name: 'Bad GST Co', gstin: 'GSTIN NO: 12345' },
      { name: 'Test Steels Pvt Ltd', gstin: '27AAACS1234K1ZP' },
      { name: 'Mismatch Co', gstin: '08ABBCS6927M1ZS', state: 'Madhya Pradesh' },
    ];
    const v = await ok('POST', '/api/import/parties/validate', { rows });
    const st = v.results.map((r: any) => r.status);
    assert.deepEqual(st, ['ok', 'duplicate', 'ok', 'error', 'duplicate', 'ok']);
    assert.equal(v.results[0].values.gstin, '24AAACW0744L3ZA');
    assert.equal(v.results[2].values.name, 'KAYAD MINE SAMPLE');
    assert.ok(v.results[5].warnings.some((w: string) => /Rajasthan/.test(w)));
    const c = await ok('POST', '/api/import/parties/commit', { rows });
    assert.equal(c.saved, 3);
    const again = await ok('POST', '/api/import/parties/validate', { rows: rows.slice(0, 1) });
    assert.equal(again.results[0].status, 'duplicate', 'never overwrites existing');
    const veh = await ok('POST', '/api/import/vehicles/commit', { rows: [{ vehicle_number: 'RJ30GA3002' }, { vehicle_number: ' MH04NB7149' }, { vehicle_number: 'rj 27 gb 7723' }] });
    assert.equal(veh.saved, 2);
  });
});

describe('Large data', () => {
  it('LR register stays fast with 3,000 LRs', async () => {
    await db.exec(`insert into lrs (lr_number, lr_date, status, consignor_name, consignee_name, vehicle_number, loading_station, delivery_station, charged_weight, freight_amount)
      select 'BULK-' || g, current_date - (g % 365), 'final', 'Bulk Consignor ' || (g % 50), 'Bulk Consignee', 'RJ27GA' || lpad((g % 900)::text, 4, '0'), 'Dariba', 'Station ' || (g % 30), 20000, 10000
      from generate_series(1, 3000) g`);
    const t0 = performance.now();
    const page = await ok('GET', '/api/lrs?pageSize=50&q=Station 7');
    const ms = performance.now() - t0;
    assert.ok(page.count >= 100);
    assert.equal(page.rows.length, 50);
    assert.ok(ms < 3000, `register query took ${ms.toFixed(0)} ms`);
    const t1 = performance.now();
    await ok('GET', '/api/dashboard');
    await ok('GET', '/api/reports/lr_register');
    assert.ok(performance.now() - t1 < 8000);
  });
});
