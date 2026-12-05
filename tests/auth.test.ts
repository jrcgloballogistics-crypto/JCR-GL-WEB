/**
 * Owner login: credentials, sessions, logout, expiry, credential changes, rate limiting, CSRF,
 * and that EVERY API route and EVERY website page is closed without a valid session.
 *   npm test
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { connect, type Db } from '../server/db.js';
import { migrate } from '../server/migrate.js';
import { createApp, PUBLIC_API } from '../server/app.js';
import { authConfigFromEnv, createToken, LOGIN_MAX_PER_IP, LOGIN_MAX_TOTAL, LOGIN_WINDOW_MINUTES, pageGate, verifyToken, type AuthConfig } from '../server/auth.js';
import { pageGuard, validSessionCookie } from '../middleware.js';
import { loginCookie, sessionCookieFrom, TEST_AUTH, TEST_ENV } from './testAuth.js';

let db: Db;
let clock = Date.parse('2026-12-05T10:00:00Z');
const now = () => clock;
const HOST = 'localhost:8080';
const BASE = `http://${HOST}`;

type App = ReturnType<typeof createApp>;
const mk = (auth: AuthConfig = TEST_AUTH, extra: Partial<Parameters<typeof createApp>[1]> = {}) => createApp(db, { auth, now, localOnly: true, ...extra });
const req = (app: App, path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
  app.request(`${BASE}${path}`, { ...init, headers: { host: HOST, 'x-sscr-client': '1', ...(init.headers ?? {}) } });
const fetcherFor = (app: App) => (u: string | Request, i?: RequestInit) => app.request(typeof u === 'string' && u.startsWith('/') ? `${BASE}${u}` : u, { ...i, headers: { host: HOST, ...(i?.headers as Record<string, string>) } });
const postLogin = (app: App, email: string, password: string, headers: Record<string, string> = {}) =>
  req(app, '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ email, password }) });
const clearFailures = () => db.query(`delete from auth_login_failures`);

before(async () => {
  db = await connect('memory:');
  await migrate(db);
});
after(async () => { await db.close(); });

describe('Login settings (environment variables)', () => {
  const good = { OWNER_EMAIL: 'me@example.com', OWNER_PASSWORD: 'a-long-password', APP_SESSION_SECRET: 'x'.repeat(40) };
  it('accepts complete settings and rejects missing / weak ones', () => {
    assert.ok('config' in authConfigFromEnv(good));
    assert.equal((authConfigFromEnv(good) as any).config.sessionHours, 12);
    assert.equal((authConfigFromEnv({ ...good, APP_SESSION_HOURS: '2' }) as any).config.sessionHours, 2);
    for (const bad of [{ OWNER_EMAIL: '' }, { OWNER_EMAIL: 'not-an-email' }, { OWNER_PASSWORD: '' }, { OWNER_PASSWORD: 'short' },
      { APP_SESSION_SECRET: '' }, { APP_SESSION_SECRET: 'x'.repeat(31) }, { APP_SESSION_SECRET: 'a-long-password'.padEnd(40, '!'), OWNER_PASSWORD: 'a-long-password'.padEnd(40, '!') },
      { APP_SESSION_HOURS: '0' }, { APP_SESSION_HOURS: 'abc' }]) {
      assert.ok('error' in authConfigFromEnv({ ...good, ...bad }), JSON.stringify(bad));
    }
  });
  it('the app cannot be created without login settings', () => {
    assert.throws(() => createApp(db, {} as any), /auth/);
  });
});

describe('Login / me / logout', () => {
  it('valid credentials: 200, HttpOnly SameSite cookie, /me confirms the session', async () => {
    const app = mk();
    const r = await postLogin(app, TEST_AUTH.email, TEST_AUTH.password);
    assert.equal(r.status, 200);
    const sc = r.headers.get('set-cookie') ?? '';
    assert.match(sc, /^sscr_session=[A-Za-z0-9_-]{43}\.\d+\.[A-Za-z0-9_-]{43};/);
    for (const flag of ['HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${12 * 3600}`]) assert.ok(sc.includes(flag), flag);
    assert.ok(!sc.includes('Secure'), 'plain-HTTP local server cannot use Secure cookies');
    const body = await r.json() as any;
    assert.equal(body.authenticated, true);
    const cookie = sessionCookieFrom(r);
    const me = await req(app, '/api/auth/me', { headers: { cookie } });
    assert.equal(me.status, 200);
    assert.equal((await me.json() as any).authenticated, true);
  });

  it('email is matched case-insensitively and trimmed; password is exact', async () => {
    const app = mk();
    assert.equal((await postLogin(app, `  ${TEST_AUTH.email.toUpperCase()} `, TEST_AUTH.password)).status, 200);
    assert.equal((await postLogin(app, TEST_AUTH.email, TEST_AUTH.password.toUpperCase())).status, 401);
    await clearFailures();
  });

  it('invalid credentials: 401, no cookie, same message for wrong email or wrong password', async () => {
    const app = mk();
    for (const [e, p] of [[TEST_AUTH.email, 'wrong password'], ['someone@else.com', TEST_AUTH.password], ['', ''], [TEST_AUTH.email, '']]) {
      const r = await postLogin(app, e, p);
      assert.equal(r.status, 401);
      assert.equal(r.headers.get('set-cookie'), null);
      const b = await r.json() as any;
      assert.equal(b.code, 'invalid_credentials');
      assert.equal(b.error, 'Invalid email or password.');
    }
    // not JSON at all
    const r = await req(app, '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'not json' });
    assert.equal(r.status, 401);
    await clearFailures();
  });

  it('no secret is ever sent to the browser', async () => {
    const app = mk();
    const cookie = await loginCookie(fetcherFor(app));
    const texts = [
      await (await postLogin(app, TEST_AUTH.email, TEST_AUTH.password)).text(),
      await (await req(app, '/api/auth/me', { headers: { cookie } })).text(),
      await (await req(app, '/api/settings', { headers: { cookie } })).text(),
      await (await req(app, '/api/health')).text(),
      await (await req(app, '/api/session', { headers: { cookie } })).text(),
    ];
    for (const t of texts) for (const secret of [TEST_AUTH.password, TEST_AUTH.secret, TEST_AUTH.email]) assert.ok(!t.includes(secret), `leaked in ${t.slice(0, 80)}`);
    // the website code reads no server variables
    for (const f of ['src/lib/api.ts', 'src/lib/auth.tsx', 'src/pages/Login.tsx', 'vite.config.ts']) {
      assert.ok(!/OWNER_|APP_SESSION_SECRET|import\.meta\.env\.(?!DEV|PROD|MODE)/.test(readFileSync(f, 'utf8')), f);
    }
  });

  it('the server keeps only a hash of the session id', async () => {
    const app = mk();
    const cookie = await loginCookie(fetcherFor(app));
    const id = cookie.split('=')[1].split('.')[0];
    const rows = await db.query<{ id_hash: string }>(`select id_hash from auth_sessions`);
    assert.ok(rows.length > 0);
    assert.ok(rows.every((r) => r.id_hash.length === 64 && r.id_hash !== id && !r.id_hash.includes(id)));
  });

  it('logout ends the session for real: the old cookie stops working everywhere', async () => {
    const app = mk();
    const cookie = await loginCookie(fetcherFor(app));
    assert.equal((await req(app, '/api/lrs', { headers: { cookie } })).status, 200);
    const out = await req(app, '/api/auth/logout', { method: 'POST', headers: { cookie } });
    assert.equal(out.status, 200);
    assert.match(out.headers.get('set-cookie') ?? '', /sscr_session=; .*Max-Age=0/);
    // a copy of the old cookie (e.g. another tab or an attacker) is now useless
    assert.equal((await req(app, '/api/lrs', { headers: { cookie } })).status, 401);
    assert.equal((await req(app, '/api/auth/me', { headers: { cookie } })).status, 401);
    // also on another server instance
    assert.equal((await req(mk(), '/api/lrs', { headers: { cookie } })).status, 401);
    // logging out again / without a session is harmless
    assert.equal((await req(app, '/api/auth/logout', { method: 'POST', headers: { cookie } })).status, 200);
    assert.equal((await req(app, '/api/auth/logout', { method: 'POST' })).status, 200);
  });

  it('expired session: valid until the expiry time, refused after it', async () => {
    const app = mk({ ...TEST_AUTH, sessionHours: 1 });
    const start = clock;
    const cookie = await loginCookie(fetcherFor(app), '', {}, { ...TEST_AUTH, sessionHours: 1 });
    try {
      clock = start + 3600_000 - 1000;
      assert.equal((await req(app, '/api/lrs', { headers: { cookie } })).status, 200);
      clock = start + 3600_000 + 1000;
      assert.equal((await req(app, '/api/lrs', { headers: { cookie } })).status, 401);
      assert.equal((await req(app, '/api/auth/me', { headers: { cookie } })).status, 401);
    } finally { clock = start; }
  });

  it('a tampered or forged cookie is refused', async () => {
    const app = mk();
    const cookie = await loginCookie(fetcherFor(app));
    const [name, value] = cookie.split('=');
    const [id, exp, sig] = value.split('.');
    const forged = [
      `${name}=${id}.${Number(exp) + 99999}.${sig}`, // extended expiry
      `${name}=${id.slice(0, -1)}${id.endsWith('A') ? 'B' : 'A'}.${exp}.${sig}`, // other id
      `${name}=${id}.${exp}.${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`, // bad signature
      `${name}=${id}.${exp}`, `${name}=garbage`, `${name}=`, 'other_cookie=1',
    ];
    for (const c of forged) assert.equal((await req(app, '/api/lrs', { headers: { cookie: c } })).status, 401, c);
    assert.equal(verifyToken(TEST_AUTH, value, clock)?.id, id);
  });
});

describe('Changing the login in the environment (restart / redeploy)', () => {
  it('a new password, email or secret logs every old session out; only the new login works', async () => {
    const before = mk();
    const cookie = await loginCookie(fetcherFor(before));
    assert.equal((await req(before, '/api/lrs', { headers: { cookie } })).status, 200);
    // same settings after a restart: still logged in (sessions survive restarts)
    assert.equal((await req(mk(), '/api/lrs', { headers: { cookie } })).status, 200);

    for (const changed of [
      { ...TEST_AUTH, password: 'a brand new password' },
      { ...TEST_AUTH, email: 'new-owner@test.local' },
      { ...TEST_AUTH, secret: 'another-session-secret-0123456789-xyz' },
    ]) {
      const restarted = mk(changed);
      assert.equal((await req(restarted, '/api/lrs', { headers: { cookie } })).status, 401, 'old session must end');
      if (changed.password !== TEST_AUTH.password || changed.email !== TEST_AUTH.email) {
        assert.equal((await postLogin(restarted, TEST_AUTH.email, TEST_AUTH.password)).status, 401, 'old login must stop working');
      }
      const fresh = await loginCookie(fetcherFor(restarted), '', {}, changed);
      assert.equal((await req(restarted, '/api/lrs', { headers: { cookie: fresh } })).status, 200);
    }
    await clearFailures();
  });
});

describe('Login rate limiting', () => {
  it(`blocks an address after ${LOGIN_MAX_PER_IP} failures (even with the right password), other addresses still work, and it expires`, async () => {
    await clearFailures();
    const app = mk(TEST_AUTH, { trustProxy: true });
    const ip = { 'x-forwarded-for': '198.51.100.7' };
    for (let i = 0; i < LOGIN_MAX_PER_IP; i++) assert.equal((await postLogin(app, TEST_AUTH.email, 'wrong-' + i, ip)).status, 401);
    const blocked = await postLogin(app, TEST_AUTH.email, TEST_AUTH.password, ip);
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
    assert.equal(blocked.headers.get('set-cookie'), null);
    // another address is not affected
    assert.equal((await postLogin(app, TEST_AUTH.email, TEST_AUTH.password, { 'x-forwarded-for': '198.51.100.8' })).status, 200);
    // after the window the address may try again
    const start = clock;
    try {
      clock = start + LOGIN_WINDOW_MINUTES * 60_000 + 1000;
      assert.equal((await postLogin(app, TEST_AUTH.email, TEST_AUTH.password, ip)).status, 200);
    } finally { clock = start; }
    await clearFailures();
  });

  it(`limits failures from all addresses together (${LOGIN_MAX_TOTAL} per ${LOGIN_WINDOW_MINUTES} min)`, async () => {
    await clearFailures();
    const app = mk(TEST_AUTH, { trustProxy: true });
    for (let i = 0; i < LOGIN_MAX_TOTAL; i++) await postLogin(app, TEST_AUTH.email, 'x', { 'x-forwarded-for': `10.0.${Math.floor(i / 200)}.${i % 200}` });
    assert.equal((await postLogin(app, TEST_AUTH.email, TEST_AUTH.password, { 'x-forwarded-for': '10.9.9.9' })).status, 429);
    await clearFailures();
  });

  it('a successful login clears that address\'s failures', async () => {
    await clearFailures();
    const app = mk(TEST_AUTH, { trustProxy: true });
    const ip = { 'x-forwarded-for': '192.0.2.44' };
    for (let i = 0; i < LOGIN_MAX_PER_IP - 1; i++) await postLogin(app, TEST_AUTH.email, 'nope', ip);
    assert.equal((await postLogin(app, TEST_AUTH.email, TEST_AUTH.password, ip)).status, 200);
    for (let i = 0; i < LOGIN_MAX_PER_IP - 1; i++) assert.equal((await postLogin(app, TEST_AUTH.email, 'nope', ip)).status, 401);
    await clearFailures();
  });
});

describe('CSRF protection', () => {
  it('login and data calls need the app header; other sites are refused even with a valid cookie', async () => {
    const app = mk();
    const cookie = await loginCookie(fetcherFor(app));
    const noHeader = await app.request(`${BASE}/api/auth/login`, { method: 'POST', headers: { host: HOST, 'content-type': 'application/json' }, body: JSON.stringify({ email: TEST_AUTH.email, password: TEST_AUTH.password }) });
    assert.equal(noHeader.status, 403);
    assert.equal((await app.request(`${BASE}/api/lrs`, { headers: { host: HOST, cookie } })).status, 403);
    const evil = { cookie, origin: 'https://evil.example.com', 'content-type': 'application/json' };
    assert.equal((await req(app, '/api/m/parties', { method: 'POST', headers: evil, body: JSON.stringify({ name: 'CSRF' }) })).status, 403);
    assert.equal((await req(app, '/api/auth/login', { method: 'POST', headers: { origin: 'https://evil.example.com', 'content-type': 'application/json' }, body: '{}' })).status, 403);
    assert.equal((await req(app, '/api/auth/logout', { method: 'POST', headers: { cookie, origin: 'null' } })).status, 403);
    assert.equal((await req(app, '/api/lrs', { headers: { cookie, 'sec-fetch-site': 'cross-site' } })).status, 403);
    // the app's own pages are fine
    assert.equal((await req(app, '/api/m/parties', { method: 'POST', headers: { cookie, origin: BASE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Same Origin Party' }) })).status, 201);
  });
});

describe('Every API route is closed without a login', () => {
  const ID = '00000000-0000-4000-8000-000000000000';
  const routes = () => {
    const app = mk();
    const seen = new Set<string>();
    const list: { method: string; path: string }[] = [];
    for (const r of app.routes) {
      if (!r.path.startsWith('/api/') || r.path.includes('*') || r.method === 'ALL') continue;
      const path = r.path.replace(/:[A-Za-z_]+/g, ID);
      const key = `${r.method} ${path}`;
      if (seen.has(key) || PUBLIC_API.has(path)) continue;
      seen.add(key);
      list.push({ method: r.method, path });
    }
    return list;
  };

  it('finds all the API routes', () => {
    const list = routes();
    assert.ok(list.length > 60, `only ${list.length} routes found`);
    for (const must of ['GET /api/files/' + ID, 'GET /api/backup', 'POST /api/backup/restore', 'GET /api/lrs', 'GET /api/invoices', 'GET /api/settings', 'POST /api/import/'])
      assert.ok(list.some((r) => `${r.method} ${r.path}`.startsWith(must)), `missing ${must}`);
  });

  for (const variant of ['no cookie', 'forged cookie', 'logged-out cookie', 'expired cookie'] as const) {
    it(`answers 401 on every route with ${variant} (and never runs the route)`, async () => {
      const app = mk();
      let cookie = '';
      if (variant === 'forged cookie') cookie = 'sscr_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.9999999999.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
      if (variant === 'logged-out cookie') {
        cookie = await loginCookie(fetcherFor(app));
        await req(app, '/api/auth/logout', { method: 'POST', headers: { cookie } });
      }
      const start = clock;
      if (variant === 'expired cookie') { cookie = await loginCookie(fetcherFor(app)); clock = start + 13 * 3600_000; }
      const before = await db.one<{ n: number }>(`select count(*)::int n from audit_logs`);
      try {
        for (const r of routes()) {
          const res = await req(app, r.path, {
            method: r.method,
            headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/json' },
            body: r.method === 'GET' || r.method === 'HEAD' ? undefined : '{}',
          });
          assert.equal(res.status, 401, `${r.method} ${r.path} -> ${res.status}`);
          assert.equal((await res.json() as any).code, 'auth_required');
        }
        // unknown API paths too (no route enumeration without login)
        assert.equal((await req(app, '/api/does-not-exist', cookie ? { headers: { cookie } } : {})).status, 401);
      } finally { clock = start; }
      const afterN = await db.one<{ n: number }>(`select count(*)::int n from audit_logs`);
      assert.equal(afterN!.n, before!.n, 'nothing was changed');
    });
  }

  it('only login, logout, me and health are public', async () => {
    const app = mk();
    assert.equal((await req(app, '/api/health')).status, 200);
    assert.equal((await req(app, '/api/auth/me')).status, 401);
    assert.deepEqual([...PUBLIC_API].sort(), ['/api/auth/login', '/api/auth/logout', '/api/auth/me', '/api/health']);
  });

  it('with a valid session the same routes work', async () => {
    const app = mk();
    const cookie = await loginCookie(fetcherFor(app));
    for (const p of ['/api/lrs', '/api/invoices', '/api/payments', '/api/notes', '/api/trips', '/api/expenses', '/api/vendor-payments',
      '/api/settings', '/api/settings/sequences', '/api/m/parties', '/api/m/vehicles', '/api/documents', '/api/alerts', '/api/session']) {
      const r = await req(app, p, { headers: { cookie } });
      assert.equal(r.status, 200, `${p} -> ${r.status} ${await r.text()}`);
    }
  });
});

describe('File, document and backup downloads', () => {
  it('need a valid session', async () => {
    const app = mk();
    const cookie = await loginCookie(fetcherFor(app));
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
    const fd = new FormData();
    fd.append('file', new Blob([png], { type: 'image/png' }), 'logo.png');
    assert.equal((await req(app, '/api/files', { method: 'POST', body: fd })).status, 401, 'upload without login');
    const up = await req(app, '/api/files', { method: 'POST', body: fd, headers: { cookie } });
    assert.equal(up.status, 201);
    const file = await up.json() as any;
    const doc = await req(app, '/api/documents', { method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ file_id: file.id, category: 'Other', title: 'Secret scan' }) });
    assert.ok(doc.status < 300, await doc.clone().text());

    assert.equal((await req(app, `/api/files/${file.id}`)).status, 401);
    assert.equal((await req(app, `/api/files/${file.id}`, { headers: { cookie: 'sscr_session=x.1.y' } })).status, 401);
    assert.equal((await req(app, '/api/documents')).status, 401);
    assert.equal((await req(app, '/api/backup')).status, 401);
    const ok = await req(app, `/api/files/${file.id}`, { headers: { cookie } });
    assert.equal(ok.status, 200);
    assert.deepEqual(Buffer.from(await ok.arrayBuffer()), png);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.equal((await req(app, '/api/backup', { headers: { cookie } })).status, 200);
    await req(app, '/api/auth/logout', { method: 'POST', headers: { cookie } });
    assert.equal((await req(app, `/api/files/${file.id}`, { headers: { cookie } })).status, 401, 'after logout');
  });
});

describe('Website pages (server-side redirect to /login)', () => {
  // every internal page of the website, read from the router so new pages are covered automatically
  const pages = [...readFileSync('src/App.tsx', 'utf8').matchAll(/<Route (?:index )?(?:path="([^"]*)" )?element=/g)]
    .map((m) => m[1] ?? '')
    .filter((p) => p !== 'login' && p !== '*')
    .map((p) => '/' + p.replace(/:[A-Za-z]+/g, 'x1'));
  const site = (auth = TEST_AUTH) => {
    const app = mk(auth) as unknown as Hono;
    app.get('*', pageGate({ db, config: auth, now }));
    app.get('*', (c) => c.html('<!doctype html><div id="root"></div>'));
    return app;
  };

  it('covers all internal pages', () => {
    assert.ok(pages.length >= 30, `only ${pages.length} pages: ${pages.join(' ')}`);
    for (const p of ['/', '/lr', '/lr/new', '/trips', '/billing', '/billing/notes', '/payments', '/ledger', '/expenses', '/vendors/payments', '/reports', '/import', '/documents', '/alerts', '/settings', '/backup'])
      assert.ok(pages.includes(p), `missing ${p}`);
  });

  it('without a login, every page (typed directly in the address bar) redirects to /login', async () => {
    const app = site();
    for (const p of [...pages, '/some/unknown/page', '/settings?tab=bank']) {
      const r = await app.request(`${BASE}${p}`, { headers: { host: HOST } });
      assert.equal(r.status, 302, p);
      const loc = r.headers.get('location') ?? '';
      assert.ok(loc === '/login' || loc === `/login?next=${encodeURIComponent(p)}`, `${p} -> ${loc}`);
    }
    assert.equal((await app.request(`${BASE}/login`, { headers: { host: HOST } })).status, 200, 'login page is public');
  });

  it('with a valid login the pages load; after logout they redirect again', async () => {
    const app = site();
    const cookie = await loginCookie(fetcherFor(app as unknown as App));
    for (const p of pages) assert.equal((await app.request(`${BASE}${p}`, { headers: { host: HOST, cookie } })).status, 200, p);
    await app.request(`${BASE}/api/auth/logout`, { method: 'POST', headers: { host: HOST, cookie, 'x-sscr-client': '1' } });
    assert.equal((await app.request(`${BASE}/`, { headers: { host: HOST, cookie } })).status, 302);
  });
});

describe('Website pages on Vercel (middleware.ts)', () => {
  const pages = [...readFileSync('src/App.tsx', 'utf8').matchAll(/<Route (?:index )?(?:path="([^"]*)" )?element=/g)]
    .map((m) => m[1] ?? '').filter((p) => p !== 'login' && p !== '*').map((p) => '/' + p.replace(/:[A-Za-z]+/g, 'x1'));
  const VBASE = 'https://sscr-tms.vercel.app';
  const guard = (path: string, cookie?: string, env: Record<string, string | undefined> = TEST_ENV) =>
    pageGuard(new Request(`${VBASE}${path}`, { headers: cookie ? { cookie } : {} }), env);
  const passes = (r: Response) => r.status === 200 && r.headers.get('x-middleware-next') === '1';
  /** a real session cookie as the API sets it online (__Host- name) */
  const online = (cfg = TEST_AUTH, at = Date.now()) => `__Host-sscr_session=${createToken(cfg, at).token}`;

  it('without a login, every page redirects to /login (with the page to return to)', async () => {
    assert.ok(pages.length >= 30);
    for (const p of [...pages, '/some/unknown/page', '/settings?tab=bank']) {
      const r = await guard(p);
      assert.equal(r.status, 302, p);
      const loc = r.headers.get('location');
      assert.ok(loc === '/login' || loc === `/login?next=${encodeURIComponent(p)}`, `${p} -> ${loc}`);
      assert.equal(r.headers.get('cache-control'), 'no-store');
    }
  });

  it('/login, the app code (/assets) and the API (which checks sessions itself) pass through', async () => {
    for (const p of ['/login', '/login?next=%2Flr', '/assets/index-abc.js', '/api/lrs', '/api/auth/me']) assert.ok(passes(await guard(p)), p);
  });

  it('accepts exactly the cookies the server signs: same key, same expiry', async () => {
    const cookie = online();
    for (const p of pages) assert.ok(passes(await guard(p, cookie)), p);
    // a cookie issued by the real login endpoint is accepted too
    const fromLogin = await loginCookie(fetcherFor(mk()));
    assert.ok(await validSessionCookie(fromLogin, TEST_ENV, clock));
  });

  it('refuses expired, tampered and foreign cookies', async () => {
    const expired = online(TEST_AUTH, Date.now() - (TEST_AUTH.sessionHours + 1) * 3600_000);
    const [name, value] = online().split('=');
    const [id, exp, sig] = value.split('.');
    for (const c of [expired, `${name}=${id}.${Number(exp) + 999}.${sig}`, `${name}=${id}.${exp}.${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`,
      `${name}=garbage`, 'other=1']) {
      assert.equal((await guard('/', c)).status, 302, c);
    }
  });

  it('after the login is changed in the environment, old cookies stop opening pages', async () => {
    const cookie = online();
    for (const over of [{ OWNER_PASSWORD: 'a brand new password' }, { OWNER_EMAIL: 'new@test.local' }, { APP_SESSION_SECRET: 'another-session-secret-0123456789-xyz' }]) {
      assert.equal((await guard('/', cookie, { ...TEST_ENV, ...over })).status, 302, JSON.stringify(over));
    }
    assert.ok(passes(await guard('/', online({ ...TEST_AUTH, password: 'a brand new password' }), { ...TEST_ENV, OWNER_PASSWORD: 'a brand new password' })));
  });

  it('fails closed when the login settings are missing', async () => {
    const cookie = online();
    for (const k of ['OWNER_EMAIL', 'OWNER_PASSWORD', 'APP_SESSION_SECRET']) {
      assert.equal((await guard('/lr', cookie, { ...TEST_ENV, [k]: undefined })).status, 302, k);
    }
  });
});
