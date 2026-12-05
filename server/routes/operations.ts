import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { bad, body, conflict, dateQ, like, notFound, qp, Where, zs } from '../http.js';
import { insertRow, updateRow } from './masters.js';
import { normalizeVehicleNo } from '../../shared/india.js';
import { round2 } from '../../shared/money.js';

// ======================================================================
// TRIPS
// ======================================================================
const tripSchema = z.object({
  trip_number: zs.text(),
  vehicle_id: zs.uuid(),
  vehicle_number: zs.text(),
  driver_id: zs.uuid(),
  driver_name: zs.text(),
  vendor_id: zs.uuid(),
  start_date: zs.date(),
  end_date: zs.date(),
  from_station: zs.text(),
  to_station: zs.text(),
  start_km: zs.num(),
  end_km: zs.num(),
  status: z.enum(['planned', 'in_transit', 'completed', 'cancelled']).default('planned'),
  notes: zs.text(),
  lr_ids: z.array(z.string().uuid()).optional(),
});

const TRIP_SELECT = `
  t.*, coalesce(r.revenue, 0) as revenue, coalesce(r.lr_count, 0) as lr_count, coalesce(e.expenses, 0) as expenses,
  coalesce(r.revenue, 0) - coalesce(e.expenses, 0) as profit
  from trips t
  left join lateral (select sum(coalesce(l.total_amount, 0)) as revenue, count(*)::int as lr_count from lrs l
                     where l.trip_id = t.id and l.status <> 'cancelled') r on true
  left join lateral (select sum(x.amount) as expenses from expenses x where x.trip_id = t.id) e on true`;

export function tripRoutes(db: Db) {
  const app = new Hono();

  app.get('/', async (c) => {
    const w = new Where();
    const q = qp(c, 'q');
    if (q) w.add((p) => { const x = p(like(q)); const v = p(like(normalizeVehicleNo(q))); return `(t.trip_number ilike ${x} or t.vehicle_number ilike ${v} or t.from_station ilike ${x} or t.to_station ilike ${x} or t.driver_name ilike ${x})`; });
    const vehicle = qp(c, 'vehicle_id'); if (vehicle) w.add((p) => `t.vehicle_id = ${p(vehicle)}`);
    const driver = qp(c, 'driver_id'); if (driver) w.add((p) => `t.driver_id = ${p(driver)}`);
    const status = qp(c, 'status'); if (status) w.add((p) => `t.status = ${p(status)}`);
    const from = dateQ(c, 'from'); if (from) w.add((p) => `coalesce(t.start_date, t.created_at::date) >= ${p(from)}`);
    const to = dateQ(c, 'to'); if (to) w.add((p) => `coalesce(t.start_date, t.created_at::date) <= ${p(to)}`);
    return c.json(await db.query(`select ${TRIP_SELECT} ${w.sql} order by coalesce(t.start_date, t.created_at::date) desc, t.created_at desc limit 2000`, w.params));
  });

  app.get('/:id', async (c) => {
    const id = c.req.param('id');
    const trip = await db.one(`select ${TRIP_SELECT} where t.id = $1`, [id]);
    if (!trip) throw notFound('Trip');
    const [lrs, expenseItems] = await Promise.all([
      db.query(`select id, lr_number, lr_date, status, consignor_name, consignee_name, loading_station, delivery_station, charged_weight,
                       charged_weight_unit, total_amount from lrs where trip_id = $1 order by lr_date`, [id]),
      db.query(`select x.*, v.name as vendor_name from expenses x left join vendors v on v.id = x.vendor_id where x.trip_id = $1 order by expense_date`, [id]),
    ]);
    return c.json({ ...trip, lrs, expense_items: expenseItems });
  });

  async function save(t: Db, d: z.infer<typeof tripSchema>, id?: string) {
    const { lr_ids, ...row } = d;
    if (row.driver_id && !row.driver_name) row.driver_name = (await t.one(`select name from drivers where id = $1`, [row.driver_id]))?.name ?? null;
    if (row.vehicle_id && !row.vehicle_number) row.vehicle_number = (await t.one(`select vehicle_number from vehicles where id = $1`, [row.vehicle_id]))?.vehicle_number ?? null;
    if (!row.vehicle_number) throw bad('Vehicle is required for a trip');
    let saved;
    if (id) {
      if (!row.trip_number) delete (row as any).trip_number;
      saved = await updateRow(t, 'trips', id, row);
      if (!saved) throw notFound('Trip');
    } else {
      if (!row.trip_number) row.trip_number = (await t.one<{ n: string }>(`select public.take_document_number('trip') n`))!.n;
      saved = await insertRow(t, 'trips', row);
    }
    if (lr_ids) {
      await t.query(`update lrs set trip_id = null where trip_id = $1 and not (id = any($2::uuid[]))`, [saved!.id, lr_ids]);
      if (lr_ids.length) await t.query(`update lrs set trip_id = $1 where id = any($2::uuid[])`, [saved!.id, lr_ids]);
    }
    return saved!.id as string;
  }

  app.post('/', async (c) => {
    const d = await body(c, tripSchema);
    const id = await db.tx((t) => save(t, d));
    return c.json(await db.one(`select ${TRIP_SELECT} where t.id = $1`, [id]), 201);
  });
  app.put('/:id', async (c) => {
    const d = await body(c, tripSchema);
    const id = await db.tx((t) => save(t, d, c.req.param('id')));
    return c.json(await db.one(`select ${TRIP_SELECT} where t.id = $1`, [id]));
  });
  app.delete('/:id', async (c) => {
    const id = c.req.param('id');
    await db.tx(async (t) => {
      const used = await t.one(`select (select count(*) from lrs where trip_id = $1)::int + (select count(*) from expenses where trip_id = $1)::int as n`, [id]);
      if (used!.n > 0) throw conflict('This trip has LRs or expenses linked. Unlink them first or mark the trip cancelled.');
      const r = await t.one(`delete from trips where id = $1 returning id`, [id]);
      if (!r) throw notFound('Trip');
    });
    return c.json({ ok: true });
  });

  return app;
}

// ======================================================================
// EXPENSES (incl. vendor bills = payment_type 'credit')
// ======================================================================
const expenseSchema = z.object({
  expense_date: zs.date(),
  category_id: z.string().uuid({ message: 'Select a category' }),
  amount: z.coerce.number().positive('Amount must be more than 0').max(1e12),
  payment_type: z.enum(['paid', 'credit']).default('paid'),
  payment_mode: zs.text(),
  vehicle_id: zs.uuid(),
  driver_id: zs.uuid(),
  trip_id: zs.uuid(),
  lr_id: zs.uuid(),
  vendor_id: zs.uuid(),
  bill_no: zs.text(),
  reference_no: zs.text(),
  due_date: zs.date(),
  notes: zs.text(),
});

const EXPENSE_SELECT = `x.*, c.name as category_name, v.name as vendor_name, ve.vehicle_number, t.trip_number, l.lr_number,
  coalesce((select sum(a.amount) from vendor_payment_allocations a join vendor_payments vp on vp.id = a.vendor_payment_id
            where a.expense_id = x.id and vp.status = 'active'), 0) as paid_amount
  from expenses x
  left join expense_categories c on c.id = x.category_id
  left join vendors v on v.id = x.vendor_id
  left join vehicles ve on ve.id = x.vehicle_id
  left join trips t on t.id = x.trip_id
  left join lrs l on l.id = x.lr_id`;

export function expenseRoutes(db: Db) {
  const app = new Hono();

  app.get('/', async (c) => {
    const w = new Where();
    const q = qp(c, 'q');
    if (q) w.add((p) => { const x = p(like(q)); return `(x.notes ilike ${x} or x.bill_no ilike ${x} or x.reference_no ilike ${x} or c.name ilike ${x} or v.name ilike ${x} or ve.vehicle_number ilike ${p(like(normalizeVehicleNo(q)))})`; });
    for (const f of ['vehicle_id', 'trip_id', 'vendor_id', 'category_id', 'lr_id', 'driver_id']) {
      const v = qp(c, f); if (v) w.add((p) => `x.${f} = ${p(v)}`);
    }
    const type = qp(c, 'payment_type'); if (type) w.add((p) => `x.payment_type = ${p(type)}`);
    const from = dateQ(c, 'from'); if (from) w.add((p) => `x.expense_date >= ${p(from)}`);
    const to = dateQ(c, 'to'); if (to) w.add((p) => `x.expense_date <= ${p(to)}`);
    if (qp(c, 'unpaid') === '1') w.add(() => `x.payment_type = 'credit' and x.amount - coalesce((select sum(a.amount) from vendor_payment_allocations a join vendor_payments vp on vp.id = a.vendor_payment_id where a.expense_id = x.id and vp.status = 'active'), 0) > 0.009`);
    const rows = await db.query(`select ${EXPENSE_SELECT} ${w.sql} order by x.expense_date desc, x.created_at desc limit 5000`, w.params);
    return c.json(rows);
  });

  app.get('/:id', async (c) => {
    const r = await db.one(`select ${EXPENSE_SELECT} where x.id = $1`, [c.req.param('id')]);
    if (!r) throw notFound('Expense');
    return c.json(r);
  });

  async function prepare(t: Db, d: z.infer<typeof expenseSchema>) {
    const cat = await t.one(`select name from expense_categories where id = $1`, [d.category_id]);
    if (!cat) throw bad('Expense category not found');
    if (d.payment_type === 'credit' && !d.vendor_id) throw bad('A credit (unpaid) bill needs a vendor');
    if (d.trip_id && !d.vehicle_id) d.vehicle_id = (await t.one(`select vehicle_id from trips where id = $1`, [d.trip_id]))?.vehicle_id ?? null;
    return { ...d, category: cat.name, payment_mode: d.payment_type === 'credit' ? null : d.payment_mode ?? 'Cash' };
  }

  app.post('/', async (c) => {
    const d = await body(c, expenseSchema);
    const id = await db.tx(async (t) => (await insertRow(t, 'expenses', await prepare(t, d)))!.id as string);
    return c.json(await db.one(`select ${EXPENSE_SELECT} where x.id = $1`, [id]), 201);
  });
  app.put('/:id', async (c) => {
    const d = await body(c, expenseSchema);
    const id = c.req.param('id');
    await db.tx(async (t) => { if (!(await updateRow(t, 'expenses', id, await prepare(t, d)))) throw notFound('Expense'); });
    return c.json(await db.one(`select ${EXPENSE_SELECT} where x.id = $1`, [id]));
  });
  app.delete('/:id', async (c) => {
    const r = await db.one(`delete from expenses where id = $1 returning id`, [c.req.param('id')]);
    if (!r) throw notFound('Expense');
    return c.json({ ok: true });
  });

  return app;
}

// ======================================================================
// VENDOR PAYMENTS
// ======================================================================
const vendorPaymentSchema = z.object({
  payment_number: zs.text(),
  payment_date: zs.date(),
  vendor_id: z.string().uuid({ message: 'Select the vendor' }),
  amount: z.coerce.number().positive('Amount must be more than 0'),
  mode: z.string().min(1).default('Bank Transfer'),
  reference_no: zs.text(),
  notes: zs.text(),
  allocations: z.array(z.object({ expense_id: z.string().uuid(), amount: z.coerce.number().positive() })).max(500).default([]),
});

async function loadVendorPayment(db: Db, id: string) {
  const p = await db.one(`select vp.*, v.name as vendor_name,
      vp.amount - coalesce((select sum(a.amount) from vendor_payment_allocations a where a.vendor_payment_id = vp.id), 0) as unallocated
    from vendor_payments vp join vendors v on v.id = vp.vendor_id where vp.id = $1`, [id]);
  if (!p) throw notFound('Vendor payment');
  const allocations = await db.query(`select a.*, x.bill_no, x.expense_date, x.category, x.amount as bill_amount from vendor_payment_allocations a
    join expenses x on x.id = a.expense_id where a.vendor_payment_id = $1`, [id]);
  return { ...p, allocations };
}

export function vendorPaymentRoutes(db: Db) {
  const app = new Hono();

  app.get('/', async (c) => {
    const w = new Where();
    const vendor = qp(c, 'vendor_id'); if (vendor) w.add((p) => `vp.vendor_id = ${p(vendor)}`);
    const from = dateQ(c, 'from'); if (from) w.add((p) => `vp.payment_date >= ${p(from)}`);
    const to = dateQ(c, 'to'); if (to) w.add((p) => `vp.payment_date <= ${p(to)}`);
    const q = qp(c, 'q'); if (q) w.add((p) => { const x = p(like(q)); return `(vp.payment_number ilike ${x} or vp.reference_no ilike ${x} or v.name ilike ${x})`; });
    return c.json(await db.query(
      `select vp.*, v.name as vendor_name,
              vp.amount - coalesce((select sum(a.amount) from vendor_payment_allocations a where a.vendor_payment_id = vp.id), 0) as unallocated
       from vendor_payments vp join vendors v on v.id = vp.vendor_id ${w.sql} order by vp.payment_date desc, vp.created_at desc limit 2000`, w.params));
  });

  app.get('/:id', async (c) => c.json(await loadVendorPayment(db, c.req.param('id'))));

  async function writeAlloc(t: Db, id: string, d: z.infer<typeof vendorPaymentSchema>) {
    const sum = round2(d.allocations.reduce((s, a) => s + a.amount, 0));
    if (sum > d.amount + 0.005) throw bad(`Allocated ₹${sum} is more than the payment ₹${d.amount}`);
    await t.query(`delete from vendor_payment_allocations where vendor_payment_id = $1`, [id]);
    for (const a of d.allocations) await insertRow(t, 'vendor_payment_allocations', { vendor_payment_id: id, expense_id: a.expense_id, amount: round2(a.amount) });
  }

  app.post('/', async (c) => {
    const d = await body(c, vendorPaymentSchema);
    const id = await db.tx(async (t) => {
      const { allocations: _a, ...row } = d;
      if (!row.payment_number) row.payment_number = (await t.one<{ n: string }>(`select public.take_document_number('vendor_payment') n`))!.n;
      const saved = await insertRow(t, 'vendor_payments', row);
      await writeAlloc(t, saved!.id as string, d);
      return saved!.id as string;
    });
    return c.json(await loadVendorPayment(db, id), 201);
  });

  app.put('/:id', async (c) => {
    const d = await body(c, vendorPaymentSchema);
    const id = c.req.param('id');
    await db.tx(async (t) => {
      const cur = await t.one(`select status from vendor_payments where id = $1 for update`, [id]);
      if (!cur) throw notFound('Vendor payment');
      if (cur.status === 'cancelled') throw conflict('A cancelled payment cannot be edited');
      await t.query(`delete from vendor_payment_allocations where vendor_payment_id = $1`, [id]);
      const { allocations: _a, ...row } = d;
      if (!row.payment_number) delete (row as any).payment_number;
      await updateRow(t, 'vendor_payments', id, row);
      await writeAlloc(t, id, d);
    });
    return c.json(await loadVendorPayment(db, id));
  });

  app.post('/:id/cancel', async (c) => {
    const { reason } = await body(c, z.object({ reason: zs.reqText('reason') }));
    const r = await db.one(`update vendor_payments set status = 'cancelled', cancel_reason = $2, cancelled_at = now() where id = $1 and status = 'active' returning id`,
      [c.req.param('id'), reason]);
    if (!r) throw conflict('Payment not found or already cancelled');
    return c.json(await loadVendorPayment(db, c.req.param('id')));
  });

  return app;
}

// ======================================================================
// LEDGERS
// ======================================================================
interface Entry { date: string; type: string; number: string | null; description: string; debit: number; credit: number; ref_id: string | null; balance?: number }

function runBalances(opening: number, entries: Entry[]) {
  let bal = opening;
  for (const e of entries) { bal = round2(bal + e.debit - e.credit); e.balance = bal; }
  return bal;
}

/** Receivable ledger: Debit = party owes us (invoice, debit note). Credit = received / reduced (receipt, credit note). */
export async function partyLedger(db: Db, partyId: string, from?: string, to?: string) {
  const party = await db.one(`select * from parties where id = $1`, [partyId]);
  if (!party) throw notFound('Party');
  const all = await db.query<Entry>(
    `select * from (
       select invoice_date::text as date, 'Invoice' as type, invoice_number as number,
              'Tax invoice' || coalesce(' · LR ' || (select string_agg(il.lr_number, ', ' order by il.line_no) from invoice_lrs il where il.invoice_id = i.id), '') as description,
              grand_total::float8 as debit, 0::float8 as credit, id::text as ref_id, created_at
         from invoices i where party_id = $1 and status <> 'cancelled'
       union all
       select note_date::text, case note_type when 'debit' then 'Debit note' else 'Credit note' end, note_number, reason,
              case note_type when 'debit' then total else 0 end::float8, case note_type when 'credit' then total else 0 end::float8, id::text, created_at
         from party_notes where party_id = $1 and status = 'active'
       union all
       select payment_date::text, 'Receipt', receipt_number,
              mode || coalesce(' · Ref ' || reference_no, '') || case when tds_amount > 0 then ' · incl. TDS ₹' || tds_amount else '' end,
              0::float8, (amount + tds_amount)::float8, id::text, created_at
         from payments where party_id = $1 and status = 'active'
     ) x order by date, created_at`, [partyId]);
  const opening0 = Number(party.opening_balance ?? 0);
  const before = all.filter((e) => from && e.date < from);
  const inRange = all.filter((e) => (!from || e.date >= from) && (!to || e.date <= to));
  const opening = round2(opening0 + before.reduce((s, e) => s + e.debit - e.credit, 0));
  const entries = inRange.map(({ ...e }) => ({ ...e, debit: Number(e.debit), credit: Number(e.credit) }));
  const closing = runBalances(opening, entries);
  const unbilled = await db.query(
    `select id, lr_number, lr_date, delivery_station, total_amount from lrs l where billing_party_id = $1 and status = 'final'
       and not exists (select 1 from invoice_lrs il where il.lr_id = l.id and il.is_active) order by lr_date`, [partyId]);
  const advance = await db.one(`select coalesce(sum(p.amount + p.tds_amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0)), 0) as v
                                from payments p where p.party_id = $1 and p.status = 'active'`, [partyId]);
  return {
    party: { id: party.id, name: party.name, gstin: party.gstin, address: party.address, mobile: party.mobile, opening_balance: opening0 },
    from: from ?? null, to: to ?? null, opening, entries,
    totals: { debit: round2(entries.reduce((s, e) => s + e.debit, 0)), credit: round2(entries.reduce((s, e) => s + e.credit, 0)) },
    closing,
    receivable: closing > 0 ? closing : 0,
    advance_with_us: closing < 0 ? -closing : 0,
    unallocated_receipts: Number(advance?.v ?? 0),
    unbilled_lrs: unbilled,
  };
}

/** Payable ledger: Credit = we owe (credit bill). Debit = we paid. Balance shown as payable (credit - debit). */
export async function vendorLedger(db: Db, vendorId: string, from?: string, to?: string) {
  const vendor = await db.one(`select * from vendors where id = $1`, [vendorId]);
  if (!vendor) throw notFound('Vendor');
  const all = await db.query<Entry>(
    `select * from (
       select expense_date::text as date, 'Bill' as type, bill_no as number, category || coalesce(' · ' || notes, '') as description,
              0::float8 as debit, amount::float8 as credit, id::text as ref_id, created_at
         from expenses where vendor_id = $1 and payment_type = 'credit'
       union all
       select payment_date::text, 'Payment', payment_number, mode || coalesce(' · Ref ' || reference_no, ''),
              amount::float8, 0::float8, id::text, created_at
         from vendor_payments where vendor_id = $1 and status = 'active'
     ) x order by date, created_at`, [vendorId]);
  // payable balance = opening + credit - debit
  const opening0 = Number(vendor.opening_balance ?? 0);
  const before = all.filter((e) => from && e.date < from);
  const inRange = all.filter((e) => (!from || e.date >= from) && (!to || e.date <= to)).map((e) => ({ ...e, debit: Number(e.debit), credit: Number(e.credit) }));
  const opening = round2(opening0 + before.reduce((s, e) => s + e.credit - e.debit, 0));
  let bal = opening;
  for (const e of inRange) { bal = round2(bal + e.credit - e.debit); e.balance = bal; }
  const direct = await db.one(`select coalesce(sum(amount), 0) as v from expenses where vendor_id = $1 and payment_type = 'paid'
                               and ($2::date is null or expense_date >= $2) and ($3::date is null or expense_date <= $3)`, [vendorId, from ?? null, to ?? null]);
  return {
    vendor: { id: vendor.id, name: vendor.name, gstin: vendor.gstin, address: vendor.address, mobile: vendor.mobile, opening_balance: opening0 },
    from: from ?? null, to: to ?? null, opening, entries: inRange,
    totals: { debit: round2(inRange.reduce((s, e) => s + e.debit, 0)), credit: round2(inRange.reduce((s, e) => s + e.credit, 0)) },
    closing: bal,
    payable: bal > 0 ? bal : 0,
    advance_paid: bal < 0 ? -bal : 0,
    direct_paid_purchases: Number(direct?.v ?? 0),
  };
}

export function ledgerRoutes(db: Db) {
  const app = new Hono();
  app.get('/party/:id', async (c) => c.json(await partyLedger(db, c.req.param('id'), dateQ(c, 'from'), dateQ(c, 'to'))));
  app.get('/vendor/:id', async (c) => c.json(await vendorLedger(db, c.req.param('id'), dateQ(c, 'from'), dateQ(c, 'to'))));
  return app;
}
