import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { bad, body, dateQ, like, notFound, qp, Where, zs } from '../http.js';
import { normalizeVehicleNo } from '../../shared/india.js';
import { round2 } from '../../shared/money.js';

export type ColType = 'text' | 'money' | 'number' | 'date' | 'weight';
export interface ReportCol { key: string; label: string; type?: ColType }
export interface ReportResult { key: string; title: string; subtitle?: string; columns: ReportCol[]; rows: Record<string, unknown>[]; totals?: Record<string, number>; note?: string }

interface P { from?: string; to?: string; party_id?: string; vehicle?: string; station?: string; material?: string; vendor_id?: string; category_id?: string; status?: string }

const MT = (col: string, unit: string) => `(case ${unit} when 'MT' then ${col} else ${col} / 1000.0 end)`;
const sumCols = (rows: Record<string, unknown>[], keys: string[]) =>
  Object.fromEntries(keys.map((k) => [k, round2(rows.reduce((s, r) => s + Number(r[k] ?? 0), 0))]));
const nums = (rows: Record<string, unknown>[], keys: string[]) => rows.forEach((r) => keys.forEach((k) => { if (r[k] !== null && r[k] !== undefined) r[k] = Number(r[k]); }));

function lrWhere(p: P, alias = 'l') {
  const w = new Where();
  w.add(() => (p.status ? `${alias}.status = '${p.status === 'cancelled' ? 'cancelled' : p.status === 'draft' ? 'draft' : 'final'}'` : `${alias}.status <> 'cancelled'`));
  if (p.from) w.add((x) => `${alias}.lr_date >= ${x(p.from)}`);
  if (p.to) w.add((x) => `${alias}.lr_date <= ${x(p.to)}`);
  if (p.party_id) w.add((x) => { const v = x(p.party_id); return `(${alias}.consignor_id = ${v} or ${alias}.consignee_id = ${v} or ${alias}.billing_party_id = ${v})`; });
  if (p.vehicle) w.add((x) => `${alias}.vehicle_number ilike ${x(like(normalizeVehicleNo(p.vehicle!)))}`);
  if (p.station) w.add((x) => { const v = x(like(p.station!)); return `(${alias}.loading_station ilike ${v} or ${alias}.delivery_station ilike ${v})`; });
  if (p.material) w.add((x) => `exists (select 1 from lr_materials m where m.lr_id = ${alias}.id and m.description ilike ${x(like(p.material!))})`);
  return w;
}

const REPORTS: Record<string, { title: string; group: string; run: (db: Db, p: P) => Promise<Omit<ReportResult, 'key' | 'title'>> }> = {
  lr_register: {
    title: 'LR register', group: 'Operations',
    async run(db, p) {
      const w = lrWhere(p);
      const rows = await db.query(`select l.lr_number, l.lr_date, l.status, l.vehicle_number, l.consignor_name, l.consignee_name, l.billing_party_name,
          l.loading_station, l.delivery_station,
          (select string_agg(m.description, ', ' order by m.sr_no) from lr_materials m where m.lr_id = l.id) as material,
          (select sum(m.packages) from lr_materials m where m.lr_id = l.id) as packages,
          ${MT('l.charged_weight', 'l.charged_weight_unit')} as charged_mt, l.eway_bill_no, l.total_amount, l.payment_status,
          (select i.invoice_number from invoice_lrs il join invoices i on i.id = il.invoice_id where il.lr_id = l.id and il.is_active limit 1) as invoice_number
        from lrs l ${w.sql} order by l.lr_date, l.lr_number`, w.params);
      nums(rows, ['packages', 'charged_mt', 'total_amount']);
      return {
        columns: [
          { key: 'lr_number', label: 'GR No.' }, { key: 'lr_date', label: 'Date', type: 'date' }, { key: 'vehicle_number', label: 'Vehicle' },
          { key: 'consignor_name', label: 'Consignor' }, { key: 'consignee_name', label: 'Consignee' }, { key: 'loading_station', label: 'From' },
          { key: 'delivery_station', label: 'To' }, { key: 'material', label: 'Material' }, { key: 'packages', label: 'Pkgs', type: 'number' },
          { key: 'charged_mt', label: 'Charged wt (MT)', type: 'weight' }, { key: 'eway_bill_no', label: 'E-way bill' },
          { key: 'total_amount', label: 'Freight + charges', type: 'money' }, { key: 'payment_status', label: 'Payment' }, { key: 'invoice_number', label: 'Invoice' },
        ],
        rows, totals: sumCols(rows, ['packages', 'charged_mt', 'total_amount']),
      };
    },
  },
  party_lr: {
    title: 'Party-wise LR report', group: 'Operations',
    async run(db, p) {
      const w = lrWhere(p);
      const rows = await db.query(`select coalesce(l.billing_party_name, '(no billing party)') as party, count(*)::int as lrs,
          sum(${MT('l.charged_weight', 'l.charged_weight_unit')}) as charged_mt, sum(coalesce(l.total_amount, 0)) as freight,
          sum(case when exists (select 1 from invoice_lrs il where il.lr_id = l.id and il.is_active) then 0 else coalesce(l.total_amount, 0) end) as unbilled
        from lrs l ${w.sql} group by 1 order by freight desc`, w.params);
      nums(rows, ['charged_mt', 'freight', 'unbilled']);
      return {
        columns: [{ key: 'party', label: 'Billing party' }, { key: 'lrs', label: 'LRs', type: 'number' }, { key: 'charged_mt', label: 'Charged wt (MT)', type: 'weight' },
          { key: 'freight', label: 'Freight + charges', type: 'money' }, { key: 'unbilled', label: 'Not yet invoiced', type: 'money' }],
        rows, totals: sumCols(rows, ['lrs', 'charged_mt', 'freight', 'unbilled']),
      };
    },
  },
  vehicle_lr: {
    title: 'Vehicle-wise LR report', group: 'Operations',
    async run(db, p) {
      const w = lrWhere(p);
      const rows = await db.query(`select coalesce(l.vehicle_number, '(none)') as vehicle, count(*)::int as lrs,
          sum(${MT('l.charged_weight', 'l.charged_weight_unit')}) as charged_mt, sum(coalesce(l.total_amount, 0)) as freight,
          min(l.lr_date) as first_lr, max(l.lr_date) as last_lr
        from lrs l ${w.sql} group by 1 order by lrs desc`, w.params);
      nums(rows, ['charged_mt', 'freight']);
      return {
        columns: [{ key: 'vehicle', label: 'Vehicle' }, { key: 'lrs', label: 'LRs', type: 'number' }, { key: 'charged_mt', label: 'Charged wt (MT)', type: 'weight' },
          { key: 'freight', label: 'Freight + charges', type: 'money' }, { key: 'first_lr', label: 'First LR', type: 'date' }, { key: 'last_lr', label: 'Last LR', type: 'date' }],
        rows, totals: sumCols(rows, ['lrs', 'charged_mt', 'freight']),
      };
    },
  },
  material: {
    title: 'Material-wise report', group: 'Operations',
    async run(db, p) {
      const w = lrWhere(p);
      const rows = await db.query(`select m.description as material, max(m.hsn_code) as hsn, count(distinct l.id)::int as lrs,
          sum(coalesce(m.packages, 0)) as packages, sum(coalesce(m.goods_value, 0)) as goods_value
        from lr_materials m join lrs l on l.id = m.lr_id ${w.sql} group by m.description order by lrs desc`, w.params);
      nums(rows, ['packages', 'goods_value']);
      return {
        columns: [{ key: 'material', label: 'Material' }, { key: 'hsn', label: 'HSN' }, { key: 'lrs', label: 'LRs', type: 'number' },
          { key: 'packages', label: 'Packages', type: 'number' }, { key: 'goods_value', label: 'Goods value', type: 'money' }],
        rows, totals: sumCols(rows, ['lrs', 'packages', 'goods_value']),
      };
    },
  },
  station: {
    title: 'Station / route-wise report', group: 'Operations',
    async run(db, p) {
      const w = lrWhere(p);
      const rows = await db.query(`select coalesce(l.loading_station, '—') as from_station, coalesce(l.delivery_station, '—') as to_station, count(*)::int as lrs,
          sum(${MT('l.charged_weight', 'l.charged_weight_unit')}) as charged_mt, sum(coalesce(l.total_amount, 0)) as freight
        from lrs l ${w.sql} group by 1, 2 order by lrs desc`, w.params);
      nums(rows, ['charged_mt', 'freight']);
      return {
        columns: [{ key: 'from_station', label: 'From' }, { key: 'to_station', label: 'To' }, { key: 'lrs', label: 'LRs', type: 'number' },
          { key: 'charged_mt', label: 'Charged wt (MT)', type: 'weight' }, { key: 'freight', label: 'Freight + charges', type: 'money' }],
        rows, totals: sumCols(rows, ['lrs', 'charged_mt', 'freight']),
      };
    },
  },
  detention: {
    title: 'Detention claims', group: 'Accounts',
    async run(db, p) {
      const w = new Where();
      w.add(() => `il.line_type = 'detention' and il.is_active and i.status <> 'cancelled'`);
      if (p.from) w.add((x) => `i.invoice_date >= ${x(p.from)}`);
      if (p.to) w.add((x) => `i.invoice_date <= ${x(p.to)}`);
      if (p.party_id) w.add((x) => `i.party_id = ${x(p.party_id)}`);
      const dt = (c: string) => `to_char(${c} at time zone 'Asia/Kolkata', 'DD-MM-YYYY HH24:MI')`;
      const rows = await db.query(`select i.invoice_number, i.invoice_date, i.party_name, il.detention_lr_number as lr_number, il.vehicle_number,
          ${dt('il.reporting_at')} as reporting, ${dt('il.unloading_at')} as unloading,
          il.detention_total_hours as total_hours, il.detention_free_hours as free_hours, il.detention_chargeable_hours as chargeable_hours,
          case il.detention_basis when 'day' then il.detention_units || ' day(s)' else il.detention_units || ' hour(s)' end as charged_for,
          il.detention_rate as rate, il.detention_calculated_amount as calculated, il.detention_charges as claimed, il.detention_adjustment_reason as adjustment_reason
        from invoice_lrs il join invoices i on i.id = il.invoice_id ${w.sql} order by i.invoice_date, i.invoice_number, il.line_no`, w.params);
      nums(rows, ['total_hours', 'free_hours', 'chargeable_hours', 'rate', 'calculated', 'claimed']);
      return {
        columns: [
          { key: 'invoice_number', label: 'Invoice' }, { key: 'invoice_date', label: 'Date', type: 'date' }, { key: 'party_name', label: 'Party' },
          { key: 'lr_number', label: 'LR' }, { key: 'vehicle_number', label: 'Vehicle' }, { key: 'reporting', label: 'Reported' }, { key: 'unloading', label: 'Unloaded' },
          { key: 'total_hours', label: 'Waiting (h)', type: 'number' }, { key: 'free_hours', label: 'Free (h)', type: 'number' },
          { key: 'chargeable_hours', label: 'Chargeable (h)', type: 'number' }, { key: 'charged_for', label: 'Charged for' },
          { key: 'rate', label: 'Rate', type: 'money' }, { key: 'calculated', label: 'Calculated', type: 'money' }, { key: 'claimed', label: 'Claimed', type: 'money' },
          { key: 'adjustment_reason', label: 'Adjustment reason' },
        ],
        rows, totals: sumCols(rows, ['total_hours', 'chargeable_hours', 'calculated', 'claimed']),
        note: 'Detention = waiting at the unloading point beyond the free time, as claimed on invoices (cancelled invoices excluded).',
      };
    },
  },
  billing: {
    title: 'Billing report', group: 'Accounts',
    async run(db, p) {
      const w = new Where();
      w.add(() => `i.status <> 'cancelled'`);
      if (p.from) w.add((x) => `i.invoice_date >= ${x(p.from)}`);
      if (p.to) w.add((x) => `i.invoice_date <= ${x(p.to)}`);
      if (p.party_id) w.add((x) => `i.party_id = ${x(p.party_id)}`);
      const rows = await db.query(`select i.invoice_number, i.invoice_date, i.party_name, i.party_gstin, i.tax_type, i.taxable_value, i.cgst_amount, i.sgst_amount,
          i.igst_amount, i.grand_total, i.credit_total - i.debit_total as notes_adj, i.amount_paid, i.grand_total + i.debit_total - i.credit_total - i.amount_paid as balance
        from invoices i ${w.sql} order by i.invoice_date, i.invoice_number`, w.params);
      const k = ['taxable_value', 'cgst_amount', 'sgst_amount', 'igst_amount', 'grand_total', 'notes_adj', 'amount_paid', 'balance'];
      nums(rows, k);
      return {
        columns: [{ key: 'invoice_number', label: 'Invoice' }, { key: 'invoice_date', label: 'Date', type: 'date' }, { key: 'party_name', label: 'Party' },
          { key: 'party_gstin', label: 'GSTIN' }, { key: 'tax_type', label: 'Tax' }, { key: 'taxable_value', label: 'Taxable', type: 'money' },
          { key: 'cgst_amount', label: 'CGST', type: 'money' }, { key: 'sgst_amount', label: 'SGST', type: 'money' }, { key: 'igst_amount', label: 'IGST', type: 'money' },
          { key: 'grand_total', label: 'Invoice total', type: 'money' }, { key: 'notes_adj', label: 'Credit − debit notes', type: 'money' },
          { key: 'amount_paid', label: 'Received', type: 'money' }, { key: 'balance', label: 'Balance', type: 'money' }],
        rows, totals: sumCols(rows, k),
        note: 'Invoices are amounts billed. They are not cash. "Received" comes from recorded receipts.',
      };
    },
  },
  collection: {
    title: 'Collection report (receipts)', group: 'Accounts',
    async run(db, p) {
      const w = new Where();
      w.add(() => `p.status = 'active'`);
      if (p.from) w.add((x) => `p.payment_date >= ${x(p.from)}`);
      if (p.to) w.add((x) => `p.payment_date <= ${x(p.to)}`);
      if (p.party_id) w.add((x) => `p.party_id = ${x(p.party_id)}`);
      const rows = await db.query(`select p.receipt_number, p.payment_date, p.party_name, p.mode, p.reference_no, p.amount, p.tds_amount, p.amount + p.tds_amount as total,
          (select string_agg(i.invoice_number, ', ') from payment_allocations a join invoices i on i.id = a.invoice_id where a.payment_id = p.id) as invoices
        from payments p ${w.sql} order by p.payment_date, p.created_at`, w.params);
      nums(rows, ['amount', 'tds_amount', 'total']);
      return {
        columns: [{ key: 'receipt_number', label: 'Receipt' }, { key: 'payment_date', label: 'Date', type: 'date' }, { key: 'party_name', label: 'Party' },
          { key: 'mode', label: 'Mode' }, { key: 'reference_no', label: 'Reference' }, { key: 'amount', label: 'Amount received', type: 'money' },
          { key: 'tds_amount', label: 'TDS', type: 'money' }, { key: 'total', label: 'Settled', type: 'money' }, { key: 'invoices', label: 'Against invoices' }],
        rows, totals: sumCols(rows, ['amount', 'tds_amount', 'total']),
      };
    },
  },
  outstanding: {
    title: 'Outstanding receivables', group: 'Accounts',
    async run(db, p) {
      const w = new Where();
      w.add(() => `i.status = 'issued' and i.grand_total + i.debit_total - i.credit_total - i.amount_paid > 0.009`);
      if (p.party_id) w.add((x) => `i.party_id = ${x(p.party_id)}`);
      if (p.to) w.add((x) => `i.invoice_date <= ${x(p.to)}`);
      const rows = await db.query(`select i.invoice_number, i.invoice_date, i.due_date, i.party_name, i.grand_total, i.amount_paid,
          i.credit_total - i.debit_total as notes_adj, i.grand_total + i.debit_total - i.credit_total - i.amount_paid as balance,
          greatest(0, (now() at time zone 'Asia/Kolkata')::date - coalesce(i.due_date, i.invoice_date))::int as days_overdue,
          case when (now() at time zone 'Asia/Kolkata')::date - i.invoice_date <= 30 then '0-30'
               when (now() at time zone 'Asia/Kolkata')::date - i.invoice_date <= 60 then '31-60'
               when (now() at time zone 'Asia/Kolkata')::date - i.invoice_date <= 90 then '61-90' else '90+' end as age_bucket
        from invoices i ${w.sql} order by i.party_name, i.invoice_date`, w.params);
      nums(rows, ['grand_total', 'amount_paid', 'notes_adj', 'balance']);
      return {
        columns: [{ key: 'party_name', label: 'Party' }, { key: 'invoice_number', label: 'Invoice' }, { key: 'invoice_date', label: 'Date', type: 'date' },
          { key: 'due_date', label: 'Due', type: 'date' }, { key: 'grand_total', label: 'Total', type: 'money' }, { key: 'notes_adj', label: 'Notes adj.', type: 'money' },
          { key: 'amount_paid', label: 'Received', type: 'money' }, { key: 'balance', label: 'Outstanding', type: 'money' },
          { key: 'days_overdue', label: 'Days overdue', type: 'number' }, { key: 'age_bucket', label: 'Age (days)' }],
        rows, totals: sumCols(rows, ['grand_total', 'notes_adj', 'amount_paid', 'balance']),
        note: 'Current balances. Party opening balances are shown in each party ledger.',
      };
    },
  },
  vendor_payable: {
    title: 'Vendor payables', group: 'Accounts',
    async run(db, p) {
      const w = new Where();
      w.add(() => `x.payment_type = 'credit'`);
      if (p.vendor_id) w.add((v) => `x.vendor_id = ${v(p.vendor_id)}`);
      if (p.to) w.add((v) => `x.expense_date <= ${v(p.to)}`);
      const rows = await db.query(`select * from (select v.name as vendor, x.bill_no, x.expense_date, x.due_date, x.category, x.amount,
            coalesce((select sum(a.amount) from vendor_payment_allocations a join vendor_payments vp on vp.id = a.vendor_payment_id
                      where a.expense_id = x.id and vp.status = 'active'), 0) as paid
          from expenses x join vendors v on v.id = x.vendor_id ${w.sql}) s
        where amount - paid > 0.009 order by vendor, expense_date`, w.params);
      rows.forEach((r) => { r.amount = Number(r.amount); r.paid = Number(r.paid); r.balance = round2((r.amount as number) - (r.paid as number)); });
      return {
        columns: [{ key: 'vendor', label: 'Vendor' }, { key: 'bill_no', label: 'Bill no.' }, { key: 'expense_date', label: 'Bill date', type: 'date' },
          { key: 'due_date', label: 'Due', type: 'date' }, { key: 'category', label: 'Category' }, { key: 'amount', label: 'Bill', type: 'money' },
          { key: 'paid', label: 'Paid', type: 'money' }, { key: 'balance', label: 'Payable', type: 'money' }],
        rows, totals: sumCols(rows, ['amount', 'paid', 'balance']),
      };
    },
  },
  expenses: {
    title: 'Expense register', group: 'Expenses',
    async run(db, p) {
      const w = new Where();
      if (p.from) w.add((x) => `x.expense_date >= ${x(p.from)}`);
      if (p.to) w.add((x) => `x.expense_date <= ${x(p.to)}`);
      if (p.vehicle) w.add((x) => `ve.vehicle_number ilike ${x(like(normalizeVehicleNo(p.vehicle!)))}`);
      if (p.vendor_id) w.add((x) => `x.vendor_id = ${x(p.vendor_id)}`);
      if (p.category_id) w.add((x) => `x.category_id = ${x(p.category_id)}`);
      const rows = await db.query(`select x.expense_date, x.category, ve.vehicle_number, t.trip_number, v.name as vendor, x.bill_no,
          case x.payment_type when 'credit' then 'Credit (payable)' else coalesce(x.payment_mode, 'Paid') end as paid_by, x.notes, x.amount
        from expenses x left join vehicles ve on ve.id = x.vehicle_id left join trips t on t.id = x.trip_id left join vendors v on v.id = x.vendor_id
        ${w.sql} order by x.expense_date, x.created_at`, w.params);
      nums(rows, ['amount']);
      return {
        columns: [{ key: 'expense_date', label: 'Date', type: 'date' }, { key: 'category', label: 'Category' }, { key: 'vehicle_number', label: 'Vehicle' },
          { key: 'trip_number', label: 'Trip' }, { key: 'vendor', label: 'Vendor' }, { key: 'bill_no', label: 'Bill no.' }, { key: 'paid_by', label: 'Paid by' },
          { key: 'notes', label: 'Description' }, { key: 'amount', label: 'Amount', type: 'money' }],
        rows, totals: sumCols(rows, ['amount']),
      };
    },
  },
  expense_summary: {
    title: 'Expenses by category / vehicle', group: 'Expenses',
    async run(db, p) {
      const w = new Where();
      if (p.from) w.add((x) => `x.expense_date >= ${x(p.from)}`);
      if (p.to) w.add((x) => `x.expense_date <= ${x(p.to)}`);
      if (p.vehicle) w.add((x) => `ve.vehicle_number ilike ${x(like(normalizeVehicleNo(p.vehicle!)))}`);
      const rows = await db.query(`select x.category, coalesce(ve.vehicle_number, '(general)') as vehicle, count(*)::int as entries, sum(x.amount) as amount
        from expenses x left join vehicles ve on ve.id = x.vehicle_id ${w.sql} group by 1, 2 order by 1, 2`, w.params);
      nums(rows, ['amount']);
      return {
        columns: [{ key: 'category', label: 'Category' }, { key: 'vehicle', label: 'Vehicle' }, { key: 'entries', label: 'Entries', type: 'number' },
          { key: 'amount', label: 'Amount', type: 'money' }],
        rows, totals: sumCols(rows, ['entries', 'amount']),
      };
    },
  },
  trip_profit: {
    title: 'Trip profitability', group: 'Profit',
    async run(db, p) {
      const w = new Where();
      w.add(() => `t.status <> 'cancelled'`);
      if (p.from) w.add((x) => `coalesce(t.start_date, t.created_at::date) >= ${x(p.from)}`);
      if (p.to) w.add((x) => `coalesce(t.start_date, t.created_at::date) <= ${x(p.to)}`);
      if (p.vehicle) w.add((x) => `t.vehicle_number ilike ${x(like(normalizeVehicleNo(p.vehicle!)))}`);
      const rows = await db.query(`select t.trip_number, t.start_date, t.vehicle_number, t.driver_name, t.from_station, t.to_station, t.status,
          (select count(*)::int from lrs l where l.trip_id = t.id and l.status <> 'cancelled') as lrs,
          (select coalesce(sum(l.total_amount), 0) from lrs l where l.trip_id = t.id and l.status <> 'cancelled') as revenue,
          (select coalesce(sum(x.amount), 0) from expenses x where x.trip_id = t.id) as expenses
        from trips t ${w.sql} order by coalesce(t.start_date, t.created_at::date)`, w.params);
      rows.forEach((r) => { r.revenue = Number(r.revenue); r.expenses = Number(r.expenses); r.profit = round2((r.revenue as number) - (r.expenses as number)); });
      return {
        columns: [{ key: 'trip_number', label: 'Trip' }, { key: 'start_date', label: 'Start', type: 'date' }, { key: 'vehicle_number', label: 'Vehicle' },
          { key: 'driver_name', label: 'Driver' }, { key: 'from_station', label: 'From' }, { key: 'to_station', label: 'To' }, { key: 'status', label: 'Status' },
          { key: 'lrs', label: 'LRs', type: 'number' }, { key: 'revenue', label: 'LR freight', type: 'money' }, { key: 'expenses', label: 'Trip expenses', type: 'money' },
          { key: 'profit', label: 'Profit', type: 'money' }],
        rows, totals: sumCols(rows, ['lrs', 'revenue', 'expenses', 'profit']),
        note: 'Revenue = freight + charges on the trip\'s LRs (booked). Expenses = expenses linked to the trip.',
      };
    },
  },
  vehicle_profit: {
    title: 'Vehicle profitability', group: 'Profit',
    async run(db, p) {
      const params: unknown[] = [p.from ?? null, p.to ?? null];
      const rows = await db.query(`select v.vehicle_number, v.category,
          (select count(*)::int from lrs l where l.vehicle_number = v.vehicle_number and l.status <> 'cancelled'
             and ($1::date is null or l.lr_date >= $1) and ($2::date is null or l.lr_date <= $2)) as lrs,
          (select coalesce(sum(l.total_amount), 0) from lrs l where l.vehicle_number = v.vehicle_number and l.status <> 'cancelled'
             and ($1::date is null or l.lr_date >= $1) and ($2::date is null or l.lr_date <= $2)) as revenue,
          (select coalesce(sum(x.amount), 0) from expenses x where x.vehicle_id = v.id
             and ($1::date is null or x.expense_date >= $1) and ($2::date is null or x.expense_date <= $2)) as expenses
        from vehicles v ${p.vehicle ? `where v.vehicle_number ilike $3` : ''} order by v.vehicle_number`,
        p.vehicle ? [...params, like(normalizeVehicleNo(p.vehicle))] : params);
      const out = rows.filter((r) => Number(r.lrs) > 0 || Number(r.expenses) > 0);
      out.forEach((r) => { r.revenue = Number(r.revenue); r.expenses = Number(r.expenses); r.profit = round2((r.revenue as number) - (r.expenses as number)); });
      return {
        columns: [{ key: 'vehicle_number', label: 'Vehicle' }, { key: 'category', label: 'Category' }, { key: 'lrs', label: 'LRs', type: 'number' },
          { key: 'revenue', label: 'LR freight', type: 'money' }, { key: 'expenses', label: 'Vehicle expenses', type: 'money' }, { key: 'profit', label: 'Profit', type: 'money' }],
        rows: out, totals: sumCols(out, ['lrs', 'revenue', 'expenses', 'profit']),
        note: 'Revenue = freight + charges on LRs of the vehicle (booked). Expenses = all expenses linked to the vehicle.',
      };
    },
  },
  monthly: {
    title: 'Monthly income & expense', group: 'Profit',
    async run(db, p) {
      const rows = await db.query(`with months as (
          select to_char(m, 'YYYY-MM') as month from generate_series(date_trunc('month', coalesce($1::date, current_date - 365)),
            date_trunc('month', coalesce($2::date, current_date)), interval '1 month') m)
        select m.month,
          (select count(*)::int from lrs l where l.status <> 'cancelled' and to_char(l.lr_date, 'YYYY-MM') = m.month) as lrs,
          (select coalesce(sum(l.total_amount), 0) from lrs l where l.status <> 'cancelled' and to_char(l.lr_date, 'YYYY-MM') = m.month) as booked,
          (select coalesce(sum(i.taxable_value), 0) from invoices i where i.status <> 'cancelled' and to_char(i.invoice_date, 'YYYY-MM') = m.month)
            - (select coalesce(sum(case n.note_type when 'credit' then n.taxable_value else -n.taxable_value end), 0) from party_notes n
               where n.status = 'active' and to_char(n.note_date, 'YYYY-MM') = m.month) as revenue,
          (select coalesce(sum(p.amount), 0) from payments p where p.status = 'active' and to_char(p.payment_date, 'YYYY-MM') = m.month) as received,
          (select coalesce(sum(x.amount), 0) from expenses x where to_char(x.expense_date, 'YYYY-MM') = m.month) as expenses
        from months m order by m.month`, [p.from ?? null, p.to ?? null]);
      rows.forEach((r) => { for (const k of ['booked', 'revenue', 'received', 'expenses']) r[k] = Number(r[k]); r.profit = round2((r.revenue as number) - (r.expenses as number)); });
      return {
        columns: [{ key: 'month', label: 'Month' }, { key: 'lrs', label: 'LRs', type: 'number' }, { key: 'booked', label: 'LR freight booked', type: 'money' },
          { key: 'revenue', label: 'Invoiced (net, excl. GST)', type: 'money' }, { key: 'received', label: 'Cash received', type: 'money' },
          { key: 'expenses', label: 'Expenses', type: 'money' }, { key: 'profit', label: 'Profit (invoiced − expenses)', type: 'money' }],
        rows, totals: sumCols(rows, ['lrs', 'booked', 'revenue', 'received', 'expenses', 'profit']),
        note: 'Profit uses invoiced revenue (excluding GST, after credit/debit notes) minus expenses. Cash received is shown separately.',
      };
    },
  },
  pnl: {
    title: 'Profit & loss summary', group: 'Profit',
    async run(db, p) {
      const a = [p.from ?? null, p.to ?? null];
      const inv = await db.one(`select coalesce(sum(taxable_value), 0) as v, coalesce(sum(cgst_amount + sgst_amount + igst_amount), 0) as gst from invoices
        where status <> 'cancelled' and ($1::date is null or invoice_date >= $1) and ($2::date is null or invoice_date <= $2)`, a);
      const notes = await db.one(`select coalesce(sum(case when note_type = 'credit' then taxable_value end), 0) as cr, coalesce(sum(case when note_type = 'debit' then taxable_value end), 0) as dr
        from party_notes where status = 'active' and ($1::date is null or note_date >= $1) and ($2::date is null or note_date <= $2)`, a);
      const exp = await db.query(`select category, sum(amount) as amount from expenses where ($1::date is null or expense_date >= $1) and ($2::date is null or expense_date <= $2)
        group by category order by 2 desc`, a);
      const rec = await db.one(`select coalesce(sum(amount), 0) as v from payments where status = 'active' and ($1::date is null or payment_date >= $1) and ($2::date is null or payment_date <= $2)`, a);
      const unbilled = await db.one(`select coalesce(sum(l.total_amount), 0) as v from lrs l where l.status = 'final'
        and not exists (select 1 from invoice_lrs il where il.lr_id = l.id and il.is_active) and ($1::date is null or l.lr_date >= $1) and ($2::date is null or l.lr_date <= $2)`, a);
      const revenue = round2(Number(inv!.v) - Number(notes!.cr) + Number(notes!.dr));
      const totalExp = round2(exp.reduce((s, e) => s + Number(e.amount), 0));
      const rows: Record<string, unknown>[] = [
        { section: 'Income', item: 'Freight invoiced (taxable value)', amount: Number(inv!.v) },
        { section: 'Income', item: 'Less: credit notes', amount: -Number(notes!.cr) },
        { section: 'Income', item: 'Add: debit notes', amount: Number(notes!.dr) },
        { section: 'Income', item: 'Net revenue', amount: revenue },
        ...exp.map((e) => ({ section: 'Expenses', item: e.category, amount: -Number(e.amount) })),
        { section: 'Expenses', item: 'Total expenses', amount: -totalExp },
        { section: 'Result', item: 'Net profit / (loss)', amount: round2(revenue - totalExp) },
        { section: 'For information (not in profit)', item: 'GST charged on invoices (payable to government)', amount: Number(inv!.gst) },
        { section: 'For information (not in profit)', item: 'Cash received from parties', amount: Number(rec!.v) },
        { section: 'For information (not in profit)', item: 'LR freight not yet invoiced', amount: Number(unbilled!.v) },
      ];
      return {
        columns: [{ key: 'section', label: 'Section' }, { key: 'item', label: 'Item' }, { key: 'amount', label: 'Amount', type: 'money' }],
        rows,
        note: 'Accrual basis: income is recognised when invoiced, expenses when recorded. Vendor payments settle bills and are not counted again.',
      };
    },
  },
  gst: {
    title: 'GST summary', group: 'Accounts',
    async run(db, p) {
      const rows = await db.query(`select * from (
          select to_char(invoice_date, 'YYYY-MM') as month, 'Invoices' as kind, tax_type, count(*)::int as docs, sum(taxable_value) as taxable,
                 sum(cgst_amount) as cgst, sum(sgst_amount) as sgst, sum(igst_amount) as igst
            from invoices where status <> 'cancelled' and ($1::date is null or invoice_date >= $1) and ($2::date is null or invoice_date <= $2) group by 1, 3
          union all
          select to_char(note_date, 'YYYY-MM'), case note_type when 'credit' then 'Credit notes' else 'Debit notes' end, '', count(*)::int,
                 sum(case note_type when 'credit' then -taxable_value else taxable_value end), sum(case note_type when 'credit' then -cgst_amount else cgst_amount end),
                 sum(case note_type when 'credit' then -sgst_amount else sgst_amount end), sum(case note_type when 'credit' then -igst_amount else igst_amount end)
            from party_notes where status = 'active' and ($1::date is null or note_date >= $1) and ($2::date is null or note_date <= $2) group by 1, 2
        ) x order by month, kind`, [p.from ?? null, p.to ?? null]);
      rows.forEach((r) => { for (const k of ['taxable', 'cgst', 'sgst', 'igst']) r[k] = Number(r[k]); r.total_gst = round2((r.cgst as number) + (r.sgst as number) + (r.igst as number)); });
      return {
        columns: [{ key: 'month', label: 'Month' }, { key: 'kind', label: 'Document' }, { key: 'tax_type', label: 'Tax type' }, { key: 'docs', label: 'Count', type: 'number' },
          { key: 'taxable', label: 'Taxable', type: 'money' }, { key: 'cgst', label: 'CGST', type: 'money' }, { key: 'sgst', label: 'SGST', type: 'money' },
          { key: 'igst', label: 'IGST', type: 'money' }, { key: 'total_gst', label: 'Total GST', type: 'money' }],
        rows, totals: sumCols(rows, ['docs', 'taxable', 'cgst', 'sgst', 'igst', 'total_gst']),
        note: 'RCM invoices carry no GST on the invoice (recipient pays). Verify with your CA before filing returns.',
      };
    },
  },
  cash_bank: {
    title: 'Cash / bank / UPI summary', group: 'Accounts',
    async run(db, p) {
      const rows = await db.query(`select mode, sum(received) as received, sum(paid_expenses) as paid_expenses, sum(paid_vendors) as paid_vendors from (
          select mode, amount as received, 0 as paid_expenses, 0 as paid_vendors from payments
            where status = 'active' and ($1::date is null or payment_date >= $1) and ($2::date is null or payment_date <= $2)
          union all
          select coalesce(payment_mode, 'Cash'), 0, amount, 0 from expenses
            where payment_type = 'paid' and ($1::date is null or expense_date >= $1) and ($2::date is null or expense_date <= $2)
          union all
          select mode, 0, 0, amount from vendor_payments
            where status = 'active' and ($1::date is null or payment_date >= $1) and ($2::date is null or payment_date <= $2)
        ) x group by mode order by mode`, [p.from ?? null, p.to ?? null]);
      rows.forEach((r) => { for (const k of ['received', 'paid_expenses', 'paid_vendors']) r[k] = Number(r[k]); r.net = round2((r.received as number) - (r.paid_expenses as number) - (r.paid_vendors as number)); });
      return {
        columns: [{ key: 'mode', label: 'Mode' }, { key: 'received', label: 'Received from parties', type: 'money' }, { key: 'paid_expenses', label: 'Expenses paid', type: 'money' },
          { key: 'paid_vendors', label: 'Paid to vendors', type: 'money' }, { key: 'net', label: 'Net in / (out)', type: 'money' }],
        rows, totals: sumCols(rows, ['received', 'paid_expenses', 'paid_vendors', 'net']),
        note: 'Actual money movement only. TDS deducted by parties is not cash and is excluded.',
      };
    },
  },
};

export const REPORT_LIST = Object.entries(REPORTS).map(([key, r]) => ({ key, title: r.title, group: r.group }));

export async function runReport(db: Db, key: string, p: P): Promise<ReportResult> {
  const r = REPORTS[key];
  if (!r) throw bad('Unknown report: ' + key);
  const out = await r.run(db, p);
  return { key, title: r.title, ...out };
}

// ======================================================================
// DASHBOARD
// ======================================================================
async function dashboard(db: Db, from: string, to: string) {
  const k = await db.one(`select
      (select count(*)::int from lrs where status <> 'cancelled') as total_lr,
      (select count(*)::int from lrs where status <> 'cancelled' and lr_date = (now() at time zone 'Asia/Kolkata')::date) as today_lr,
      (select count(*)::int from lrs where status <> 'cancelled' and lr_date between $1 and $2) as period_lr,
      (select count(*)::int from lrs where status = 'draft') as draft_lr,
      (select count(*)::int from lrs l where status = 'final' and not exists (select 1 from invoice_lrs il where il.lr_id = l.id and il.is_active)) as pending_billing,
      (select coalesce(sum(total_amount), 0) from lrs l where status = 'final' and not exists (select 1 from invoice_lrs il where il.lr_id = l.id and il.is_active)) as pending_billing_value,
      (select count(*)::int from invoices where status <> 'cancelled') as total_invoices,
      (select count(*)::int from invoices where status <> 'cancelled' and invoice_date between $1 and $2) as period_invoices,
      (select coalesce(sum(grand_total), 0) from invoices where status <> 'cancelled' and invoice_date between $1 and $2) as period_billed,
      (select coalesce(sum(grand_total + debit_total - credit_total - amount_paid), 0) from invoices where status = 'issued') as outstanding,
      (select count(*)::int from invoices where status = 'issued' and grand_total + debit_total - credit_total - amount_paid > 0.009) as pending_payments,
      (select count(*)::int from invoices where status = 'issued' and grand_total + debit_total - credit_total - amount_paid > 0.009
         and coalesce(due_date, invoice_date) < (now() at time zone 'Asia/Kolkata')::date) as overdue_invoices,
      (select coalesce(sum(amount), 0) from payments where status = 'active' and payment_date between $1 and $2) as period_received,
      (select coalesce(sum(amount), 0) from payments where status = 'active') as total_received,
      (select coalesce(sum(amount), 0) from expenses where expense_date between $1 and $2) as period_expenses,
      (select coalesce(sum(x.amount - coalesce((select sum(a.amount) from vendor_payment_allocations a join vendor_payments vp on vp.id = a.vendor_payment_id
          where a.expense_id = x.id and vp.status = 'active'), 0)), 0) from expenses x where x.payment_type = 'credit') as vendor_payable,
      (select count(*)::int from vehicles where is_active) as vehicles,
      (select count(*)::int from parties where is_active) as parties,
      (select count(*)::int from drivers where is_active) as drivers`, [from, to]);
  for (const key of Object.keys(k!)) k![key] = Number(k![key]);

  const monthly = await runReport(db, 'monthly', {
    from: (await db.one<{ d: string }>(`select (date_trunc('month', $1::date) - interval '5 months')::date::text d`, [to]))!.d, to,
  });
  const [recentLrs, recentInvoices, recentPayments] = await Promise.all([
    db.query(`select id, lr_number, lr_date, status, vehicle_number, consignor_name, consignee_name, delivery_station, total_amount
              from lrs order by created_at desc limit 8`),
    db.query(`select id, invoice_number, invoice_date, party_name, grand_total, status,
              grand_total + debit_total - credit_total - amount_paid as balance from invoices order by created_at desc limit 6`),
    db.query(`select id, receipt_number, payment_date, party_name, amount, mode, status from payments order by created_at desc limit 6`),
  ]);
  return { kpis: k, monthly: monthly.rows, recent_lrs: recentLrs, recent_invoices: recentInvoices, recent_payments: recentPayments, from, to };
}

// ======================================================================
// ALERTS
// ======================================================================
export interface Alert { key: string; kind: string; severity: 'high' | 'medium' | 'low'; title: string; detail: string; link: string }

export async function computeAlerts(db: Db, includeResolved = false): Promise<Alert[]> {
  const s = await db.one(`select alert_expiry_days, draft_alert_days from company_settings where id = 1`);
  const days = Number(s?.alert_expiry_days ?? 30);
  const draftDays = Number(s?.draft_alert_days ?? 2);
  const alerts: Alert[] = [];
  const today = `(now() at time zone 'Asia/Kolkata')::date`;

  const pend = await db.one(`select count(*)::int n, coalesce(sum(total_amount), 0) v, min(lr_date) oldest from lrs l where status = 'final'
    and not exists (select 1 from invoice_lrs il where il.lr_id = l.id and il.is_active)`);
  if (pend!.n > 0) alerts.push({ key: `pending-billing:${pend!.n}:${pend!.oldest}`, kind: 'billing', severity: 'medium', title: `${pend!.n} LR(s) waiting to be billed`,
    detail: `Freight ₹${Number(pend!.v).toLocaleString('en-IN')} not yet invoiced. Oldest LR dated ${pend!.oldest}.`, link: '/billing/new' });

  for (const r of await db.query(`select id, invoice_number, party_name, coalesce(due_date, invoice_date) due,
      grand_total + debit_total - credit_total - amount_paid bal, ${today} - coalesce(due_date, invoice_date) late
    from invoices where status = 'issued' and grand_total + debit_total - credit_total - amount_paid > 0.009 and coalesce(due_date, invoice_date) < ${today}
    order by due`)) {
    alerts.push({ key: `invoice-overdue:${r.id}:${r.due}`, kind: 'overdue', severity: Number(r.late) > 30 ? 'high' : 'medium',
      title: `Invoice ${r.invoice_number} overdue ${r.late} day(s)`, detail: `${r.party_name} · balance ₹${Number(r.bal).toLocaleString('en-IN')}`, link: `/billing/${r.id}` });
  }

  const docs: [string, string][] = [['insurance_expiry', 'Insurance'], ['fitness_expiry', 'Fitness'], ['permit_expiry', 'Permit'], ['puc_expiry', 'PUC'], ['rc_expiry', 'RC']];
  for (const [col, label] of docs) {
    for (const v of await db.query(`select id, vehicle_number, ${col} d, ${col} - ${today} left_days from vehicles where is_active and ${col} is not null and ${col} <= ${today} + $1::int`, [days])) {
      const left = Number(v.left_days);
      alerts.push({ key: `vehicle:${v.id}:${col}:${v.d}`, kind: 'vehicle', severity: left < 0 ? 'high' : 'medium',
        title: `${v.vehicle_number}: ${label} ${left < 0 ? `expired ${-left} day(s) ago` : `expires in ${left} day(s)`}`, detail: `Valid till ${v.d}`, link: '/vehicles' });
    }
  }
  for (const d of await db.query(`select id, name, licence_expiry d, licence_expiry - ${today} left_days from drivers where is_active and licence_expiry is not null and licence_expiry <= ${today} + $1::int`, [days])) {
    const left = Number(d.left_days);
    alerts.push({ key: `driver:${d.id}:licence:${d.d}`, kind: 'driver', severity: left < 0 ? 'high' : 'medium',
      title: `Driver ${d.name}: licence ${left < 0 ? `expired ${-left} day(s) ago` : `expires in ${left} day(s)`}`, detail: `Valid till ${d.d}`, link: '/drivers' });
  }
  for (const b of await db.query(`select x.id, v.name, x.bill_no, x.amount, coalesce(x.due_date, x.expense_date + 30) due,
      x.amount - coalesce((select sum(a.amount) from vendor_payment_allocations a join vendor_payments vp on vp.id = a.vendor_payment_id where a.expense_id = x.id and vp.status = 'active'), 0) bal
    from expenses x join vendors v on v.id = x.vendor_id where x.payment_type = 'credit' and coalesce(x.due_date, x.expense_date + 30) <= ${today}`)) {
    if (Number(b.bal) <= 0.009) continue;
    alerts.push({ key: `vendor-bill:${b.id}:${b.due}`, kind: 'vendor', severity: 'medium', title: `Vendor payment due: ${b.name}`,
      detail: `Bill ${b.bill_no ?? ''} · balance ₹${Number(b.bal).toLocaleString('en-IN')} · due ${b.due}`, link: '/vendors/payments' });
  }
  for (const p of await db.query(`select id, name from parties where is_active and (gstin is null or gstin = '') order by name`)) {
    alerts.push({ key: `party-gst:${p.id}`, kind: 'party', severity: 'low', title: `${p.name}: GSTIN missing`, detail: 'Add GSTIN if the party is registered (needed on invoices).', link: '/parties' });
  }
  for (const l of await db.query(`select id, lr_number, lr_date from lrs where status = 'draft' and lr_date <= ${today} - $1::int order by lr_date`, [draftDays])) {
    alerts.push({ key: `lr-draft:${l.id}`, kind: 'draft', severity: 'low', title: `Draft LR ${l.lr_number} not finalised`, detail: `Dated ${l.lr_date}`, link: `/lr/${l.id}/edit` });
  }

  if (includeResolved) return alerts;
  const resolved = new Set((await db.query<{ alert_key: string }>(`select alert_key from alert_resolutions`)).map((r) => r.alert_key));
  return alerts.filter((a) => !resolved.has(a.key));
}

// ======================================================================
// GLOBAL SEARCH
// ======================================================================
async function globalSearch(db: Db, q: string) {
  const pat = like(q);
  const veh = like(normalizeVehicleNo(q) || q);
  const [lrs, invoices, parties, vehicles, drivers, materials, stations, payments, vendors] = await Promise.all([
    db.query(`select id, lr_number as title, lr_date::text || ' · ' || coalesce(consignor_name, '') || ' → ' || coalesce(consignee_name, '') as subtitle, status
              from lrs where lr_number ilike $1 or eway_bill_no ilike $1 or invoice_no ilike $1 or vehicle_number ilike $2 or consignor_name ilike $1 or consignee_name ilike $1
              order by lr_date desc limit 8`, [pat, veh]),
    db.query(`select id, invoice_number as title, invoice_date::text || ' · ' || party_name || ' · ₹' || grand_total as subtitle, status::text
              from invoices where invoice_number ilike $1 or party_name ilike $1 order by invoice_date desc limit 6`, [pat]),
    db.query(`select id, name as title, coalesce(gstin, '') || ' ' || coalesce(city, '') as subtitle from parties where name ilike $1 or gstin ilike $1 or mobile ilike $1 order by name limit 6`, [pat]),
    db.query(`select id, vehicle_number as title, coalesce(vehicle_type, '') || ' ' || coalesce(owner_name, '') as subtitle from vehicles where vehicle_number ilike $1 order by vehicle_number limit 6`, [veh]),
    db.query(`select id, name as title, coalesce(mobile, '') || ' ' || coalesce(licence_number, '') as subtitle from drivers where name ilike $1 or mobile ilike $1 or licence_number ilike $1 limit 5`, [pat]),
    db.query(`select id, name as title, coalesce('HSN ' || hsn_code, '') as subtitle from materials where name ilike $1 or hsn_code ilike $1 limit 5`, [pat]),
    db.query(`select id, name as title, coalesce(district, '') || ' ' || coalesce(state, '') as subtitle from destinations where name ilike $1 limit 5`, [pat]),
    db.query(`select id, coalesce(receipt_number, 'Receipt') as title, payment_date::text || ' · ' || coalesce(party_name, '') || ' · ₹' || amount || coalesce(' · Ref ' || reference_no, '') as subtitle
              from payments where receipt_number ilike $1 or reference_no ilike $1 or party_name ilike $1 order by payment_date desc limit 5`, [pat]),
    db.query(`select id, name as title, coalesce(gstin, '') || ' ' || coalesce(mobile, '') as subtitle from vendors where name ilike $1 or gstin ilike $1 limit 5`, [pat]),
  ]);
  return { lrs, invoices, parties, vehicles, drivers, materials, stations, payments, vendors };
}

// ======================================================================
export function insightRoutes(db: Db) {
  const app = new Hono();

  app.get('/dashboard', async (c) => {
    const today = (await db.one<{ d: string }>(`select (now() at time zone 'Asia/Kolkata')::date::text d`))!.d;
    const from = dateQ(c, 'from') ?? today.slice(0, 8) + '01';
    const to = dateQ(c, 'to') ?? today;
    return c.json(await dashboard(db, from, to));
  });

  app.get('/reports', (c) => c.json(REPORT_LIST));
  app.get('/reports/:key', async (c) => {
    const p: P = {
      from: dateQ(c, 'from'), to: dateQ(c, 'to'), party_id: qp(c, 'party_id'), vehicle: qp(c, 'vehicle'), station: qp(c, 'station'),
      material: qp(c, 'material'), vendor_id: qp(c, 'vendor_id'), category_id: qp(c, 'category_id'), status: qp(c, 'status'),
    };
    return c.json(await runReport(db, c.req.param('key'), p));
  });

  app.get('/alerts', async (c) => c.json(await computeAlerts(db)));
  app.get('/alerts/resolved', async (c) => c.json(await db.query(`select * from alert_resolutions order by resolved_at desc limit 200`)));
  // Alert keys are generated by computeAlerts(), e.g. "vehicle:<id>:insurance:<date>"
  const alertKey = z.string({ required_error: 'key is required' }).trim().min(1, 'key is required').max(300, 'key is too long');
  app.post('/alerts/resolve', async (c) => {
    const d = await body(c, z.object({ key: alertKey, note: zs.text() }));
    const row = await db.one(
      `insert into alert_resolutions (alert_key, note) values ($1, $2)
       on conflict (alert_key) do update set resolved_at = now(), note = excluded.note
       returning alert_key, resolved_at, note`,
      [d.key, d.note ?? null]); // note is optional: store NULL, never undefined
    return c.json({ ok: true, resolved: row });
  });
  app.post('/alerts/unresolve', async (c) => {
    const d = await body(c, z.object({ key: alertKey }));
    const row = await db.one(`delete from alert_resolutions where alert_key = $1 returning alert_key`, [d.key]);
    if (!row) throw notFound('Resolved alert');
    return c.json({ ok: true });
  });

  app.get('/search', async (c) => {
    const q = (qp(c, 'q') ?? '').trim();
    if (q.length < 2) return c.json({});
    return c.json(await globalSearch(db, q));
  });

  app.get('/history/:table/:id', async (c) => {
    const allowed = ['parties', 'vehicles', 'drivers', 'materials', 'destinations', 'vendors', 'lrs', 'invoices', 'payments', 'party_notes',
      'expenses', 'trips', 'vendor_payments', 'company_settings', 'documents', 'expense_categories'];
    const table = c.req.param('table');
    if (!allowed.includes(table)) throw bad('Unknown table');
    return c.json(await db.query(`select id, action, changed_fields, changed_at, old_data, new_data from audit_logs
      where table_name = $1 and record_id = $2 order by changed_at desc limit 200`, [table, c.req.param('id')]));
  });

  // Vehicle / driver / party activity summaries
  app.get('/history-summary/vehicle/:id', async (c) => {
    const v = await db.one(`select * from vehicles where id = $1`, [c.req.param('id')]);
    if (!v) throw bad('Vehicle not found');
    const [lrs, trips, expenses] = await Promise.all([
      db.query(`select id, lr_number, lr_date, status, consignor_name, consignee_name, loading_station, delivery_station, total_amount
                from lrs where vehicle_number = $1 order by lr_date desc limit 100`, [v.vehicle_number]),
      db.query(`select id, trip_number, start_date, from_station, to_station, status from trips where vehicle_id = $1 order by start_date desc nulls last limit 50`, [v.id]),
      db.one(`select coalesce(sum(amount), 0) total, count(*)::int n from expenses where vehicle_id = $1`, [v.id]),
    ]);
    return c.json({ lrs, trips, expenses });
  });
  app.get('/history-summary/driver/:id', async (c) => {
    const id = c.req.param('id');
    const [lrs, trips] = await Promise.all([
      db.query(`select id, lr_number, lr_date, status, vehicle_number, loading_station, delivery_station from lrs where driver_id = $1 order by lr_date desc limit 100`, [id]),
      db.query(`select id, trip_number, start_date, vehicle_number, from_station, to_station, status from trips where driver_id = $1 order by start_date desc nulls last limit 50`, [id]),
    ]);
    return c.json({ lrs, trips });
  });
  app.get('/history-summary/party/:id', async (c) => {
    const id = c.req.param('id');
    const [summary, lrs, changes] = await Promise.all([
      db.one(`select count(*) filter (where consignor_id = $1)::int as as_consignor, count(*) filter (where consignee_id = $1)::int as as_consignee,
                     count(*) filter (where billing_party_id = $1)::int as as_billing, max(lr_date) as last_lr_date
              from lrs where status <> 'cancelled' and (consignor_id = $1 or consignee_id = $1 or billing_party_id = $1)`, [id]),
      db.query(`select id, lr_number, lr_date, status, consignor_name, consignee_name, delivery_station, total_amount
                from lrs where consignor_id = $1 or consignee_id = $1 or billing_party_id = $1 order by lr_date desc limit 50`, [id]),
      db.query(`select action, changed_fields, changed_at from audit_logs where table_name = 'parties' and record_id = $1 order by changed_at desc limit 30`, [id]),
    ]);
    return c.json({ ...summary, lrs, changes });
  });

  return app;
}
