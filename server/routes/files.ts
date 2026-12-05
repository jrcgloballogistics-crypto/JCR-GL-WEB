import { Hono } from 'hono';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Db } from '../db.js';
import { bad, body, downloadBody, like, notFound, qp, Where, zs } from '../http.js';
import { insertRow, updateRow } from './masters.js';

export const DOC_CATEGORIES = ['LR document', 'Invoice', 'E-way bill', 'Vehicle insurance', 'Fitness certificate', 'Permit', 'PUC', 'RC',
  'Driver licence', 'Vendor bill', 'Payment proof', 'Company document', 'Other'] as const;

/** Detect real file type from the first bytes (never trust the extension alone). */
export function sniff(buf: Uint8Array): { mime: string; ext: string } | null {
  const b = (i: number) => buf[i];
  if (b(0) === 0x25 && b(1) === 0x50 && b(2) === 0x44 && b(3) === 0x46) return { mime: 'application/pdf', ext: 'pdf' };
  if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) return { mime: 'image/png', ext: 'png' };
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (b(0) === 0x52 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x46 && b(8) === 0x57 && b(9) === 0x45 && b(10) === 0x42 && b(11) === 0x50) return { mime: 'image/webp', ext: 'webp' };
  return null;
}

export async function storeFile(db: Db, name: string, data: Uint8Array, maxMb?: number) {
  const s = await db.one(`select doc_max_mb, doc_allowed_types from company_settings where id = 1`);
  const limit = (maxMb ?? Number(s?.doc_max_mb ?? 4)) * 1024 * 1024;
  if (!data.length) throw bad('The file is empty');
  if (data.length > limit) throw bad(`File is too large (${(data.length / 1048576).toFixed(1)} MB). Maximum is ${limit / 1048576} MB.`);
  const kind = sniff(data);
  const allowed = String(s?.doc_allowed_types ?? 'pdf,jpg,jpeg,png,webp').split(',').map((x) => x.trim().toLowerCase());
  if (!kind || !(allowed.includes(kind.ext) || (kind.ext === 'jpg' && allowed.includes('jpeg')))) {
    throw bad(`Only these file types are allowed: ${allowed.join(', ').toUpperCase()}. The file content was not recognised as one of them.`);
  }
  const sha = createHash('sha256').update(data).digest('hex');
  const existing = await db.one(`select id, file_name, mime_type, size_bytes from files where sha256 = $1 and size_bytes = $2`, [sha, data.length]);
  if (existing) return existing;
  const safeName = name.replace(/[^\w.\- ()]/g, '_').slice(0, 150) || `file.${kind.ext}`;
  return db.one(`insert into files (file_name, mime_type, size_bytes, sha256, data) values ($1, $2, $3, $4, $5)
                 returning id, file_name, mime_type, size_bytes`, [safeName, kind.mime, data.length, sha, data]);
}

const docSchema = z.object({
  file_id: z.string().uuid(),
  category: z.enum(DOC_CATEGORIES),
  title: zs.reqText('title'),
  doc_number: zs.text(),
  doc_date: zs.date(),
  expiry_date: zs.date(),
  party_id: zs.uuid(), vehicle_id: zs.uuid(), driver_id: zs.uuid(), vendor_id: zs.uuid(), lr_id: zs.uuid(),
  invoice_id: zs.uuid(), payment_id: zs.uuid(), expense_id: zs.uuid(), trip_id: zs.uuid(),
  notes: zs.text(),
});

const DOC_SELECT = `d.*, f.file_name, f.mime_type, f.size_bytes, p.name as party_name, v.vehicle_number, dr.name as driver_name,
  ve.name as vendor_name, l.lr_number, i.invoice_number, pay.receipt_number, t.trip_number
  from documents d join files f on f.id = d.file_id
  left join parties p on p.id = d.party_id left join vehicles v on v.id = d.vehicle_id left join drivers dr on dr.id = d.driver_id
  left join vendors ve on ve.id = d.vendor_id left join lrs l on l.id = d.lr_id left join invoices i on i.id = d.invoice_id
  left join payments pay on pay.id = d.payment_id left join trips t on t.id = d.trip_id`;

export function fileRoutes(db: Db) {
  const app = new Hono();

  // Upload: multipart/form-data with field "file"
  app.post('/files', async (c) => {
    const form = await c.req.parseBody();
    const f = form.file;
    if (!f || typeof f === 'string') throw bad('No file received');
    const saved = await storeFile(db, f.name, new Uint8Array(await f.arrayBuffer()));
    return c.json(saved, 201);
  });

  app.get('/files/:id', async (c) => {
    const f = await db.one(`select file_name, mime_type, data from files where id = $1`, [c.req.param('id')]);
    if (!f) throw notFound('File');
    const data: Uint8Array = f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data);
    const disp = c.req.query('download') ? 'attachment' : 'inline';
    const out = downloadBody(data);
    return new Response(out.body, {
      headers: {
        'content-type': f.mime_type,
        ...(out.length !== undefined ? { 'content-length': String(out.length) } : {}),
        'content-disposition': `${disp}; filename="${encodeURIComponent(f.file_name)}"`,
        'cache-control': 'private, max-age=3600',
        'x-content-type-options': 'nosniff',
      },
    });
  });

  app.get('/documents', async (c) => {
    const w = new Where();
    const q = qp(c, 'q');
    if (q) w.add((p) => { const x = p(like(q)); return `(d.title ilike ${x} or d.doc_number ilike ${x} or d.notes ilike ${x} or f.file_name ilike ${x} or p.name ilike ${x} or v.vehicle_number ilike ${x} or l.lr_number ilike ${x})`; });
    const cat = qp(c, 'category'); if (cat) w.add((p) => `d.category = ${p(cat)}`);
    for (const k of ['party_id', 'vehicle_id', 'driver_id', 'vendor_id', 'lr_id', 'invoice_id', 'payment_id', 'expense_id', 'trip_id']) {
      const v = qp(c, k); if (v) w.add((p) => `d.${k} = ${p(v)}`);
    }
    return c.json(await db.query(`select ${DOC_SELECT} ${w.sql} order by d.created_at desc limit 1000`, w.params));
  });

  app.post('/documents', async (c) => {
    const d = await body(c, docSchema);
    const row = await insertRow(db, 'documents', d);
    return c.json(await db.one(`select ${DOC_SELECT} where d.id = $1`, [row!.id]), 201);
  });

  app.put('/documents/:id', async (c) => {
    const d = await body(c, docSchema);
    const r = await updateRow(db, 'documents', c.req.param('id'), d);
    if (!r) throw notFound('Document');
    return c.json(await db.one(`select ${DOC_SELECT} where d.id = $1`, [r.id]));
  });

  app.delete('/documents/:id', async (c) => {
    await db.tx(async (t) => {
      const d = await t.one(`delete from documents where id = $1 returning file_id`, [c.req.param('id')]);
      if (!d) throw notFound('Document');
      // remove the file bytes only if nothing else uses them
      await t.query(`delete from files f where f.id = $1
        and not exists (select 1 from documents x where x.file_id = f.id)
        and not exists (select 1 from company_settings s where s.logo_file_id = f.id or s.signature_file_id = f.id)`, [d.file_id]);
    });
    return c.json({ ok: true });
  });

  return app;
}
