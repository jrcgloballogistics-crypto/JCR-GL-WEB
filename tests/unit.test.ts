import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { amountInWords, computeTax, taxTypeForStates } from '../shared/money.js';
import { cleanGstin, formatVehicleNo, GSTIN_RE, normalizeVehicleNo } from '../shared/india.js';
import { dmy, money } from '../shared/format.js';
import { LATEST_MIGRATION } from '../server/schema.js';
import { listMigrations } from '../server/migrate.js';
import { computeDetention, hoursText, waitingHours } from '../shared/detention.js';
import { companyForDocument, parseSnapshot } from '../shared/company.js';

describe('GST & amounts', () => {
  it('reproduces invoice no. 383 (15000 + 9% + 9% = 17700)', () => {
    const t = computeTax(15000, 'intra', { cgst: 9, sgst: 9, igst: 18 });
    assert.equal(t.cgst_amount, 1350);
    assert.equal(t.sgst_amount, 1350);
    assert.equal(t.grand_total, 17700);
    assert.equal(amountInWords(17700), 'Rupees Seventeen Thousand Seven Hundred Only');
  });
  it('IGST for other states, rounding to the rupee with round-off', () => {
    const t = computeTax(1234.56, 'inter', { cgst: 9, sgst: 9, igst: 18 });
    assert.equal(t.igst_amount, 222.22);
    assert.equal(t.grand_total, 1457);
    assert.equal(t.round_off, 0.22);
  });
  it('RCM and exempt invoices carry no GST', () => {
    assert.equal(computeTax(5000, 'rcm', { cgst: 9, sgst: 9, igst: 18 }).grand_total, 5000);
    assert.equal(computeTax(5000, 'exempt', { cgst: 9, sgst: 9, igst: 18 }).grand_total, 5000);
  });
  it('intra/inter decided by state code', () => {
    assert.equal(taxTypeForStates('08', '08'), 'intra');
    assert.equal(taxTypeForStates('08', '27'), 'inter');
  });
  it('Indian number words (lakh / crore, paise)', () => {
    assert.equal(amountInWords(8530959), 'Rupees Eighty Five Lakh Thirty Thousand Nine Hundred Fifty Nine Only');
    assert.equal(amountInWords(12500000.5), 'Rupees One Crore Twenty Five Lakh and Fifty Paise Only');
    assert.equal(amountInWords(0), 'Rupees Zero Only');
  });
});

describe('Indian formats & validation', () => {
  it('cleans GSTIN text exactly as found in the Excel sheet', () => {
    assert.equal(cleanGstin('GSTIN/UIN : 27BNLPK2192N1ZE'), '27BNLPK2192N1ZE');
    assert.equal(cleanGstin('GSTIN NO:  24AAACE1741P1ZN'), '24AAACE1741P1ZN');
    assert.equal(cleanGstin(' GSTIN/UIN 08ABBCS6927M1ZS'), '08ABBCS6927M1ZS');
    assert.ok(GSTIN_RE.test('08CGYPJ6030P1ZJ'));
    assert.ok(!GSTIN_RE.test('08CGYPJ6030P1Z'));
  });
  it('normalises and formats vehicle numbers', () => {
    assert.equal(normalizeVehicleNo('rj 27 gb-7723'), 'RJ27GB7723');
    assert.equal(formatVehicleNo('RJ27GB7723'), 'RJ 27 GB 7723');
    assert.equal(normalizeVehicleNo('  RJ19GH6928 '), 'RJ19GH6928');
  });
  it('DD-MM-YYYY and Indian digit grouping', () => {
    assert.equal(dmy('2026-11-13'), '13-11-2026');
    assert.equal(money(8530959), '85,30,959.00');
  });
});

describe('Deployment safety', () => {
  it('LATEST_MIGRATION matches the newest file in supabase/migrations', () => {
    assert.equal(LATEST_MIGRATION, listMigrations().at(-1),
      'Update LATEST_MIGRATION in server/schema.ts when you add a migration');
  });
});

describe('Detention calculation', () => {
  const rules = { free_hours: 24, grace_hours: 0, min_hours: 0, basis: 'hour' as const, rate_per_hour: 100, rate_per_day: 2000 };
  const rep = '2026-11-10T04:30:00.000Z'; // 10 Nov 10:00 IST
  const unl = '2026-11-12T10:30:00.000Z'; // 12 Nov 16:00 IST
  it('the worked example: 54 h waiting, 24 h free → 30 h chargeable', () => {
    const r = computeDetention(rep, unl, rules)!;
    assert.equal(r.total_hours, 54);
    assert.equal(r.chargeable_hours, 30);
    assert.equal(r.amount, 3000); // 30 h × ₹100
    const d = computeDetention(rep, unl, { ...rules, basis: 'day' })!;
    assert.equal(d.units, 2); // 30 h → 2 days (part day counts)
    assert.equal(d.amount, 4000);
  });
  it('free time, grace period and minimum chargeable duration', () => {
    assert.equal(computeDetention(rep, '2026-11-11T04:30:00.000Z', rules)!.amount, 0); // exactly 24 h
    assert.equal(computeDetention(rep, '2026-11-11T06:30:00.000Z', { ...rules, grace_hours: 2 })!.amount, 0); // 26 h, within grace
    assert.equal(computeDetention(rep, '2026-11-11T07:00:00.000Z', { ...rules, grace_hours: 2 })!.chargeable_hours, 3); // 26.5 h → 2.5 → 3 h
    assert.equal(computeDetention(rep, '2026-11-11T05:30:00.000Z', { ...rules, min_hours: 6 })!.chargeable_hours, 6); // 1 h → minimum 6 h
  });
  it('unloading before reporting is rejected; missing times give no result', () => {
    assert.throws(() => computeDetention(unl, rep, rules), /cannot be earlier/);
    assert.equal(computeDetention(null, unl, rules), null);
    assert.equal(waitingHours(rep, ''), null);
    assert.equal(hoursText(54), '54 h (2 days 6 h)');
  });
  it('company details for documents: snapshot wins, gaps filled from current settings', () => {
    const current = { company_name: 'NEW NAME', bank_account_no: '111', bank_upi_id: 'x@upi', gstin: '08AAA' };
    const co = companyForDocument(current, JSON.stringify(JSON.stringify({ company_name: 'OLD NAME', bank_account_no: '', gstin: '08AAA' })));
    assert.equal(co.company_name, 'OLD NAME');   // as issued
    assert.equal(co.bank_account_no, '111');     // missing on the old document → current
    assert.equal(co.bank_upi_id, 'x@upi');
    assert.equal(parseSnapshot('not json'), null);
  });
});
