/**
 * Generates every PDF type from REAL records created through the API
 * (in-memory test database) and writes them to test-output/ for visual checking.
 * Rendering goes through fitToPage exactly like the website.
 */
import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect, type Db } from '../server/db.js';
import { migrate } from '../server/migrate.js';
import { createApp } from '../server/app.js';
import { loginCookie, TEST_AUTH } from './testAuth.js';
import { invoiceDoc, ledgerDoc, lrDoc, noteDoc, receiptDoc, reportDoc } from '../shared/pdf.js';
import { cloneDoc, fitToPage, FILL_END_ID } from '../shared/pdfFit.js';
import { companyForDocument } from '../shared/company.js';
import { money } from '../shared/format.js';
import type { TDocumentDefinitions } from 'pdfmake/interfaces.js';

const require = createRequire(import.meta.url);
const PdfPrinter = require('pdfmake');
const vfs: Record<string, string> = require('pdfmake/build/vfs_fonts.js');
const font = (n: string) => Buffer.from(vfs[n], 'base64');
const printer = new PdfPrinter({ Roboto: { normal: font('Roboto-Regular.ttf'), bold: font('Roboto-Medium.ttf'), italics: font('Roboto-Italic.ttf'), bolditalics: font('Roboto-MediumItalic.ttf') } });

/** Lays a document out (no output): what fitToPage needs to measure. */
const layoutOnly = (d: TDocumentDefinitions) => { const pdf = printer.createPdfKitDocument(d); pdf.end(); };

/** Where the closing block ends on the last page (points from the top). */
function endPosition(doc: TDocumentDefinitions): { page: number; top: number; pages: number } | null {
  let end: { page: number; top: number; pages: number } | null = null;
  const probe = { ...cloneDoc(doc), pageBreakBefore: (n: any) => { if (n.id === FILL_END_ID) end = { page: n.pageNumbers[0], top: n.startPosition.top, pages: n.pages }; return false; } };
  layoutOnly(probe as TDocumentDefinitions);
  return end;
}

/** Pages on which nodes with exactly these texts are laid out. */
async function pagesOfTexts(doc: TDocumentDefinitions, texts: string[]): Promise<Record<string, number[]>> {
  const fitted = (await fitToPage(doc, layoutOnly)).doc;
  const out: Record<string, number[]> = Object.fromEntries(texts.map((t) => [t, []]));
  layoutOnly({ ...cloneDoc(fitted), pageBreakBefore: (n: any) => { if (typeof n.text === 'string' && n.text in out) out[n.text].push(...n.pageNumbers); return false; } } as TDocumentDefinitions);
  return out;
}

/** All text in a document definition (to check what is printed). */
function docText(node: unknown): string {
  if (typeof node === 'string') return node.replace(/\u00a0/g, ' ');
  if (Array.isArray(node)) return node.map(docText).join(' ');
  if (node && typeof node === 'object') {
    return Object.entries(node as Record<string, unknown>).filter(([k]) => k !== 'image' && k !== 'canvas').map(([, v]) => docText(v)).join(' ');
  }
  return '';
}

/** Renders like the website: fit to the A4 page first, then write the PDF. */
async function render(doc: TDocumentDefinitions, name: string): Promise<{ bytes: number; pages: number; bottomGap: number | null; text: string; mode: string }> {
  const fit = await fitToPage(doc, layoutOnly);
  const fitted = fit.doc;
  const end = endPosition(fitted);
  const text = docText(fitted);
  const pageH = fitted.pageOrientation === 'landscape' ? 595.28 : 841.89;
  const mb = Array.isArray(fitted.pageMargins) ? (fitted.pageMargins as number[])[3] : 40;
  return new Promise((resolve, reject) => {
    const pdf = printer.createPdfKitDocument(fitted);
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => {
      const buf = Buffer.concat(chunks);
      mkdirSync('test-output', { recursive: true });
      writeFileSync(`test-output/${name}.pdf`, buf);
      const pages = (buf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
      resolve({ bytes: buf.length, pages, bottomGap: end ? pageH - mb - end.top : null, text, mode: fit.mode });
    });
    pdf.on('error', reject);
    pdf.end();
  });
}

let db: Db;
let app: ReturnType<typeof createApp>;
const H: Record<string, string> = { 'x-sscr-client': '1', host: 'localhost' };
const call = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(path, { method, headers: { ...H, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json();
  assert.ok(r.status < 300, `${path}: ${JSON.stringify(d)}`);
  return d;
};
const S: Record<string, any> = {};
const forDoc = (rec: any) => ({ ...rec, company_snapshot: companyForDocument(S.settings, rec.company_snapshot) });

before(async () => {
  db = await connect('memory:');
  await migrate(db);
  app = createApp(db, { localOnly: true, auth: TEST_AUTH });
  H.cookie = await loginCookie((u, i) => app.request(u, { ...i, headers: { ...(i?.headers as any), host: 'localhost' } }));
  S.a = await call('POST', '/api/m/parties', { name: 'Sample Zinc Smelter Unit', gstin: '08AAACZ5678L1Z3', address: 'C/O Sample Mines, Khasra No 479-512, Village Rajpura Dariba, Teh. Railmagra, Rajsamand 313211', mobile: '9000000001' });
  S.b = await call('POST', '/api/m/parties', { name: 'Sample Steel Processing Pvt Ltd', gstin: '27AAACS1234K1ZP', address: 'Survey No 8, Hissa No 1 & 2, National Market, Thane - 400612', mobile: '9000000002' });
  // a real logo upload through the API (1×1 PNG), used on the PDFs like the website does
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
  const fd = new FormData();
  fd.append('file', new Blob([png], { type: 'image/png' }), 'logo.png');
  const up = await app.request('/api/files', { method: 'POST', headers: H, body: fd });
  assert.equal(up.status, 201, await up.clone().text());
  const file = await up.json();
  // company details are entered by the owner in Settings (nothing is pre-filled)
  await call('PUT', '/api/settings', {
    company_name: 'TEST ROADLINES', address_line1: '1 Test Road', city: 'Udaipur', district: 'Udaipur', state: 'Rajasthan', state_code: '08', pin_code: '313001',
    gstin: '08AABCT1234Q1Z5', pan: 'AABCT1234Q', phones: '9000000000',
    bank_name: 'Test Bank', bank_account_no: '123456789012', bank_ifsc: 'TEST0001234', bank_branch: 'Udaipur',
    logo_file_id: file.id, bank_account_holder: 'Test Account Holder', bank_upi_id: 'test@upi', authorised_signatory: 'Owner (Proprietor)',
    detention_free_hours: 24, detention_basis: 'day', detention_rate_per_day: 2000, detention_rate_per_hour: 100,
  });
  const got = await app.request(`/api/files/${file.id}`, { headers: H });
  S.logo = `data:image/png;base64,${Buffer.from(await got.arrayBuffer()).toString('base64')}`;
  S.settings = await call('GET', '/api/settings');
  assert.equal(S.settings.logo_file_id, file.id);
});
after(async () => { await db.close(); });

describe('PDF generation', () => {
  it('LR (A4 landscape, 2 copies, many material rows -> page break with repeated header; single LR fills its page)', async () => {
    const materials = Array.from({ length: 28 }, (_, i) => ({ description: `Zinc ingots lot ${i + 1} (said to contain)`, hsn_code: '7901', packages: 2, packing_method: 'Bundles', goods_value: 125000.5, invoice_no: `INV/26-27/${100 + i}`, quantity: 1.25, unit: 'MT' }));
    S.lr = await call('POST', '/api/lrs', {
      lr: {
        lr_number: '436', lr_date: '2026-11-13', vehicle_number: 'RJ27GB7723', driver_name: 'Ramesh Kumar', driver_mobile: '9876543210',
        loading_station: 'Rajpura Dariba', delivery_station: 'Taloja (Navi Mumbai)', distance_km: 910, transit_days: 4, pickup_type: 'Door to Door', delivery_type: 'Door to Door',
        load_type: 'FTL', insurance_policy_no: 'POL-778899', payment_status: 'To Be Billed',
        consignor_id: S.a.id, consignor_name: S.a.name, consignor_address: S.a.address, consignor_gstin: S.a.gstin, consignor_state: 'Rajasthan', consignor_state_code: '08', consignor_contact: '9000000001',
        consignee_id: S.b.id, consignee_name: S.b.name, consignee_address: S.b.address, consignee_gstin: S.b.gstin, consignee_state: 'Maharashtra', consignee_state_code: '27',
        billing_party_type: 'consignor', billing_party_id: S.a.id, billing_party_name: S.a.name, billing_party_gstin: S.a.gstin,
        net_weight: 34.5, net_weight_unit: 'MT', gross_weight: 35.1, gross_weight_unit: 'MT', charged_weight: 35000, charged_weight_unit: 'KG',
        min_guarantee_weight: 30, min_guarantee_weight_unit: 'MT', actual_loading_weight: 35120, actual_loading_weight_unit: 'KG',
        eway_bill_no: '381234567890', eway_bill_date: '2026-11-13', eway_bill_valid_upto: '2026-11-18', invoice_no: 'INV/26-27/100', invoice_date: '2026-11-13',
        rate_per_mt: 1450, freight_amount: 50750, loading_charges: 1200, unloading_charges: 800, other_charges: 300, other_charges_desc: 'Tarpaulin', advance_amount: 20000,
        freight_paid_by: 'Consignor', gst_paid_by: 'Consignor', octroi_paid_by: 'Consignor', gst_applicability: 'GTA - Forward charge', transit_insurance_by: 'Consignor',
        remarks: 'Handle with care. Deliver at gate no. 2.', booked_by: 'Owner',
      },
      materials, documents: [{ doc_type: 'Delivery Challan', doc_number: 'DC-889', doc_date: '2026-11-13' }],
      signatures: [{ role: 'driver', signer_name: 'Ramesh Kumar' }, { role: 'transporter', signer_name: 'Authorised signatory' }],
      finalize: true,
    });
    const r = await render(lrDoc(forDoc(S.lr), { copies: ['Consignor Copy', 'Consignee Copy'], logo: S.logo }), 'lr-436-multipage');
    assert.ok(r.pages >= 4, `expected page break per copy, got ${r.pages} pages`);
    assert.ok(r.text.includes('08AABCT1234Q1Z5') && r.text.includes('Goods Consignment Note'));
    const small = await call('POST', '/api/lrs', {
      lr: { lr_number: '437', lr_date: '2026-11-13', vehicle_number: 'RJ27GB7723', loading_station: 'Rajpura Dariba', delivery_station: 'Hazira',
        consignor_name: 'Sirhind-style Sample Consignor', consignee_name: 'Sample Consignee Ltd', charged_weight: 1261, charged_weight_unit: 'KG',
        gst_paid_by: 'Consignor', octroi_paid_by: 'Consignor', payment_status: 'To Be Billed', billing_party_id: S.a.id, billing_party_name: S.a.name },
      materials: [{ description: 'Scrap', packages: 1, goods_value: 8530959, invoice_no: 'L600583' }],
    });
    const r2 = await render(lrDoc(forDoc(small), { copies: ['Consignor Copy'], logo: S.logo }), 'lr-437-single');
    assert.equal(r2.pages, 1);
    assert.ok(r2.bottomGap !== null && r2.bottomGap < 16, `LR signatures at the bottom of the page (gap ${r2.bottomGap})`);
  });

  it('LR with the default 4 copies prints exactly 4 A4 pages: one complete copy per page', async () => {
    const lr = await call('POST', '/api/lrs', {
      lr: { lr_number: 'BWL-T1', lr_date: '2026-11-14', vehicle_number: 'RJ22GB3826', driver_name: 'Riyan', driver_mobile: '9896393477',
        loading_station: 'MINOVA RUNEYA PRIVATE LTD', delivery_station: 'HZL', pickup_type: 'Door to Door', delivery_type: 'Door to Door', load_type: 'FTL',
        cn_number: 'BWL01A001', eway_bill_no: '878795597559', eway_bill_date: '2026-10-27', eway_bill_valid_upto: '2026-10-28', invoice_no: 'S1/2526/', payment_status: 'To Be Billed',
        consignor_id: S.a.id, consignor_name: S.a.name, consignor_address: S.a.address, consignor_gstin: S.a.gstin, consignor_state: 'Rajasthan', consignor_state_code: '08', consignor_contact: '9812209997',
        consignee_id: S.b.id, consignee_name: S.b.name, consignee_address: S.b.address, consignee_gstin: S.b.gstin, consignee_state: 'Maharashtra', consignee_state_code: '27',
        billing_party_type: 'consignor', billing_party_id: S.a.id, billing_party_name: S.a.name, billing_party_gstin: S.a.gstin,
        gross_weight: 11, gross_weight_unit: 'MT', charged_weight: 13, charged_weight_unit: 'MT', min_guarantee_weight: 13, min_guarantee_weight_unit: 'MT',
        actual_loading_weight: 13.2, actual_loading_weight_unit: 'MT', net_weight: 12.9, net_weight_unit: 'MT', actual_unloading_weight: 13.1, actual_unloading_weight_unit: 'MT',
        rate_per_mt: 1080, freight_amount: 14040, loading_charges: 500, unloading_charges: 400, other_charges: 1000, other_charges_desc: 'DETENTION', advance_amount: 5000,
        freight_paid_by: 'Consignor', gst_paid_by: 'Consignor', octroi_paid_by: 'Consignor', gst_applicability: 'GTA - Forward charge', transit_insurance_by: 'Consignor',
        booked_by: 'Owner', remarks: 'Deliver at gate no. 2.' },
      materials: [
        { description: 'RESIN', hsn_code: '1234', packages: 800, packing_method: 'Boxes', invoice_no: 'S1/2526/13265', quantity: 4000, unit: 'PCS', goods_value: 12564585 },
        { description: 'RESIN', hsn_code: '1234', packages: 300, packing_method: 'Boxes', invoice_no: '564846166', quantity: 2000, unit: 'PCS', goods_value: 251456 },
      ],
      finalize: true,
    });
    const doc = lrDoc(forDoc(lr), { logo: S.logo }); // copies come from Settings: 4 by default
    const r = await render(doc, 'lr-4-copies');
    assert.equal(r.pages, 4, `one LR must print exactly 4 A4 pages, got ${r.pages}`);
    const labels = ['CONSIGNOR COPY', 'CONSIGNEE COPY', 'DRIVER COPY', 'OFFICE COPY'];
    const where = await pagesOfTexts(doc, labels);
    labels.forEach((l, i) => assert.deepEqual(where[l], [i + 1], `${l} should be alone on page ${i + 1}`));
    for (const must of ['BWL-T1', 'RJ 22 GB 3826', 'Riyan', '878795597559', 'S1/2526/13265', '1,25,64,585.00', 'RESIN', 'HZL',
      'WEIGHT DETAILS', 'DOCUMENTS & UNLOADING', 'Deliver at gate no. 2.', 'CONSIGNOR / REPRESENTATIVE', 'DRIVER', '08AABCT1234Q1Z5', 'AABCT1234Q']) {
      assert.ok(r.text.includes(must), `LR should show "${must}"`);
    }
    // no FREIGHT DETAILS box (nor any of its fields / values) on any LR copy
    for (const mustNot of ['FREIGHT DETAILS', 'Rate per MT', 'Freight', 'Loading charges', 'Unloading charges', 'Other charges', 'DETENTION',
      'Advance', 'Balance', '1,080.00', '14,040.00', '15,940.00', '5,000.00']) {
      assert.ok(!r.text.includes(mustNot), `LR copies must not show "${mustNot}"`);
    }
  });

  it('Tax invoice: company & bank details from Settings, reporting/unloading, detention line, fills the A4 page', async () => {
    const inv = await call('POST', '/api/invoices', {
      party_id: S.a.id, auto_number: true, vendor_code: 'V-1029', notes: 'Please quote the invoice number with payment.',
      lines: [
        { lr_id: S.lr.id, reporting_at: '2026-11-10T04:30:00.000Z', unloading_at: '2026-11-12T10:30:00.000Z' }, // 10 Nov 10:00 → 12 Nov 16:00 IST
        { line_type: 'detention', detention_lr_id: S.lr.id, detention_charges: 4000 },
      ],
    });
    const det = inv.lines.find((l: any) => l.line_type === 'detention');
    assert.equal(Number(det.detention_total_hours), 54);
    assert.equal(Number(det.detention_chargeable_hours), 30);
    assert.equal(Number(det.detention_units), 2); // per day: 30 h → 2 days
    assert.equal(Number(det.detention_calculated_amount), 4000);
    const r = await render(invoiceDoc(forDoc(inv), { logo: S.logo }), `invoice-${inv.invoice_number}`);
    assert.equal(r.pages, 1);
    assert.ok(r.bottomGap !== null && r.bottomGap >= 0 && r.bottomGap < 16, `closing block should sit at the bottom of the page (gap ${r.bottomGap})`);
    for (const must of ['TEST ROADLINES', '08AABCT1234Q1Z5', 'AABCT1234Q', 'Udaipur', 'Code 08',
      'Test Bank', '123456789012', 'TEST0001234', 'Test Account Holder', 'test@upi', 'Owner (Proprietor)',
      '10-11-2026 10:00', '12-11-2026 16:00', 'Detention', '54 h (2 days 6 h)', 'Please quote the invoice number']) {
      assert.ok(r.text.includes(must), `invoice PDF should show "${must}"`);
    }
    // the LR / vehicle table: one value per column; detention shown in its LR's row, times in that LR's detail row
    const doc = invoiceDoc(forDoc(inv), { logo: S.logo });
    const table = (doc.content as any[]).find((c) => c.table?.body?.[0]?.length === 15).table;
    const header = table.body[0].map((c: any) => String(c.text).replace(/\n/g, ' '));
    assert.deepEqual(header, ['Sr. No.', 'Date', 'LR No.', 'Vehicle No.', 'Material', 'Route', 'SAC', 'Weight', 'Rate (₹)', 'Freight (₹)', 'Loading (₹)',
      'Unloading (₹)', 'Other Charges (₹)', 'Detention (₹)', 'Total Amount (₹)']);
    const t = (c: any) => String(c.text).replace(/\u00a0/g, ' ');
    const row = table.body[1].map(t);
    assert.deepEqual(row.slice(0, 15), ['1', '13-11-2026', '436', 'RJ 27 GB 7723', S.lr.materials.length > 3 ? row[4] : row[4], 'Rajpura Dariba to Taloja (Navi Mumbai)', '9965',
      '35,000 KG', '1,450.00', '50,750.00', '1,200.00', '800.00', '300.00', '4,000.00', '57,050.00']);
    assert.ok(row[4].startsWith('Zinc ingots lot 1'), 'material in its own column');
    const flat = (n: any): string => (typeof n === 'string' ? n : Array.isArray(n) ? n.map(flat).join('') : n && n.stack ? n.stack.map(flat).join(' ') : n && n.text !== undefined ? flat(n.text) : '');
    const detail = flat(table.body[2][0]).replace(/\u00a0/g, ' ');
    assert.ok(detail.includes('Reporting: 10-11-2026 10:00') && detail.includes('Unloading Completed: 12-11-2026 16:00') && detail.includes('Waiting: 54 h'), 'times belong to the LR row: ' + detail);
    const detailCell = table.body[2][0];
    assert.equal(detailCell.colSpan, 15, 'detail row spans all 15 columns');
    assert.ok(Array.isArray(detailCell.stack) && detailCell.stack.length >= 2, 'reporting/unloading and waiting are on separate lines');
    assert.ok(!r.text.includes('Transport details') && !r.text.includes('LR No(s).') && !r.text.includes('Vehicle No(s).'), 'no TRANSPORT DETAILS box');
    assert.ok(detail.includes('Detention:') && detail.includes('2 day(s) × ₹2,000.00 = ₹4,000.00'));
    assert.equal(table.body.filter((r: any[]) => r.length === 15 && /^\d+$/.test(String(r[0].text))).length, 1, 'the detention claim is not a second row');
    const last = table.body[table.body.length - 1].map((c: any) => (typeof c === 'string' ? c : t(c)));
    assert.equal(last[14], money(inv.taxable_value), 'row totals add up to the taxable amount (nothing counted twice)');
    assert.equal(last[13], '4,000.00');
    S.inv = inv;
  });

  it('Multi-page invoice: many LRs break across A4 pages with repeated header; closing block at the bottom', async () => {
    const lines = [];
    for (let i = 0; i < 26; i++) {
      const lr = await call('POST', '/api/lrs', {
        lr: { lr_number: `M-${500 + i}`, lr_date: '2026-11-14', vehicle_number: 'RJ27GB7723', loading_station: 'Rajpura Dariba', delivery_station: 'Chittorgarh',
          consignor_name: S.a.name, consignee_name: S.b.name, charged_weight: 25, charged_weight_unit: 'MT', freight_amount: 12000 + i,
          billing_party_id: S.a.id, billing_party_name: S.a.name },
        materials: [{ description: 'Zinc concentrate', packages: 1 }], finalize: true,
      });
      lines.push({ lr_id: lr.id });
    }
    const inv = await call('POST', '/api/invoices', { party_id: S.a.id, auto_number: true, lines });
    const doc = invoiceDoc(forDoc(inv));
    const items = (doc.content as any[]).find((c) => c.table?.headerRows === 1);
    assert.ok(items, 'item table repeats its header on every page');
    const rows = items.table.body.filter((r: any[]) => r.length === 15 && /^\d+$/.test(String(r[0].text)));
    assert.equal(rows.length, 26, 'one row per LR');
    rows.forEach((r: any[], i: number) => {
      assert.equal(r[2].text, `M-${500 + i}`);
      assert.equal(String(r[9].text), money(12000 + i));
      assert.equal(String(r[14].text), money(12000 + i));
    });
    const r = await render(doc, 'invoice-multipage');
    assert.ok(r.pages >= 2, `expected several pages, got ${r.pages}`);
    // either the closing block sits at the bottom of the last page, or (when it did not fit under the
    // last rows) the table is completed to the bottom of its page and the closing block starts the next one
    assert.ok(r.mode === 'closing' ? r.bottomGap! < 16 : r.mode === 'table', `fit mode ${r.mode}, gap ${r.bottomGap}`);
  });

  it('Old invoice (snapshot stored as a JSON string, as on the online database) still prints company & bank details', async () => {
    await db.query(`update invoices set company_snapshot = to_jsonb(company_snapshot::text) where id = $1`, [S.inv.id]);
    const inv = await call('GET', `/api/invoices/${S.inv.id}`);
    assert.equal(typeof inv.company_snapshot, 'string');
    const r = await render(invoiceDoc(forDoc(inv)), 'invoice-old-snapshot');
    assert.ok(r.text.includes('TEST ROADLINES') && r.text.includes('123456789012'));
  });

  it('Receipt, credit note, ledger and reports carry company details on A4', async () => {
    const co = S.settings;
    const pay = await call('POST', '/api/payments', { party_id: S.a.id, amount: 30000, tds_amount: 500, mode: 'Cheque', reference_no: 'CHQ 112233', allocations: [{ invoice_id: S.inv.id, amount: 30500 }] });
    const rr = await render(receiptDoc(pay, co, { logo: S.logo }), 'receipt');
    assert.equal(rr.pages, 1);
    assert.ok(rr.bottomGap !== null && rr.bottomGap < 16, `receipt fills the page (gap ${rr.bottomGap})`);
    assert.ok(rr.text.includes('08AABCT1234Q1Z5') && rr.text.includes('Rupees Thirty Thousand Only'));
    const note = await call('POST', '/api/notes', { note_type: 'credit', party_id: S.a.id, invoice_id: S.inv.id, reason: 'Shortage deduction', taxable_value: 500 });
    const rn = await render(noteDoc({ ...note, invoice_number: S.inv.invoice_number }, co), 'credit-note');
    assert.equal(rn.pages, 1);
    assert.ok(rn.bottomGap !== null && rn.bottomGap < 16);
    const ledger = await call('GET', `/api/ledger/party/${S.a.id}`);
    const rl = await render(ledgerDoc(ledger, co, 'party', { logo: S.logo }), 'party-ledger');
    assert.ok(rl.pages >= 1 && rl.text.includes('PARTY LEDGER STATEMENT') && rl.text.includes('Rajpura Dariba'));
    for (const key of ['lr_register', 'expenses', 'trip_profit', 'vendor_payable', 'detention']) {
      const rep = await call('GET', `/api/reports/${key}`);
      const rr2 = await render(reportDoc(rep.title, 'All dates', rep.columns, rep.rows, rep.totals, co, rep.note, { logo: S.logo }), `report-${key.replace(/_/g, '-')}`);
      assert.ok(rr2.pages >= 1 && rr2.text.includes('TEST ROADLINES') && rr2.text.includes('08AABCT1234Q1Z5'), key);
    }
    const det = await call('GET', '/api/reports/detention');
    assert.equal(det.rows.length, 1);
    assert.equal(Number(det.rows[0].claimed), 4000);
  });
});
