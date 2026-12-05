/**
 * One small database interface over two drivers:
 *  - postgres.js  for the real database (Supabase PostgreSQL), via DATABASE_URL
 *  - PGlite       for automated tests and offline trial runs ("pglite:" / "memory:")
 * Results are normalised: date/timestamp -> ISO strings, numeric -> string, int8 -> number.
 */
import postgres from 'postgres';
import { mkdirSync } from 'node:fs';

export interface Db {
  kind: 'postgres' | 'pglite';
  query<T = Record<string, any>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** First row or null */
  one<T = Record<string, any>>(sql: string, params?: unknown[]): Promise<T | null>;
  /** Multi-statement SQL without parameters (migrations) */
  exec(sql: string): Promise<void>;
  /** Run fn inside a transaction; nested calls reuse the outer transaction */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/**
 * Query parameters: a value left out (undefined) means SQL NULL, for BOTH drivers.
 * postgres.js (Supabase) rejects undefined with UNDEFINED_VALUE while PGlite silently uses NULL,
 * so without this an optional field left out of a request worked locally but failed online.
 */
export const sqlParams = (params: readonly unknown[]) => params.map((v) => (v === undefined ? null : v));

const tsToIso = (x: string) => {
  // "2026-11-13 10:00:00.123+05:30" / "+00" -> ISO 8601
  let s = x.replace(' ', 'T');
  if (/[+-]\d\d$/.test(s)) s += ':00';
  return s;
};

function wrapPostgres(sql: postgres.Sql | postgres.TransactionSql, root: postgres.Sql, inTx: boolean): Db {
  const self: Db = {
    kind: 'postgres',
    async query(text, params = []) {
      return (await (sql as postgres.Sql).unsafe(text, sqlParams(params) as any[])) as any;
    },
    async one(text, params) {
      const r = await self.query(text, params);
      return (r[0] as any) ?? null;
    },
    async exec(text) {
      await (sql as postgres.Sql).unsafe(text);
    },
    async tx(fn) {
      if (inTx) return fn(self);
      return (await root.begin((t) => fn(wrapPostgres(t, root, true)))) as any;
    },
    async close() {
      await root.end({ timeout: 5 });
    },
  };
  return self;
}

/** TLS unless the URL says otherwise (sslmode=…) or the database is on this computer. */
export function sslFor(url: string): false | 'require' | undefined {
  if (/[?&]sslmode=/i.test(url)) return undefined; // postgres.js reads sslmode from the URL
  let host = '';
  try { host = new URL(url).hostname; } catch { /* unusual URL: let postgres.js parse it */ }
  return /^(localhost|127\.0\.0\.1|::1|\[::1\])$/.test(host) ? false : 'require';
}

export function connectPostgres(url: string): Db {
  const serverless = !!process.env.VERCEL;
  const ssl = sslFor(url);
  const sql = postgres(url, {
    // Serverless: few connections per function instance (many instances may run at once);
    // use Supabase's transaction pooler (port 6543) so they share a small pool.
    max: serverless ? 3 : 5,
    prepare: false, // required for Supabase's transaction pooler (port 6543)
    idle_timeout: serverless ? 5 : 20,
    max_lifetime: 60 * 10,
    connect_timeout: 15,
    ...(ssl === undefined ? {} : { ssl }),
    onnotice: () => {},
    types: {
      dates: { to: 1184, from: [1082, 1114, 1184], serialize: (x: unknown) => x, parse: (x: string) => (x.length === 10 ? x : tsToIso(x)) },
      int8: { to: 20, from: [20], serialize: (x: unknown) => String(x), parse: (x: string) => Number(x) },
      // json/jsonb: a string IS the JSON text already (as PGlite treats it); only objects get encoded.
      // postgres.js' default JSON.stringify()s strings again, which stored company snapshots as
      // a JSON string instead of an object on Supabase (company & bank details missing on PDFs).
      json: { to: 114, from: [114, 3802], serialize: (x: unknown) => (typeof x === 'string' ? x : JSON.stringify(x)), parse: (x: string) => JSON.parse(x) },
    } as any,
  });
  return wrapPostgres(sql, sql, false);
}

export async function connectPglite(dataDir?: string): Promise<Db> {
  if (dataDir) mkdirSync(dataDir, { recursive: true });
  const { PGlite } = await import('@electric-sql/pglite');
  const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
  const parsers = {
    1082: (x: string) => x,
    1114: (x: string) => tsToIso(x),
    1184: (x: string) => tsToIso(x),
    1700: (x: string) => x,
    20: (x: string) => Number(x),
  };
  const pg = new PGlite({ dataDir, extensions: { pg_trgm }, parsers } as any);
  await pg.waitReady;

  // PGlite is single-connection: serialise transactions with a queue.
  let chain: Promise<unknown> = Promise.resolve();
  const make = (q: { query: typeof pg.query; exec: typeof pg.exec }, inTx: boolean): Db => {
    const self: Db = {
      kind: 'pglite',
      async query(text, params = []) {
        return (await q.query(text, sqlParams(params) as any[])).rows as any;
      },
      async one(text, params) {
        const r = await self.query(text, params);
        return (r[0] as any) ?? null;
      },
      async exec(text) {
        await q.exec(text);
      },
      async tx(fn) {
        if (inTx) return fn(self);
        const run = chain.then(() => pg.transaction((t) => fn(make(t as any, true))));
        chain = run.catch(() => {});
        return run as any;
      },
      async close() {
        await pg.close();
      },
    };
    return self;
  };
  return make(pg as any, false);
}

/** DATABASE_URL: postgres://… | pglite:<folder> | memory: */
export async function connect(url: string | undefined): Promise<Db> {
  if (!url) throw new Error('DATABASE_URL is not set (see .env.example and docs/SETUP.md)');
  if (url === 'memory:') return connectPglite();
  if (url.startsWith('pglite:')) return connectPglite(url.slice('pglite:'.length));
  return connectPostgres(url);
}
