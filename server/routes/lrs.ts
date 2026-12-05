import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { bad, body, conflict, dateQ, like, notFound, qp, Where, zs } from '../http.js';
import { insertRow, toParam, updateRow } from './masters.js';
import { normalizeVehicleNo } from '../../shared/india.js';
import { companySnapshot } from './settings.js';

/** Columns the LR form may write. Totals, status & audit columns are controlled by the server/database. */
export const LR_COLUMNS = [
  'lr_number', 'lr_date', 'cn_number', 'reference_no', 'trip_id', 'vehicle_id', 'vehicle_number', 'vehicle_type',
  'driver_id', 'driver_name', 'driver_mobile', 'driver_licence',
  'loading_station', 'delivery_station', 'from_station_id', 'to_station_id', 'distance_km', 'transit_days',
  'pickup_type', 'delivery_type', 'load_type', 'insurance_policy_no', 'payment_status',
  'consignor_id', 'consignor_name', 'consignor_address', 'consignor_gstin', 'consignor_state', 'consignor_state_code', 'consignor_contact',
  'consignee_id', 'consignee_name', 'consignee_address', 'consignee_gstin', 'consignee_state', 'consignee_state_code', 'consignee_contact',
  'billing_party_type', 'billing_party_id', 'billing_party_name', 'billing_party_address', 'billing_party_gstin', 'billing_party_state', 'billing_party_state_code',
  'net_weight', 'net_weight_unit', 'gross_weight', 'gross_weight_unit', 'charged_weight', 'charged_weight_unit',
  'min_guarantee_weight', 'min_guarantee_weight_unit', 'actual_loading_weight', 'actual_loading_weight_unit',
  'actual_unloading_weight', 'actual_unloading_weight_unit',
  'eway_bill_no', 'eway_bill_date', 'eway_bill_valid_upto', 'invoice_no', 'invoice_date',
  'freight_amount', 'rate_per_mt', 'loading_charges', 'unloading_charges', 'other_charges', 'other_charges_desc', 'advance_amount',
  'payment_mode', 'freight_paid_by', 'gst_paid_by', 'octroi_paid_by', 'amount_charges_text',
  'transit_insurance_by', 'insurance_company', 'policy_date', 'gst_applicability', 'exempt_status',
  'loading_detention', 'reporting_at', 'releasing_at', 'detention_reason', 'booked_by', 'remarks',
] as const;

const NUMERIC = new Set(['distance_km', 'transit_days', 'net_weight', 'gross_weight', 'charged_weight', 'min_guarantee_weight',
  'actual_loading_weight', 'actual_unloading_weight', 'freight_amount', 'rate_per_mt', 'loading_charges', 'unloading_charges',
  'other_charges', 'advance_amount']);
const UNIT = new Set(['net_weight_unit', 'gross_weight_unit', 'charged_weight_unit', 'min_guarantee_weight_unit',
  'actual_loading_weight_unit', 'actual_unloading_weight_unit']);
const DATE = new Set(['lr_date', 'eway_bill_date', 'eway_bill_valid_upto', 'invoice_date', 'policy_date']);
const UUID = new Set(['trip_id', 'vehicle_id', 'driver_id', 'from_station_id', 'to_station_id', 'consignor_id', 'consignee_id', 'billing_party_id']);

function cleanLr(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of LR_COLUMNS) {
    if (!(c in input)) continue;
    let v = input[c];
    if (typeof v === 'string') v = v.trim() === '' ? null : v.trim();
    if (v === undefined) v = null;
    if (v !== null) {
      if (NUMERIC.has(c)) {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) throw bad(`${c.replace(/_/g, ' ')} must be a positive number`);
        v = n;
      } else if (UNIT.has(c)) {
        if (v !== 'KG' && v !== 'MT') throw bad(`${c.replace(/_/g, ' ')} must be KG or MT`);
      } else if (DATE.has(c)) {
        if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw bad(`${c.replace(/_/g, ' ')} must be a date`);
      } else if (UUID.has(c)) {
        if (typeof v !== 'string' || !/^[0-9a-f-]{36}$/i.test(v)) throw bad(`${c} is not a valid id`);
      }
    }
    if (UNIT.has(c) && v === null) continue; // keep DB default
    out[c] = v;
  }
  if (typeof out.vehicle_number === 'string') out.vehicle_number = normalizeVehicleNo(out.vehicle_number) || null;
  for (const g of ['consignor_gstin', 'consignee_gstin', 'billing_party_gstin', 'eway_bill_no']) {
    if (typeof out[g] === 'string') out[g] = (out[g] as string).toUpperCase().replace(/\s/g, '');
  }
  return out;
}

const materialSchema = z.object({
  material_id: zs.uuid(),
  description: zs.text(),
  hsn_code: zs.text(),
  packages: zs.num(),
  packing_method: zs.text(),
  goods_value: zs.money(),
  invoice_no: zs.text(),
  quantity: zs.num(),
  unit: zs.text(),
});
const documentSchema = z.object({
  doc_type: zs.reqText('document type'),
  doc_number: zs.text(),
  doc_date: zs.date(),
  details: zs.text(),
});
const signatureSchema = z.object({
  role: z.enum(['consignor', 'consignee', 'driver', 'transporter']),
  signer_name: zs.text(),
  designation_contact: zs.text(),
  signature_path: zs.text(), // "file:<uuid>" of an uploaded / drawn signature image
});
const saveSchema = z.object({
  lr: z.record(z.unknown()),
  materials: z.array(materialSchema).max(200).default([]),
  documents: z.array(documentSchema).max(50).default([]),
  signatures: z.array(signatureSchema).max(4).default([]),
  auto_number: z.boolean().default(false),
  finalize: z.boolean().default(false),
});

export async function loadLr(db: Db, id: string): Promise<Record<string, any>> {
  const lr = await db.one(`select l.*, t.trip_number from lrs l left join trips t on t.id = l.trip_id where l.id = $1`, [id]);
  if (!lr) throw notFound('LR');
  const [materials, documents, signatures, billing] = await Promise.all([
    db.query(`select * from lr_materials where lr_id = $1 order by sr_no`, [id]),
    db.query(`select * from lr_documents where lr_id = $1 order by created_at`, [id]),
    db.query(`select * from lr_signatures where lr_id = $1`, [id]),
    db.query(`select i.id, i.invoice_number, i.invoice_date, i.status, il.is_active, il.reporting_at, il.unloading_at,
                     (select coalesce(sum(d.detention_charges), 0) from invoice_lrs d
                       where d.invoice_id = i.id and d.line_type = 'detention' and d.detention_lr_id = il.lr_id) as detention_amount
              from invoice_lrs il join invoices i on i.id = il.invoice_id
              where il.lr_id = $1 order by i.created_at desc`, [id]),
  ]);
  // reporting / unloading at the unloading point, as entered on the LR's active invoice
  const active = billing.find((b: any) => b.is_active && (b.reporting_at || b.unloading_at));
  return {
    ...(lr as Record<string, any>), materials, documents, signatures, invoices: billing, billed: billing.some((b: any) => b.is_active),
    unloading_reported_at: active?.reporting_at ?? null, unloaded_at: active?.unloading_at ?? null,
    detention_claimed: active ? Number(active.detention_amount) : 0,
  };
}

function finalizeProblems(lr: Record<string, any>, materials: unknown[]): string[] {
  const p: string[] = [];
  if (!lr.lr_number) p.push('GR / LR number');
  if (!lr.lr_date) p.push('LR date');
  if (!lr.vehicle_number) p.push('vehicle number');
  if (!lr.consignor_name) p.push('consignor');
  if (!lr.consignee_name) p.push('consignee');
  if (!lr.loading_station) p.push('from station');
  if (!lr.delivery_station) p.push('to station');
  if (!lr.billing_party_name && !lr.billing_party_id) p.push('billing party');
  if (!materials.length) p.push('at least one material row');
  return p;
}

async function writeChildren(t: Db, lrId: string, data: z.infer<typeof saveSchema>) {
  await t.query(`delete from lr_materials where lr_id = $1`, [lrId]);
  let sr = 1;
  for (const m of data.materials) {
    if (!m.description) continue;
    await insertRow(t, 'lr_materials', { ...m, lr_id: lrId, sr_no: sr++ });
  }
  await t.query(`delete from lr_documents where lr_id = $1`, [lrId]);
  for (const d of data.documents) await insertRow(t, 'lr_documents', { ...d, lr_id: lrId });
  await t.query(`delete from lr_signatures where lr_id = $1`, [lrId]);
  for (const s of data.signatures) {
    if (!s.signer_name && !s.signature_path && !s.designation_contact) continue;
    await insertRow(t, 'lr_signatures', { ...s, lr_id: lrId });
  }
}

export function lrRoutes(db: Db) {
  const app = new Hono();

  // ---------- Register / search ----------
  app.get('/', async (c) => {
    const w = new Where();
    const q = qp(c, 'q');
    if (q) {
      w.add((p) => {
        const pat = p(like(q));
        const veh = p(like(normalizeVehicleNo(q)));
        return `(l.lr_number ilike ${pat} or l.consignor_name ilike ${pat} or l.consignee_name ilike ${pat} or l.billing_party_name ilike ${pat}
                 or l.loading_station ilike ${pat} or l.delivery_station ilike ${pat} or l.eway_bill_no ilike ${pat}
                 or l.invoice_no ilike ${pat} or l.reference_no ilike ${pat} or l.vehicle_number ilike ${veh}
                 or exists (select 1 from lr_materials m where m.lr_id = l.id and m.description ilike ${pat}))`;
      });
    }
    const from = dateQ(c, 'from'); if (from) w.add((p) => `l.lr_date >= ${p(from)}`);
    const to = dateQ(c, 'to'); if (to) w.add((p) => `l.lr_date <= ${p(to)}`);
    const status = qp(c, 'status'); if (status) w.add((p) => `l.status = ${p(status)}::lr_status`);
    const pay = qp(c, 'payment_status'); if (pay) w.add((p) => `l.payment_status = ${p(pay)}`);
    const party = qp(c, 'party_id');
    if (party) w.add((p) => { const x = p(party); return `(l.consignor_id = ${x} or l.consignee_id = ${x} or l.billing_party_id = ${x})`; });
    const consignor = qp(c, 'consignor_id'); if (consignor) w.add((p) => `l.consignor_id = ${p(consignor)}`);
    const consignee = qp(c, 'consignee_id'); if (consignee) w.add((p) => `l.consignee_id = ${p(consignee)}`);
    const vehicle = qp(c, 'vehicle'); if (vehicle) w.add((p) => `l.vehicle_number ilike ${p(like(normalizeVehicleNo(vehicle)))}`);
    const station = qp(c, 'station');
    if (station) w.add((p) => { const x = p(like(station)); return `(l.loading_station ilike ${x} or l.delivery_station ilike ${x})`; });
    const material = qp(c, 'material');
    if (material) w.add((p) => `exists (select 1 from lr_materials m where m.lr_id = l.id and m.description ilike ${p(like(material))})`);
    const trip = qp(c, 'trip_id'); if (trip) w.add((p) => `l.trip_id = ${p(trip)}`);
    const billed = qp(c, 'billed');
    if (billed === 'yes') w.add(() => `exists (select 1 from invoice_lrs il where il.lr_id = l.id and il.is_active)`);
    if (billed === 'no') w.add(() => `not exists (select 1 from invoice_lrs il where il.lr_id = l.id and il.is_active)`);

    const pageSize = Math.min(Math.max(Number(qp(c, 'pageSize') ?? 50), 1), 5000);
    const page = Math.max(Number(qp(c, 'page') ?? 0), 0);
    const rows = await db.query(
      `select l.id, l.lr_number, l.lr_date, l.status, l.vehicle_number, l.consignor_name, l.consignee_name, l.billing_party_name,
              l.loading_station, l.delivery_station, l.charged_weight, l.charged_weight_unit, l.eway_bill_no, l.payment_status,
              l.freight_amount, l.total_amount, l.advance_amount, l.balance_amount, l.trip_id, l.cancel_reason,
              (select string_agg(m.description, ', ' order by m.sr_no) from lr_materials m where m.lr_id = l.id) as material,
              (select sum(m.packages) from lr_materials m where m.lr_id = l.id) as packages,
              (select i.invoice_number from invoice_lrs il join invoices i on i.id = il.invoice_id where il.lr_id = l.id and il.is_active limit 1) as invoice_number,
              count(*) over()::int as _total
       from lrs l ${w.sql}
       order by l.lr_date desc, l.created_at desc
       limit ${pageSize} offset ${page * pageSize}`, w.params);
    const count = rows.length ? rows[0]._total : 0;
    rows.forEach((r) => delete r._total);
    return c.json({ rows, count });
  });

  // LRs ready for billing for one party
  app.get('/unbilled', async (c) => {
    const party = qp(c, 'party_id');
    const w = new Where();
    w.add(() => `l.status = 'final'`);
    w.add(() => `not exists (select 1 from invoice_lrs il where il.lr_id = l.id and il.is_active)`);
    if (party) w.add((p) => `l.billing_party_id = ${p(party)}`);
    const rows = await db.query(
      `select l.id, l.lr_number, l.lr_date, l.vehicle_number, l.loading_station, l.delivery_station, l.consignor_name, l.consignee_name,
              l.billing_party_id, l.billing_party_name, l.charged_weight, l.charged_weight_unit, l.rate_per_mt,
              l.freight_amount, l.loading_charges, l.unloading_charges, l.other_charges, l.total_amount,
              (select string_agg(m.description, ', ' order by m.sr_no) from lr_materials m where m.lr_id = l.id) as material,
              (select min(m.hsn_code) from lr_materials m where m.lr_id = l.id) as hsn_code
       from lrs l ${w.sql} order by l.lr_date, l.lr_number`, w.params);
    return c.json(rows);
  });

  app.get('/check-number', async (c) => {
    const n = qp(c, 'number');
    const exclude = qp(c, 'exclude');
    if (!n) return c.json({ exists: false });
    const r = await db.one(`select id from lrs where upper(trim(lr_number)) = upper(trim($1)) and ($2::uuid is null or id <> $2)`, [n, exclude ?? null]);
    return c.json({ exists: !!r });
  });

  app.get('/:id', async (c) => c.json(await loadLr(db, c.req.param('id'))));

  // ---------- Create ----------
  app.post('/', async (c) => {
    const data = await body(c, saveSchema);
    const lr = cleanLr(data.lr);
    const id = await db.tx(async (t) => {
      if (!lr.lr_number) {
        if (!data.auto_number) throw bad('GR / LR number is required (or switch on automatic numbering)');
        lr.lr_number = (await t.one<{ n: string }>(`select public.take_document_number('lr') n`))!.n;
      }
      lr.company_snapshot = await companySnapshot(t);
      lr.status = 'draft';
      const row = await insertRow(t, 'lrs', lr);
      await writeChildren(t, row!.id as string, data);
      if (data.finalize) await finalize(t, row!.id as string);
      return row!.id as string;
    });
    return c.json(await loadLr(db, id), 201);
  });

  // ---------- Update ----------
  app.put('/:id', async (c) => {
    const id = c.req.param('id');
    const data = await body(c, saveSchema);
    const lr = cleanLr(data.lr);
    await db.tx(async (t) => {
      const cur = await t.one(`select status from lrs where id = $1 for update`, [id]);
      if (!cur) throw notFound('LR');
      if (cur.status === 'cancelled') throw conflict('A cancelled LR cannot be edited.');
      if (!lr.lr_number) throw bad('GR / LR number is required');
      if (cur.status === 'draft') lr.company_snapshot = await companySnapshot(t);
      await updateRow(t, 'lrs', id, lr);
      await writeChildren(t, id, data);
      if (data.finalize && cur.status === 'draft') await finalize(t, id);
    });
    return c.json(await loadLr(db, id));
  });

  async function finalize(t: Db, id: string) {
    const lr = await t.one(`select * from lrs where id = $1`, [id]);
    const mats = await t.query(`select id from lr_materials where lr_id = $1`, [id]);
    const p = finalizeProblems(lr!, mats);
    if (p.length) throw bad(`To finalise, please fill: ${p.join(', ')}.`, { missing: p });
    await t.query(`update lrs set status = 'final', company_snapshot = $2 where id = $1`, [id, toParam(await companySnapshot(t))]);
  }

  app.post('/:id/finalize', async (c) => {
    const id = c.req.param('id');
    await db.tx(async (t) => {
      const cur = await t.one(`select status from lrs where id = $1 for update`, [id]);
      if (!cur) throw notFound('LR');
      if (cur.status !== 'draft') throw conflict(`This LR is already ${cur.status}.`);
      await finalize(t, id);
    });
    return c.json(await loadLr(db, id));
  });

  app.post('/:id/cancel', async (c) => {
    const id = c.req.param('id');
    const { reason } = await body(c, z.object({ reason: zs.reqText('reason') }));
    const r = await db.one(`update lrs set status = 'cancelled', cancel_reason = $2 where id = $1 and status <> 'cancelled' returning id`, [id, reason]);
    if (!r) throw conflict('LR not found or already cancelled');
    return c.json(await loadLr(db, id));
  });

  app.post('/:id/duplicate', async (c) => {
    const src = await loadLr(db, c.req.param('id'));
    const { lr_number } = await body(c, z.object({ lr_number: zs.text() }));
    const newId = await db.tx(async (t) => {
      const copy: Record<string, unknown> = {};
      for (const k of LR_COLUMNS) copy[k] = (src as any)[k];
      Object.assign(copy, {
        lr_number: lr_number || (await t.one<{ n: string }>(`select public.take_document_number('lr') n`))!.n,
        lr_date: (await t.one<{ d: string }>(`select (now() at time zone 'Asia/Kolkata')::date::text d`))!.d,
        eway_bill_no: null, eway_bill_date: null, eway_bill_valid_upto: null, invoice_no: null, invoice_date: null,
        reporting_at: null, releasing_at: null, actual_loading_weight: null, actual_unloading_weight: null, trip_id: null,
        status: 'draft', duplicated_from: src.id, company_snapshot: await companySnapshot(t),
      });
      const row = await insertRow(t, 'lrs', copy);
      let sr = 1;
      for (const m of src.materials as any[]) {
        await insertRow(t, 'lr_materials', {
          lr_id: row!.id, sr_no: sr++, material_id: m.material_id, description: m.description, hsn_code: m.hsn_code,
          packages: m.packages, packing_method: m.packing_method, quantity: m.quantity, unit: m.unit,
        });
      }
      return row!.id as string;
    });
    return c.json(await loadLr(db, newId), 201);
  });

  // Only drafts may be deleted; final LRs are cancelled instead (history is kept).
  app.delete('/:id', async (c) => {
    const id = c.req.param('id');
    const r = await db.one(`delete from lrs where id = $1 and status = 'draft' returning id`, [id]);
    if (!r) throw conflict('Only draft LRs can be deleted. Cancel a final LR instead. It stays in history.');
    return c.json({ ok: true });
  });

  return app;
}
