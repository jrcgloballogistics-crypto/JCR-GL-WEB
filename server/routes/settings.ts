import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { bad, body, notFound } from '../http.js';
import { updateRow } from './masters.js';
import { GSTIN_RE } from '../../shared/india.js';

const SETTINGS_COLUMNS = [
  'company_name', 'header_blessing', 'address_line1', 'address_line2', 'city', 'tehsil', 'district', 'state', 'state_code', 'pin_code',
  'gstin', 'pan', 'phones', 'email', 'website', 'logo_file_id', 'signature_file_id',
  'bank_name', 'bank_account_no', 'bank_ifsc', 'bank_branch', 'bank_account_holder', 'bank_upi_id', 'authorised_signatory', 'invoice_declaration',
  'lr_title', 'lr_caution_text', 'lr_terms', 'lr_declaration', 'invoice_title', 'invoice_terms', 'payment_terms', 'invoice_due_days',
  'default_pickup_type', 'default_delivery_type', 'default_payment_status', 'default_weight_unit', 'default_sac_code',
  'cgst_rate', 'sgst_rate', 'igst_rate', 'pdf_settings', 'fy_start_month', 'doc_max_mb', 'doc_allowed_types',
  'alert_expiry_days', 'draft_alert_days',
  'detention_free_hours', 'detention_grace_hours', 'detention_min_hours', 'detention_basis', 'detention_rate_per_hour', 'detention_rate_per_day',
];
const NUM = new Set(['cgst_rate', 'sgst_rate', 'igst_rate', 'invoice_due_days', 'fy_start_month', 'doc_max_mb', 'alert_expiry_days', 'draft_alert_days',
  'detention_free_hours', 'detention_grace_hours', 'detention_min_hours', 'detention_rate_per_hour', 'detention_rate_per_day']);
/** NOT NULL numeric settings: a blank field means 0 */
const ZERO_IF_BLANK = new Set(['detention_free_hours', 'detention_grace_hours', 'detention_min_hours', 'detention_rate_per_hour', 'detention_rate_per_day']);

/** Company details frozen into each LR / invoice so old documents never change. */
export async function companySnapshot(db: Db) {
  return db.one(
    `select company_name, header_blessing, address_line1, address_line2, city, tehsil, district, state, state_code, pin_code,
            gstin, pan, phones, email, website, logo_file_id, signature_file_id, bank_name, bank_account_no, bank_ifsc, bank_branch,
            bank_account_holder, bank_upi_id, authorised_signatory, invoice_declaration,
            lr_title, lr_caution_text, lr_terms, lr_declaration, invoice_title, invoice_terms, default_sac_code, pdf_settings
     from company_settings where id = 1`);
}

export function settingsRoutes(db: Db) {
  const app = new Hono();

  app.get('/', async (c) => {
    const s = await db.one(`select * from company_settings where id = 1`);
    if (!s) throw notFound('Settings');
    return c.json(s);
  });

  app.put('/', async (c) => {
    const input = (await c.req.json()) as Record<string, unknown>;
    const row: Record<string, unknown> = {};
    for (const k of SETTINGS_COLUMNS) {
      if (!(k in input)) continue;
      let v = input[k];
      if (typeof v === 'string') v = v.trim() === '' ? null : v.trim();
      if (v === null && ZERO_IF_BLANK.has(k)) v = 0;
      if (v !== null && NUM.has(k)) {
        v = Number(v);
        if (!Number.isFinite(v as number)) throw bad(`${k.replace(/_/g, ' ')} must be a number`);
      }
      row[k] = v;
    }
    if (row.company_name === null) throw bad('Company name is required');
    if (typeof row.gstin === 'string') {
      row.gstin = row.gstin.toUpperCase();
      if (!GSTIN_RE.test(row.gstin as string)) throw bad('Company GSTIN format is invalid');
    }
    for (const k of ['cgst_rate', 'sgst_rate', 'igst_rate']) {
      if (k in row && (row[k] === null || (row[k] as number) < 0 || (row[k] as number) > 100)) throw bad('GST rates must be between 0 and 100');
    }
    for (const k of ZERO_IF_BLANK) {
      if (k in row && (row[k] as number) < 0) throw bad(`${k.replace(/_/g, ' ')} cannot be negative`);
    }
    if ('detention_basis' in row && row.detention_basis !== 'hour' && row.detention_basis !== 'day') throw bad('Detention basis must be per hour or per day');
    if (typeof row.bank_ifsc === 'string') row.bank_ifsc = row.bank_ifsc.toUpperCase();
    if (row.lr_title === null) delete row.lr_title;
    if (row.invoice_title === null) delete row.invoice_title;
    const s = await updateRow(db, 'company_settings', '1', row);
    return c.json(s);
  });

  app.get('/sequences', async (c) => {
    const rows = await db.query(`select s.*, public.peek_document_number(s.doc_type) as next_suggestion from document_sequences s order by doc_type`);
    return c.json(rows);
  });

  app.put('/sequences/:type', async (c) => {
    const d = await body(c, z.object({
      mode: z.enum(['manual', 'auto']).optional(),
      prefix: z.string().max(20).default(''),
      suffix: z.string().max(20).default(''),
      next_number: z.coerce.number().int().min(1).max(1e12),
      padding: z.coerce.number().int().min(0).max(10).default(0),
    }));
    const r = await db.one(
      `update document_sequences set mode = coalesce($2, mode), prefix = $3, suffix = $4, next_number = $5, padding = $6
       where doc_type = $1 returning *, public.peek_document_number(doc_type) as next_suggestion`,
      [c.req.param('type'), d.mode ?? null, d.prefix, d.suffix, d.next_number, d.padding]);
    if (!r) throw notFound('Sequence');
    return c.json(r);
  });

  app.get('/sequences/:type/next', async (c) => {
    const r = await db.one(`select public.peek_document_number($1) as next, (select mode from document_sequences where doc_type = $1) as mode`, [c.req.param('type')]);
    return c.json(r);
  });

  return app;
}
