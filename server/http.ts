import type { Context } from 'hono';
import { z, type ZodTypeAny } from 'zod';

export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string, public details?: unknown) {
    super(message);
  }
}

export const bad = (msg: string, details?: unknown) => new HttpError(400, msg, 'bad_request', details);
export const notFound = (what = 'Record') => new HttpError(404, `${what} not found`, 'not_found');
export const conflict = (msg: string, code = 'conflict', details?: unknown) => new HttpError(409, msg, code, details);

/** Translate Postgres errors into messages an office user can act on. */
export function pgToHttp(e: any): HttpError | null {
  const code: string | undefined = e?.code;
  if (!code || typeof code !== 'string' || code.length !== 5) return null;
  const constraint: string = e.constraint_name ?? e.constraint ?? '';
  const msg: string = e.message ?? '';
  const has = (s: string) => constraint.includes(s) || msg.includes(s);
  if (code === '23505') {
    if (has('vehicle_number')) return conflict('This vehicle number already exists in Vehicle Master.', 'duplicate');
    if (has('lrs_number')) return conflict('This GR / LR number is already used. LR numbers must be unique.', 'duplicate');
    if (has('invoices_number')) return conflict('This invoice number is already used.', 'duplicate');
    if (has('invoice_lrs_lr_once')) return conflict('One of the selected LRs is already billed on another invoice.', 'already_billed');
    if (has('drivers_licence')) return conflict('A driver with this licence number already exists.', 'duplicate');
    if (has('materials_name')) return conflict('A material with this name already exists.', 'duplicate');
    if (has('destinations_name')) return conflict('This station already exists.', 'duplicate');
    if (has('expense_categories_name')) return conflict('This expense category already exists.', 'duplicate');
    if (has('one_default')) return conflict('Only one address can be marked as default.', 'duplicate');
    if (has('payments_reference')) return conflict('A receipt with this reference / cheque / UTR number is already recorded for this party.', 'duplicate');
    if (has('vendor_payments_reference')) return conflict('A payment with this reference is already recorded for this vendor.', 'duplicate');
    if (has('receipt') || has('payment_number')) return conflict('This receipt / payment number is already used.', 'duplicate');
    if (has('party_notes_number')) return conflict('This note number is already used.', 'duplicate');
    if (has('trip_number')) return conflict('This trip number is already used.', 'duplicate');
    return conflict('A record with the same unique value already exists.', 'duplicate');
  }
  if (code === '23514') {
    if (has('gstin')) return bad('GSTIN format is invalid (15 characters, e.g. 22AAAAA0000A1Z5).');
    if (has('pin_code')) return bad('PIN code must be 6 digits.');
    if (has('state_code')) return bad('State code must be 2 digits.');
    if (has('cancel_reason')) return bad('Please give a reason for cancelling.');
    if (has('credit_vendor')) return bad('A credit (unpaid) bill needs a vendor.');
    return bad('Some values are not valid (' + (constraint || msg) + ').');
  }
  if (code === '23503') {
    return conflict('This record is used by other records and cannot be removed. Mark it inactive instead.', 'in_use');
  }
  if (code === '23502') return bad(`A required value is missing (${e.column_name ?? e.column ?? ''}).`);
  if (code === '22P02' || code === '22007' || code === '22008') return bad('A value has the wrong format: ' + msg);
  if (code === '22003') return bad('A number is too large.');
  if (code === 'P0001') return bad(msg); // our own RAISE EXCEPTION messages are written for users
  return null;
}

export async function body<S extends ZodTypeAny>(c: Context, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw bad('Request body must be JSON');
  }
  const r = schema.safeParse(raw);
  if (!r.success) {
    const first = r.error.issues[0];
    throw bad(`${first.path.join('.') || 'value'}: ${first.message}`, r.error.issues);
  }
  return r.data;
}

/** Common zod helpers: blank strings become null */
export const zs = {
  text: () => z.preprocess((v) => (typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : v), z.string().max(5000).nullable().optional()),
  reqText: (label = 'value') => z.string({ required_error: `${label} is required` }).trim().min(1, `${label} is required`).max(2000),
  num: () => z.preprocess((v) => (v === '' || v === undefined ? null : typeof v === 'string' ? Number(v) : v), z.number({ invalid_type_error: 'must be a number' }).finite().nullable().optional()),
  money: () => z.preprocess((v) => (v === '' || v === undefined ? null : typeof v === 'string' ? Number(v) : v), z.number().finite().min(0, 'cannot be negative').max(1e12).nullable().optional()),
  date: () => z.preprocess((v) => (v === '' ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD').nullable().optional()),
  uuid: () => z.preprocess((v) => (v === '' ? null : v), z.string().uuid().nullable().optional()),
};

export function qp(c: Context, name: string): string | undefined {
  const v = c.req.query(name);
  return v === undefined || v === '' ? undefined : v;
}

export function dateQ(c: Context, name: string): string | undefined {
  const v = qp(c, name);
  if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw bad(`${name} must be a date (YYYY-MM-DD)`);
  return v;
}

/** Builds "where" clauses with numbered parameters. */
export class Where {
  parts: string[] = [];
  params: unknown[] = [];
  constructor(start: unknown[] = []) { this.params = [...start]; }
  p(v: unknown) { this.params.push(v); return `$${this.params.length}`; }
  add(sqlFn: (p: (v: unknown) => string) => string) { this.parts.push(sqlFn((v) => this.p(v))); return this; }
  get sql() { return this.parts.length ? 'where ' + this.parts.join(' and ') : ''; }
  get and() { return this.parts.length ? ' and ' + this.parts.join(' and ') : ''; }
}

/** "% %" ILIKE pattern with LIKE wildcards escaped */
export const like = (q: string) => '%' + q.replace(/[\\%_]/g, (m) => '\\' + m) + '%';

/**
 * Response body for large downloads. Vercel Functions refuse buffered responses over 4.5 MB,
 * but streamed responses have no size limit, so anything near that size is sent in chunks.
 * Small bodies are returned as-is (with a Content-Length).
 */
export const STREAM_ABOVE_BYTES = 4 * 1024 * 1024;
export function downloadBody(data: Uint8Array | string): { body: BodyInit; length?: number } {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  if (bytes.length <= STREAM_ABOVE_BYTES) return { body: bytes as unknown as BodyInit, length: bytes.length };
  const CHUNK = 256 * 1024;
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) { controller.close(); return; }
      controller.enqueue(bytes.subarray(offset, Math.min(offset + CHUNK, bytes.length)));
      offset += CHUNK;
    },
  });
  return { body: stream };
}
