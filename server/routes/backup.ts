import { Hono } from 'hono';
import type { Db } from '../db.js';
import { bad, conflict, downloadBody, notFound } from '../http.js';

/**
 * Tables in dependency (insert) order. Everything a business restore needs.
 * Excluded: profiles (auth users, future), schema_migrations, backup_* (meta).
 */
export const BACKUP_TABLES = [
  'company_settings', 'document_sequences', 'files',
  'parties', 'party_addresses', 'vehicles', 'drivers', 'vendors', 'destinations', 'materials', 'expense_categories',
  'trips', 'lrs', 'lr_materials', 'lr_documents', 'lr_signatures',
  'invoices', 'invoice_lrs', 'party_notes', 'payments', 'payment_allocations',
  'expenses', 'vendor_payments', 'vendor_payment_allocations',
  'documents', 'alert_resolutions', 'audit_logs',
] as const;

const IDENTITY_TABLES = new Set(['audit_logs', 'parties', 'vehicles', 'drivers']); // have "generated always" identity columns
export const BACKUP_FORMAT = 'sscr-tms-backup';

const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');

export async function createBackup(db: Db, opts: { includeFiles: boolean }) {
  const tables: Record<string, Record<string, unknown>[]> = {};
  let rows = 0;
  for (const t of BACKUP_TABLES) {
    if (t === 'files') {
      const files = await db.query(`select id, file_name, mime_type, size_bytes, sha256, created_at ${opts.includeFiles ? ', data' : ''} from files order by created_at`);
      if (opts.includeFiles) files.forEach((f) => { f.data = b64(f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data)); });
      tables.files = files;
    } else {
      // row_to_json keeps exact database values (numbers as text where needed, timestamps with zone)
      const order = t === 'audit_logs' ? 'order by id' : t === 'alert_resolutions' ? '' : 'order by created_at';
      tables[t] = (await db.query<{ r: Record<string, unknown> }>(`select row_to_json(x) r from public.${t} x ${order}`)).map((r) => (typeof r.r === 'string' ? JSON.parse(r.r) : r.r));
    }
    rows += tables[t].length;
  }
  const migrations = (await db.query<{ name: string }>(`select name from schema_migrations order by name`)).map((r) => r.name);
  return {
    format: BACKUP_FORMAT,
    version: 1,
    created_at: new Date().toISOString(),
    includes_files: opts.includeFiles,
    migrations,
    counts: Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length])),
    total_rows: rows,
    tables,
  };
}

async function columnsOf(db: Db, table: string) {
  return (await db.query<{ column_name: string; data_type: string }>(
    `select column_name, data_type from information_schema.columns where table_schema = 'public' and table_name = $1`, [table]));
}

/** Snapshot (no file bytes) kept inside the DB before destructive bulk operations; the last 10 are kept. */
export async function takeSnapshot(db: Db, reason: string) {
  const data = await createBackup(db, { includeFiles: false });
  const r = await db.one(`insert into backup_snapshots (reason, data) values ($1, $2) returning id, created_at`, [reason, JSON.stringify(data)]);
  await db.query(`delete from backup_snapshots where id not in (select id from backup_snapshots order by id desc limit 10)`);
  await db.query(`insert into backup_log (kind, status, details) values ('snapshot', 'completed', $1)`, [JSON.stringify({ reason, rows: data.total_rows, snapshot_id: r!.id })]);
  return r;
}

/**
 * Replace ALL business data with the backup's data, in one transaction.
 * Triggers are disabled during the load so stored values (timestamps, statuses,
 * computed totals) come back exactly as they were.
 */
export async function restoreBackup(db: Db, backup: any) {
  if (!backup || backup.format !== BACKUP_FORMAT || typeof backup.tables !== 'object') throw bad('This is not a backup file from this system');
  if (backup.tables.files?.length && !backup.includes_files) {
    // files table present without bytes: documents can't be restored
    if ((backup.tables.documents ?? []).length) throw bad('This backup was made without document files. Use a backup that includes files.');
  }
  await takeSnapshot(db, 'Automatic copy before restore');
  const counts: Record<string, number> = {};
  await db.tx(async (t) => {
    for (const tb of BACKUP_TABLES) await t.exec(`alter table public.${tb} disable trigger user`);
    try {
      await t.exec(`truncate ${[...BACKUP_TABLES].reverse().map((x) => 'public.' + x).join(', ')} cascade`);
      for (const tb of BACKUP_TABLES) {
        const rows: Record<string, unknown>[] = backup.tables[tb] ?? [];
        counts[tb] = rows.length;
        if (!rows.length) continue;
        const cols = await columnsOf(t, tb);
        const colNames = new Set(cols.map((c) => c.column_name));
        const typeOf = Object.fromEntries(cols.map((c) => [c.column_name, c.data_type]));
        for (const row of rows) {
          const keys = Object.keys(row).filter((k) => colNames.has(k));
          const vals = keys.map((k) => {
            const v = row[k];
            if (v === null || v === undefined) return null;
            if (typeOf[k] === 'bytea') return new Uint8Array(Buffer.from(String(v), 'base64'));
            if (typeOf[k] === 'jsonb' || typeOf[k] === 'json') return JSON.stringify(v);
            if (typeOf[k] === 'ARRAY') return v;
            return v;
          });
          const override = IDENTITY_TABLES.has(tb) ? ' overriding system value' : '';
          await t.query(`insert into public.${tb} (${keys.join(', ')})${override} values (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, vals);
        }
      }
      // identity counters continue after restored values
      await t.exec(`select setval(pg_get_serial_sequence('public.audit_logs', 'id'), coalesce((select max(id) from public.audit_logs), 0) + 1, false)`);
      for (const [tb, col] of [['parties', 'party_code'], ['vehicles', 'vehicle_code'], ['drivers', 'driver_code']]) {
        await t.exec(`select setval(pg_get_serial_sequence('public.${tb}', '${col}'), coalesce((select max(${col}) from public.${tb}), 0) + 1, false)`);
      }
    } finally {
      for (const tb of BACKUP_TABLES) await t.exec(`alter table public.${tb} enable trigger user`);
    }
  });
  await db.query(`insert into backup_log (kind, status, details) values ('restore', 'completed', $1)`, [JSON.stringify({ from: backup.created_at, counts })]);
  return counts;
}

export function backupRoutes(db: Db) {
  const app = new Hono();

  app.get('/', async (c) => {
    const includeFiles = c.req.query('files') !== '0';
    try {
      const data = await createBackup(db, { includeFiles });
      const json = JSON.stringify(data);
      await db.query(`insert into backup_log (kind, status, details) values ('export', 'completed', $1)`,
        [JSON.stringify({ rows: data.total_rows, bytes: json.length, includes_files: includeFiles })]);
      const stamp = data.created_at.slice(0, 16).replace(/[:T]/g, '-');
      return new Response(downloadBody(json).body, {
        headers: {
          'content-type': 'application/json',
          'content-disposition': `attachment; filename="sscr-backup-${stamp}.json"`,
        },
      });
    } catch (e) {
      await db.query(`insert into backup_log (kind, status, details) values ('export', 'failed', $1)`, [JSON.stringify({ error: String((e as Error).message) })]);
      throw e;
    }
  });

  app.post('/restore', async (c) => {
    if (c.req.query('confirm') !== 'REPLACE-ALL-DATA') throw conflict('Restore must be confirmed', 'confirm_required');
    let backup: unknown;
    try { backup = await c.req.json(); } catch { throw bad('The backup file could not be read (invalid JSON)'); }
    try {
      const counts = await restoreBackup(db, backup);
      return c.json({ ok: true, counts });
    } catch (e) {
      await db.query(`insert into backup_log (kind, status, details) values ('restore', 'failed', $1)`, [JSON.stringify({ error: String((e as Error).message) })]).catch(() => {});
      throw e;
    }
  });

  app.get('/log', async (c) => c.json(await db.query(`select * from backup_log order by created_at desc limit 50`)));
  app.get('/snapshots', async (c) => c.json(await db.query(`select id, reason, created_at, (data ->> 'total_rows')::int as rows from backup_snapshots order by id desc`)));
  app.get('/snapshots/:id', async (c) => {
    const s = await db.one(`select data, created_at from backup_snapshots where id = $1`, [c.req.param('id')]);
    if (!s) throw notFound('Snapshot');
    return new Response(typeof s.data === 'string' ? s.data : JSON.stringify(s.data), {
      headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="sscr-snapshot-${c.req.param('id')}.json"` },
    });
  });

  return app;
}
