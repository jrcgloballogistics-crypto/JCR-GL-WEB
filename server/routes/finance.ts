import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { bad, body, conflict, dateQ, like, notFound, qp, Where, zs } from '../http.js';
import { insertRow } from './masters.js';
import { companySnapshot } from './settings.js';
import { amountInWords, computeTax, round2, taxTypeForStates, num, type TaxType } from '../../shared/money.js';
import { computeDetention, detentionDescription, detentionRules } from '../../shared/detention.js';

/** ISO date-time (from the browser's date & time picker); blank = not entered */
const dateTime = () => z.preprocess((v) => (v === '' ? null : v),
  z.string().refine((x) => Number.isFinite(Date.parse(x)), 'must be a date and time').nullable().optional());

const taxTypeEnum = z.enum(['intra', 'inter', 'rcm', 'exempt']);

// ======================================================================
// INVOICES
// ======================================================================
const lineSchema = z.object({
  lr_id: zs.uuid(),
  description: zs.text(),
  hsn_sac: zs.text(),
  from_station: zs.text(),
  to_station: zs.text(),
  vehicle_number: zs.text(),
  lr_number: zs.text(),
  lr_date: zs.date(),
  material: zs.text(),
  charged_weight: zs.num(),
  weight_unit: z.preprocess((v) => (v === '' ? null : v), z.enum(['KG', 'MT']).nullable().optional()), // blank unit = none
  rate: zs.money(),
  freight_amount: zs.money(),
  loading_charges: zs.money(),
  unloading_charges: zs.money(),
  other_charges: zs.money(),
  // reporting at / unloading at the unloading point (for detention claims)
  reporting_at: dateTime(),
  unloading_at: dateTime(),
  // detention claim line
  line_type: z.enum(['standard', 'detention']).default('standard'),
  detention_charges: zs.money(),
  detention_lr_id: zs.uuid(),
  detention_adjustment_reason: zs.text(),
});

const invoiceSchema = z.object({
  invoice_number: zs.text(),
  auto_number: z.boolean().default(false),
  invoice_date: zs.date(),
  due_date: zs.date(),
  party_id: z.string().uuid({ message: 'Select the billing party' }),
  party_name: zs.text(),
  party_address: zs.text(),
  party_gstin: zs.text(),
  party_state: zs.text(),
  party_state_code: zs.text(),
  vendor_code: zs.text(),
  place_of_supply: zs.text(),
  tax_type: taxTypeEnum.optional(),
  cgst_rate: zs.num(),
  sgst_rate: zs.num(),
  igst_rate: zs.num(),
  payment_terms: zs.text(),
  notes: zs.text(),
  lines: z.array(lineSchema).min(1, 'Add at least one LR or line').max(500),
});

type InvoiceInput = z.infer<typeof invoiceSchema>;

type LineInput = InvoiceInput['lines'][number];

/**
 * A detention claim line. The calculation is redone here from the saved detention rules, so the
 * invoice always records what the rules give; the claimed amount may differ only with a reason.
 */
async function detentionLine(t: Db, l: LineInput, label: string, lrTimes: Map<string, { reporting_at?: string | null; unloading_at?: string | null }>,
  rules: ReturnType<typeof detentionRules>) {
  let lrNumber: string | null = null;
  let vehicle: string | null = l.vehicle_number ?? null;
  if (l.detention_lr_id) {
    if (!lrTimes.has(l.detention_lr_id)) throw bad(`${label}: the detention claim must refer to an LR on this invoice.`);
    const lr = await t.one<{ lr_number: string; vehicle_number: string | null }>(`select lr_number, vehicle_number from lrs where id = $1`, [l.detention_lr_id]);
    lrNumber = lr?.lr_number ?? null;
    vehicle = vehicle ?? lr?.vehicle_number ?? null;
  }
  const times = l.detention_lr_id ? lrTimes.get(l.detention_lr_id)! : {};
  const reporting = l.reporting_at ?? times.reporting_at ?? null;
  const unloading = l.unloading_at ?? times.unloading_at ?? null;
  if (!reporting || !unloading) throw bad(`${label}: enter the reporting and unloading date/time to claim detention.`);
  const calc = computeDetention(reporting, unloading, rules);
  if (!calc) throw bad(`${label}: reporting / unloading date-time is not valid.`);
  const claimed = round2(num(l.detention_charges));
  if (!(claimed > 0)) throw bad(`${label}: enter the detention amount to claim.`);
  const adjusted = Math.abs(claimed - calc.amount) > 0.009;
  if (adjusted && !l.detention_adjustment_reason) {
    throw bad(`${label}: the claimed detention ₹${claimed} differs from the calculated ₹${calc.amount}. Give a reason for the adjustment.`);
  }
  return {
    lr_id: null, line_type: 'detention', reporting_at: reporting, unloading_at: unloading,
    freight_amount: 0, loading_charges: 0, unloading_charges: 0, other_charges: 0, detention_charges: claimed,
    detention_lr_id: l.detention_lr_id ?? null, detention_lr_number: lrNumber,
    detention_total_hours: calc.total_hours, detention_free_hours: calc.free_hours, detention_chargeable_hours: calc.chargeable_hours,
    detention_basis: calc.basis, detention_units: calc.units, detention_rate: calc.rate, detention_calculated_amount: calc.amount,
    detention_adjustment_reason: adjusted ? l.detention_adjustment_reason : null,
    description: l.description || detentionDescription(lrNumber, calc),
    lr_number: null, lr_date: null, vehicle_number: vehicle,
  };
}

async function buildInvoice(t: Db, d: InvoiceInput, invoiceId?: string) {
  const settings = await t.one(`select * from company_settings where id = 1`);
  const party = await t.one(`select * from parties where id = $1`, [d.party_id]);
  if (!party) throw bad('Billing party not found');

  const lines: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  const rules = detentionRules(settings);
  // reporting / unloading times entered on the LR lines of this invoice (detention lines may refer to them)
  const lrTimes = new Map(d.lines.filter((l) => l.lr_id && l.line_type !== 'detention').map((l) => [l.lr_id!, { reporting_at: l.reporting_at, unloading_at: l.unloading_at }]));
  for (const [i, l] of d.lines.entries()) {
    const line: Record<string, unknown> = { ...l, line_no: i + 1 };
    const label = `Line ${i + 1}`;
    if (l.reporting_at && l.unloading_at && Date.parse(l.unloading_at) < Date.parse(l.reporting_at)) {
      throw bad(`${label}: unloading date/time cannot be earlier than the reporting date/time.`);
    }
    if (l.line_type === 'detention') {
      Object.assign(line, await detentionLine(t, l, label, lrTimes, rules));
    } else if (l.lr_id) {
      if (seen.has(l.lr_id)) throw bad('The same LR is added twice');
      seen.add(l.lr_id);
      const lr = await t.one(
        `select l.*, (select array_agg(m.description order by m.sr_no) from lr_materials m where m.lr_id = l.id) as materials
         from lrs l where l.id = $1 for update`, [l.lr_id]);
      const mats: string[] = [...new Set<string>(lr?.materials ?? [])];
      if (lr) lr.material = mats.length > 3 ? `${mats.slice(0, 2).join(', ')} & ${mats.length - 2} more` : mats.join(', ');
      if (!lr) throw bad(`LR in line ${i + 1} not found`);
      if (lr.status === 'cancelled') throw bad(`LR ${lr.lr_number} is cancelled and cannot be billed`);
      if (lr.status !== 'final') throw bad(`LR ${lr.lr_number} is a draft. Finalise it before billing.`);
      if (lr.billing_party_id && lr.billing_party_id !== d.party_id) {
        throw bad(`LR ${lr.lr_number} is set to be billed to ${lr.billing_party_name}, not ${party.name}. Change its billing party first.`);
      }
      const billed = await t.one(`select i.invoice_number from invoice_lrs il join invoices i on i.id = il.invoice_id
                                  where il.lr_id = $1 and il.is_active and ($2::uuid is null or il.invoice_id <> $2)`, [l.lr_id, invoiceId ?? null]);
      if (billed) throw conflict(`LR ${lr.lr_number} is already billed on invoice ${billed.invoice_number}`, 'already_billed');
      Object.assign(line, {
        lr_number: lr.lr_number, lr_date: lr.lr_date, vehicle_number: lr.vehicle_number,
        from_station: l.from_station ?? lr.loading_station, to_station: l.to_station ?? lr.delivery_station,
        material: l.material ?? lr.material,
        charged_weight: l.charged_weight ?? lr.charged_weight, weight_unit: l.weight_unit ?? lr.charged_weight_unit,
        rate: l.rate ?? lr.rate_per_mt,
      });
      const noAmounts = [l.freight_amount, l.loading_charges, l.unloading_charges, l.other_charges].every((x) => x === null || x === undefined);
      if (noAmounts) {
        Object.assign(line, {
          freight_amount: lr.freight_amount, loading_charges: lr.loading_charges,
          unloading_charges: lr.unloading_charges, other_charges: lr.other_charges,
        });
      }
    }
    for (const k of ['freight_amount', 'loading_charges', 'unloading_charges', 'other_charges', 'detention_charges']) line[k] = round2(num(line[k]));
    line.amount = round2(num(line.freight_amount) + num(line.loading_charges) + num(line.unloading_charges) + num(line.other_charges) + num(line.detention_charges));
    line.hsn_sac = line.hsn_sac ?? settings!.default_sac_code;
    if (!line.description) line.description = line.lr_id ? 'Freight / transportation charges' : null;
    if (!(line.amount as number > 0)) throw bad(`Line ${i + 1}${line.lr_number ? ` (LR ${line.lr_number})` : ''} has no amount. Enter freight / charges.`);
    delete line.lr_date_override;
    lines.push(line);
  }

  const stateCode = d.party_state_code ?? party.state_code;
  const taxType: TaxType = d.tax_type ?? taxTypeForStates(settings!.state_code, stateCode);
  const rates = {
    cgst: d.cgst_rate ?? Number(settings!.cgst_rate),
    sgst: d.sgst_rate ?? Number(settings!.sgst_rate),
    igst: d.igst_rate ?? Number(settings!.igst_rate),
  };
  const taxable = round2(lines.reduce((s, l) => s + (l.amount as number), 0));
  const tax = computeTax(taxable, taxType, rates);
  const invoiceDate = d.invoice_date ?? (await t.one<{ d: string }>(`select (now() at time zone 'Asia/Kolkata')::date::text d`))!.d;
  const dueDate = d.due_date ?? (await t.one<{ d: string }>(`select ($1::date + $2::int)::text d`, [invoiceDate, settings!.invoice_due_days]))!.d;

  const header = {
    invoice_date: invoiceDate,
    due_date: dueDate,
    party_id: d.party_id,
    party_name: d.party_name ?? party.name,
    party_address: d.party_address ?? party.billing_address ?? party.address,
    party_gstin: d.party_gstin ?? party.gstin,
    party_state: d.party_state ?? party.state,
    party_state_code: stateCode,
    vendor_code: d.vendor_code,
    place_of_supply: d.place_of_supply ?? party.state,
    tax_type: taxType,
    taxable_value: tax.taxable,
    cgst_rate: tax.cgst_rate, cgst_amount: tax.cgst_amount,
    sgst_rate: tax.sgst_rate, sgst_amount: tax.sgst_amount,
    igst_rate: tax.igst_rate, igst_amount: tax.igst_amount,
    round_off: tax.round_off,
    grand_total: tax.grand_total,
    amount_in_words: amountInWords(tax.grand_total),
    payment_terms: d.payment_terms ?? settings!.payment_terms,
    notes: d.notes,
    company_snapshot: JSON.stringify(await companySnapshot(t)),
  };
  return { header, lines };
}

export async function loadInvoice(db: Db, id: string) {
  const inv = await db.one(`select i.*, (i.grand_total + i.debit_total - i.credit_total - i.amount_paid) as balance from invoices i where i.id = $1`, [id]);
  if (!inv) throw notFound('Invoice');
  const [lines, allocations, notes] = await Promise.all([
    db.query(`select * from invoice_lrs where invoice_id = $1 order by line_no`, [id]),
    db.query(`select a.amount, p.id as payment_id, p.receipt_number, p.payment_date, p.mode, p.reference_no, p.status
              from payment_allocations a join payments p on p.id = a.payment_id where a.invoice_id = $1 order by p.payment_date`, [id]),
    db.query(`select * from party_notes where invoice_id = $1 order by note_date`, [id]),
  ]);
  return { ...inv, lines, allocations, party_notes: notes };
}

export function invoiceRoutes(db: Db) {
  const app = new Hono();

  app.get('/', async (c) => {
    const w = new Where();
    const q = qp(c, 'q');
    if (q) w.add((p) => { const x = p(like(q)); return `(i.invoice_number ilike ${x} or i.party_name ilike ${x} or i.party_gstin ilike ${x}
      or exists (select 1 from invoice_lrs il where il.invoice_id = i.id and (il.lr_number ilike ${x} or il.vehicle_number ilike ${x})))`; });
    const party = qp(c, 'party_id'); if (party) w.add((p) => `i.party_id = ${p(party)}`);
    const status = qp(c, 'status'); if (status) w.add((p) => `i.status = ${p(status)}::invoice_status`);
    const from = dateQ(c, 'from'); if (from) w.add((p) => `i.invoice_date >= ${p(from)}`);
    const to = dateQ(c, 'to'); if (to) w.add((p) => `i.invoice_date <= ${p(to)}`);
    if (qp(c, 'outstanding') === '1') w.add(() => `i.status = 'issued' and i.grand_total + i.debit_total - i.credit_total - i.amount_paid > 0.009`);
    const pageSize = Math.min(Math.max(Number(qp(c, 'pageSize') ?? 50), 1), 5000);
    const page = Math.max(Number(qp(c, 'page') ?? 0), 0);
    const rows = await db.query(
      `select i.id, i.invoice_number, i.invoice_date, i.due_date, i.status, i.party_id, i.party_name, i.party_gstin, i.tax_type,
              i.taxable_value, i.cgst_amount, i.sgst_amount, i.igst_amount, i.grand_total, i.amount_paid, i.credit_total, i.debit_total,
              (i.grand_total + i.debit_total - i.credit_total - i.amount_paid) as balance,
              (select count(*)::int from invoice_lrs il where il.invoice_id = i.id) as line_count,
              (select string_agg(il.lr_number, ', ' order by il.line_no) from invoice_lrs il where il.invoice_id = i.id) as lr_numbers,
              count(*) over()::int as _total
       from invoices i ${w.sql} order by i.invoice_date desc, i.created_at desc limit ${pageSize} offset ${page * pageSize}`, w.params);
    const count = rows.length ? rows[0]._total : 0;
    rows.forEach((r) => delete r._total);
    return c.json({ rows, count });
  });

  app.get('/open', async (c) => {
    const party = qp(c, 'party_id');
    if (!party) throw bad('party_id is required');
    return c.json(await db.query(
      `select id, invoice_number, invoice_date, due_date, grand_total, amount_paid, credit_total, debit_total,
              (grand_total + debit_total - credit_total - amount_paid) as balance
       from invoices where party_id = $1 and status = 'issued' and grand_total + debit_total - credit_total - amount_paid > 0.009
       order by invoice_date, invoice_number`, [party]));
  });

  app.get('/:id', async (c) => c.json(await loadInvoice(db, c.req.param('id'))));

  app.post('/', async (c) => {
    const d = await body(c, invoiceSchema);
    const id = await db.tx(async (t) => {
      const { header, lines } = await buildInvoice(t, d);
      let number = d.invoice_number;
      if (!number) {
        if (!d.auto_number) throw bad('Invoice number is required (or use automatic numbering)');
        number = (await t.one<{ n: string }>(`select public.take_document_number('invoice') n`))!.n;
      }
      const inv = await insertRow(t, 'invoices', { ...header, invoice_number: number, status: 'issued' });
      for (const l of lines) await insertRow(t, 'invoice_lrs', { ...l, invoice_id: inv!.id });
      return inv!.id as string;
    });
    return c.json(await loadInvoice(db, id), 201);
  });

  app.put('/:id', async (c) => {
    const id = c.req.param('id');
    const d = await body(c, invoiceSchema);
    await db.tx(async (t) => {
      const cur = await t.one(`select * from invoices where id = $1 for update`, [id]);
      if (!cur) throw notFound('Invoice');
      if (cur.status === 'cancelled') throw conflict('A cancelled invoice cannot be edited.');
      const paid = await t.one(`select 1 from payment_allocations a join payments p on p.id = a.payment_id where a.invoice_id = $1 and p.status = 'active' limit 1`, [id]);
      if (paid) throw conflict('This invoice has payments recorded. Cancel/re-allocate those receipts before editing, or issue a credit/debit note.');
      const notes = await t.one(`select 1 from party_notes where invoice_id = $1 and status = 'active' limit 1`, [id]);
      if (notes) throw conflict('This invoice has credit/debit notes. Cancel them before editing.');
      await t.query(`delete from invoice_lrs where invoice_id = $1`, [id]);
      const { header, lines } = await buildInvoice(t, d, id);
      const number = d.invoice_number ?? cur.invoice_number;
      const cols = { ...header, invoice_number: number };
      const keys = Object.keys(cols);
      await t.query(`update invoices set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`,
        [id, ...keys.map((k) => (cols as any)[k])]);
      for (const l of lines) await insertRow(t, 'invoice_lrs', { ...l, invoice_id: id });
    });
    return c.json(await loadInvoice(db, id));
  });

  app.post('/:id/cancel', async (c) => {
    const id = c.req.param('id');
    const { reason } = await body(c, z.object({ reason: zs.reqText('reason') }));
    const r = await db.one(`update invoices set status = 'cancelled', cancel_reason = $2 where id = $1 and status <> 'cancelled' returning id`, [id, reason]);
    if (!r) throw conflict('Invoice not found or already cancelled');
    return c.json(await loadInvoice(db, id));
  });

  return app;
}

// ======================================================================
// CREDIT / DEBIT NOTES
// ======================================================================
const noteSchema = z.object({
  note_type: z.enum(['credit', 'debit']),
  note_number: zs.text(),
  auto_number: z.boolean().default(true),
  note_date: zs.date(),
  party_id: z.string().uuid({ message: 'Select the party' }),
  invoice_id: zs.uuid(),
  reason: zs.reqText('reason'),
  taxable_value: z.coerce.number().positive('Amount must be more than 0'),
  tax_type: taxTypeEnum.optional(),
});

export function noteRoutes(db: Db) {
  const app = new Hono();

  app.get('/', async (c) => {
    const w = new Where();
    const party = qp(c, 'party_id'); if (party) w.add((p) => `n.party_id = ${p(party)}`);
    const type = qp(c, 'type'); if (type) w.add((p) => `n.note_type = ${p(type)}`);
    const from = dateQ(c, 'from'); if (from) w.add((p) => `n.note_date >= ${p(from)}`);
    const to = dateQ(c, 'to'); if (to) w.add((p) => `n.note_date <= ${p(to)}`);
    return c.json(await db.query(
      `select n.*, i.invoice_number from party_notes n left join invoices i on i.id = n.invoice_id ${w.sql} order by n.note_date desc, n.created_at desc limit 1000`, w.params));
  });

  app.get('/:id', async (c) => {
    const n = await db.one(`select n.*, i.invoice_number, i.invoice_date from party_notes n left join invoices i on i.id = n.invoice_id where n.id = $1`, [c.req.param('id')]);
    if (!n) throw notFound('Note');
    return c.json(n);
  });

  app.post('/', async (c) => {
    const d = await body(c, noteSchema);
    const id = await db.tx(async (t) => {
      const settings = await t.one(`select * from company_settings where id = 1`);
      const party = await t.one(`select * from parties where id = $1`, [d.party_id]);
      if (!party) throw bad('Party not found');
      let rates = { cgst: Number(settings!.cgst_rate), sgst: Number(settings!.sgst_rate), igst: Number(settings!.igst_rate) };
      let taxType: TaxType = d.tax_type ?? taxTypeForStates(settings!.state_code, party.state_code);
      if (d.invoice_id) {
        const inv = await t.one(`select * from invoices where id = $1`, [d.invoice_id]);
        if (!inv) throw bad('Invoice not found');
        if (inv.party_id !== d.party_id) throw bad('The invoice belongs to a different party');
        taxType = d.tax_type ?? inv.tax_type;
        rates = { cgst: Number(inv.cgst_rate), sgst: Number(inv.sgst_rate), igst: Number(inv.igst_rate) };
      }
      const tax = computeTax(d.taxable_value, taxType, rates, false);
      const number = d.note_number ?? (await t.one<{ n: string }>(`select public.take_document_number($1) n`, [d.note_type + '_note']))!.n;
      const row = await insertRow(t, 'party_notes', {
        note_type: d.note_type, note_number: number, note_date: d.note_date ?? undefined, party_id: d.party_id, party_name: party.name,
        invoice_id: d.invoice_id, reason: d.reason, taxable_value: tax.taxable, cgst_amount: tax.cgst_amount,
        sgst_amount: tax.sgst_amount, igst_amount: tax.igst_amount, total: tax.grand_total,
      });
      return row!.id as string;
    });
    return c.json(await db.one(`select * from party_notes where id = $1`, [id]), 201);
  });

  app.post('/:id/cancel', async (c) => {
    const { reason } = await body(c, z.object({ reason: zs.reqText('reason') }));
    const r = await db.one(`update party_notes set status = 'cancelled', cancel_reason = $2, cancelled_at = now() where id = $1 and status = 'active' returning *`,
      [c.req.param('id'), reason]);
    if (!r) throw conflict('Note not found or already cancelled');
    return c.json(r);
  });

  return app;
}

// ======================================================================
// PAYMENT RECEIPTS
// ======================================================================
export const PAYMENT_MODES = ['Cash', 'Bank Transfer', 'UPI', 'Cheque', 'NEFT/RTGS', 'Other'] as const;

const paymentSchema = z.object({
  receipt_number: zs.text(),
  auto_number: z.boolean().default(true),
  payment_date: zs.date(),
  party_id: z.string().uuid({ message: 'Select the party' }),
  amount: z.coerce.number().positive('Amount must be more than 0').max(1e12),
  tds_amount: z.coerce.number().min(0).default(0),
  mode: z.enum(PAYMENT_MODES),
  reference_no: zs.text(),
  notes: zs.text(),
  lr_id: zs.uuid(),
  allocations: z.array(z.object({ invoice_id: z.string().uuid(), amount: z.coerce.number().positive() })).max(500).default([]),
  force: z.boolean().default(false),
});

export async function loadPayment(db: Db, id: string) {
  const p = await db.one(`select p.*, (p.amount + p.tds_amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0)) as unallocated
                          from payments p where p.id = $1`, [id]);
  if (!p) throw notFound('Receipt');
  const allocations = await db.query(
    `select a.*, i.invoice_number, i.invoice_date, i.grand_total from payment_allocations a join invoices i on i.id = a.invoice_id
     where a.payment_id = $1 order by i.invoice_date`, [id]);
  return { ...p, allocations };
}

async function writeAllocations(t: Db, paymentId: string, d: z.infer<typeof paymentSchema>) {
  const total = round2(d.allocations.reduce((s, a) => s + a.amount, 0));
  if (total > round2(d.amount + d.tds_amount) + 0.005) throw bad(`Allocated ₹${total} is more than the receipt amount + TDS (₹${round2(d.amount + d.tds_amount)})`);
  const ids = new Set<string>();
  for (const a of d.allocations) {
    if (ids.has(a.invoice_id)) throw bad('The same invoice is allocated twice');
    ids.add(a.invoice_id);
    const inv = await t.one(`select party_id, invoice_number, status from invoices where id = $1`, [a.invoice_id]);
    if (!inv) throw bad('Invoice not found');
    if (inv.party_id !== d.party_id) throw bad(`Invoice ${inv.invoice_number} belongs to a different party`);
    if (inv.status === 'cancelled') throw bad(`Invoice ${inv.invoice_number} is cancelled`);
  }
  await t.query(`delete from payment_allocations where payment_id = $1`, [paymentId]);
  for (const a of d.allocations) await insertRow(t, 'payment_allocations', { payment_id: paymentId, invoice_id: a.invoice_id, amount: round2(a.amount) });
}

export function paymentRoutes(db: Db) {
  const app = new Hono();

  app.get('/', async (c) => {
    const w = new Where();
    const q = qp(c, 'q');
    if (q) w.add((p) => { const x = p(like(q)); return `(p.receipt_number ilike ${x} or p.reference_no ilike ${x} or p.party_name ilike ${x})`; });
    const party = qp(c, 'party_id'); if (party) w.add((p) => `p.party_id = ${p(party)}`);
    const mode = qp(c, 'mode'); if (mode) w.add((p) => `p.mode = ${p(mode)}`);
    const status = qp(c, 'status'); if (status) w.add((p) => `p.status = ${p(status)}`);
    const from = dateQ(c, 'from'); if (from) w.add((p) => `p.payment_date >= ${p(from)}`);
    const to = dateQ(c, 'to'); if (to) w.add((p) => `p.payment_date <= ${p(to)}`);
    const pageSize = Math.min(Math.max(Number(qp(c, 'pageSize') ?? 50), 1), 5000);
    const page = Math.max(Number(qp(c, 'page') ?? 0), 0);
    const rows = await db.query(
      `select p.*, (p.amount + p.tds_amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0)) as unallocated,
              (select string_agg(i.invoice_number, ', ') from payment_allocations a join invoices i on i.id = a.invoice_id where a.payment_id = p.id) as invoice_numbers,
              count(*) over()::int as _total
       from payments p ${w.sql} order by p.payment_date desc, p.created_at desc limit ${pageSize} offset ${page * pageSize}`, w.params);
    const count = rows.length ? rows[0]._total : 0;
    rows.forEach((r) => delete r._total);
    return c.json({ rows, count });
  });

  app.get('/:id', async (c) => c.json(await loadPayment(db, c.req.param('id'))));

  app.post('/', async (c) => {
    const d = await body(c, paymentSchema);
    const id = await db.tx(async (t) => {
      const party = await t.one(`select name from parties where id = $1`, [d.party_id]);
      if (!party) throw bad('Party not found');
      if (!d.force) {
        const dup = await t.one(
          `select receipt_number, payment_date from payments where party_id = $1 and payment_date = $2 and amount = $3 and status = 'active'
             and ($4::text is null or reference_no is null) limit 1`,
          [d.party_id, d.payment_date ?? (await t.one<{ d: string }>(`select (now() at time zone 'Asia/Kolkata')::date::text d`))!.d, d.amount, d.reference_no]);
        if (dup) throw conflict(`A receipt of the same amount for this party on the same date already exists (${dup.receipt_number ?? 'no number'}). Save anyway?`, 'possible_duplicate');
      }
      const number = d.receipt_number ?? (d.auto_number ? (await t.one<{ n: string }>(`select public.take_document_number('payment') n`))!.n : null);
      const row = await insertRow(t, 'payments', {
        receipt_number: number, payment_date: d.payment_date ?? undefined, party_id: d.party_id, party_name: party.name, amount: d.amount,
        tds_amount: d.tds_amount, mode: d.mode, reference_no: d.reference_no, notes: d.notes, lr_id: d.lr_id,
      });
      await writeAllocations(t, row!.id as string, d);
      return row!.id as string;
    });
    return c.json(await loadPayment(db, id), 201);
  });

  app.put('/:id', async (c) => {
    const id = c.req.param('id');
    const d = await body(c, paymentSchema);
    await db.tx(async (t) => {
      const cur = await t.one(`select * from payments where id = $1 for update`, [id]);
      if (!cur) throw notFound('Receipt');
      if (cur.status === 'cancelled') throw conflict('A cancelled receipt cannot be edited.');
      const party = await t.one(`select name from parties where id = $1`, [d.party_id]);
      if (!party) throw bad('Party not found');
      // allocations first removed so amount changes are validated against the new set
      await t.query(`delete from payment_allocations where payment_id = $1`, [id]);
      await t.query(
        `update payments set receipt_number = coalesce($2, receipt_number), payment_date = coalesce($3, payment_date), party_id = $4, party_name = $5,
           amount = $6, tds_amount = $7, mode = $8, reference_no = $9, notes = $10, lr_id = $11 where id = $1`,
        [id, d.receipt_number, d.payment_date, d.party_id, party.name, d.amount, d.tds_amount, d.mode, d.reference_no, d.notes, d.lr_id]);
      await writeAllocations(t, id, d);
    });
    return c.json(await loadPayment(db, id));
  });

  app.post('/:id/cancel', async (c) => {
    const { reason } = await body(c, z.object({ reason: zs.reqText('reason') }));
    const r = await db.one(`update payments set status = 'cancelled', cancel_reason = $2 where id = $1 and status = 'active' returning id`, [c.req.param('id'), reason]);
    if (!r) throw conflict('Receipt not found or already cancelled');
    return c.json(await loadPayment(db, c.req.param('id')));
  });

  return app;
}
