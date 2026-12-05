/**
 * The Vercel function entry (api/index.ts) exactly as deployed, against an in-memory database.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { connect, sqlParams, sslFor, type Db } from '../server/db.js';
import { listMigrations, migrate } from '../server/migrate.js';
import { downloadBody, STREAM_ABOVE_BYTES } from '../server/http.js';
import { makeHandler, originalRequest } from '../api/index.js';
import { loginCookie, TEST_ENV } from './testAuth.js';

const BASE = 'https://sscr-tms.vercel.app';
const C = { 'x-sscr-client': '1' };
const env = (over: Record<string, string | undefined> = {}) => () => ({ ...TEST_ENV, DATABASE_URL: 'memory:', ...over });

async function migratedDb() { const db = await connect('memory:'); await migrate(db); return db; }
const withDb = (db: Db) => makeHandler({ env: env(), connectDb: async () => db, allowLocalDatabase: true });
const body = async (r: Response) => JSON.parse(await r.text());
type Handler = ReturnType<typeof makeHandler>;
/** Logs in through the deployed function (rewritten URL form) and returns request headers with the session cookie. */
async function authed(h: Handler) {
  const cookie = await loginCookie((u, i) => h(new Request(String(u).replace('/api/auth/login', '/api?__route=auth/login'), i)), BASE);
  return { ...C, cookie };
}

describe('Vercel function entry', () => {
  it('refuses to start without complete login settings', async () => {
    for (const over of [{ OWNER_EMAIL: '' }, { OWNER_PASSWORD: '' }, { APP_SESSION_SECRET: '' }, { APP_SESSION_SECRET: 'too-short' }, { OWNER_PASSWORD: 'short' }]) {
      const h = makeHandler({ env: env(over), allowLocalDatabase: true });
      const r = await h(new Request(`${BASE}/api?__route=settings`, { headers: C }));
      assert.equal(r.status, 503, JSON.stringify(over));
      assert.equal((await body(r)).code, 'not_configured');
    }
  });

  it('refuses a non-Postgres DATABASE_URL in production (data would be lost)', async () => {
    const h = makeHandler({ env: env({ DATABASE_URL: 'pglite:/tmp/x' }) });
    const r = await h(new Request(`${BASE}/api?__route=settings`, { headers: C }));
    assert.equal(r.status, 503);
    assert.match((await body(r)).error, /DATABASE_URL/);
  });

  it('answers 503 schema_outdated on an empty database, but health still works', async () => {
    const empty = await connect('memory:');
    const h = withDb(empty);
    const r = await h(new Request(`${BASE}/api?__route=settings`, { headers: C }));
    assert.equal(r.status, 503);
    assert.equal((await body(r)).code, 'schema_outdated');
    const health = await h(new Request(`${BASE}/api?__route=health`));
    assert.equal(health.status, 200);
    // after migrating, the same running instance recovers without a redeploy
    await migrate(empty);
    assert.equal((await h(new Request(`${BASE}/api?__route=settings`, { headers: C }))).status, 401);
    assert.equal((await h(new Request(`${BASE}/api?__route=settings`, { headers: await authed(h) }))).status, 200);
    await empty.close();
  });

  it('requires the owner login on every API call; online cookies are Secure + __Host-', async () => {
    const db = await migratedDb();
    const h = withDb(db);
    assert.equal((await h(new Request(`${BASE}/api?__route=settings`, { headers: C }))).status, 401);
    assert.equal((await h(new Request(`${BASE}/api?__route=settings`, { headers: { ...C, cookie: '__Host-sscr_session=forged.1.x' } }))).status, 401);
    const login = await h(new Request(`${BASE}/api?__route=auth/login`, {
      method: 'POST', headers: { ...C, 'content-type': 'application/json', origin: BASE, 'x-forwarded-for': '203.0.113.9' },
      body: JSON.stringify({ email: TEST_ENV.OWNER_EMAIL, password: TEST_ENV.OWNER_PASSWORD }),
    }));
    assert.equal(login.status, 200);
    const sc = login.headers.get('set-cookie') ?? '';
    assert.match(sc, /^__Host-sscr_session=/);
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=43200']) assert.ok(sc.includes(flag), `cookie flag ${flag}: ${sc}`);
    assert.ok(!/Domain=/i.test(sc));
    const H = { ...C, cookie: sc.split(';')[0] };
    assert.equal((await h(new Request(`${BASE}/api?__route=settings`, { headers: { cookie: H.cookie } }))).status, 403, 'client header still required');
    const ok = await h(new Request(`${BASE}/api?__route=settings`, { headers: H }));
    assert.equal(ok.status, 200);
    assert.equal((await body(ok)).company_name, '', 'no company details are pre-filled');
    await db.close();
  });

  it('routes rewritten requests whether or not the platform keeps the original path', async () => {
    const db = await migratedDb();
    const h = withDb(db);
    const H = await authed(h);
    // destination form: /api?__route=<path>&<original query>
    const a = await h(new Request(`${BASE}/api?__route=lrs&page=0&pageSize=5`, { headers: H }));
    // original path kept, with the added parameter
    const b = await h(new Request(`${BASE}/api/lrs?page=0&pageSize=5&__route=lrs`, { headers: H }));
    // no rewrite parameter at all
    const c = await h(new Request(`${BASE}/api/lrs?page=0&pageSize=5`, { headers: H }));
    for (const r of [a, b, c]) { assert.equal(r.status, 200); assert.deepEqual(await body(r), { rows: [], count: 0 }); }
    assert.equal(new URL(originalRequest(new Request(`${BASE}/api?__route=m/parties/abc&q=x`)).url).pathname, '/api/m/parties/abc');
    assert.equal(new URL(originalRequest(new Request(`${BASE}/api?__route=m/parties/abc&q=x`)).url).search, '?q=x');
    await db.close();
  });

  it('POST bodies, nested routes and query strings survive the rewrite; data persists', async () => {
    const db = await migratedDb();
    const h = withDb(db);
    const H = await authed(h);
    const created = await h(new Request(`${BASE}/api?__route=m/parties`, {
      method: 'POST', headers: { ...H, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Vercel Test Party', gstin: '08AAACZ5678L1Z3' }),
    }));
    assert.equal(created.status, 201);
    const p = await body(created);
    assert.equal(p.state, 'Rajasthan');
    const one = await h(new Request(`${BASE}/api?__route=m/parties/${p.id}`, { headers: H }));
    assert.equal((await body(one)).name, 'Vercel Test Party');
    const search = await h(new Request(`${BASE}/api?__route=m/parties&q=vercel`, { headers: H }));
    assert.equal((await body(search)).count, 1);
    const upd = await h(new Request(`${BASE}/api?__route=m/parties/${p.id}`, {
      method: 'PUT', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ mobile: '9876543210' }),
    }));
    assert.equal((await body(upd)).mobile, '9876543210');
    // a second, cold instance (new function instance) reads the same database
    const h2 = withDb(db);
    assert.equal((await body(await h2(new Request(`${BASE}/api?__route=m/parties/${p.id}`, { headers: H })))).mobile, '9876543210');
    await db.close();
  });

  it('large downloads are streamed (no 4.5 MB response limit); small ones are not', async () => {
    const small = downloadBody('x'.repeat(1000));
    assert.equal(small.length, 1000);
    const big = downloadBody('y'.repeat(STREAM_ABOVE_BYTES + 10));
    assert.ok(big.body instanceof ReadableStream);
    assert.equal((await new Response(big.body).text()).length, STREAM_ABOVE_BYTES + 10);
  });

  it('migrations: dry run changes nothing; re-running and concurrent runs are safe', async () => {
    const db = await connect('memory:');
    const pending = await migrate(db, { dryRun: true });
    assert.equal(pending.length, listMigrations().length);
    assert.equal(await db.one(`select 1 from pg_tables where tablename = 'schema_migrations'`), null, 'dry run must not create anything');
    const [a, b] = await Promise.all([migrate(db), migrate(db)]);
    assert.equal(a.length + b.length, listMigrations().length, 'each migration applied exactly once');
    assert.deepEqual(await migrate(db), []);
    assert.deepEqual(await migrate(db, { dryRun: true }), []);
    assert.equal(Number((await db.one(`select count(*) c from schema_migrations`))!.c), listMigrations().length);
    await db.close();
  });

  it('uses TLS for remote databases, not for this computer', () => {
    assert.equal(sslFor('postgresql://u:p@aws-0-ap-south-1.pooler.supabase.com:6543/postgres'), 'require');
    assert.equal(sslFor('postgres://u:p@localhost:5432/db'), false);
    assert.equal(sslFor('postgres://u:p@db.example.com/db?sslmode=disable'), undefined);
  });
});

describe('Database parameters', () => {
  it('a value left out (undefined) is sent as SQL NULL by both drivers', async () => {
    assert.deepEqual(sqlParams([1, undefined, null, 'x']), [1, null, null, 'x']);
    const db = await connect('memory:');
    assert.equal((await db.one<{ v: string | null }>('select $1::text as v', [undefined]))!.v, null);
    await db.close();
  });
});
