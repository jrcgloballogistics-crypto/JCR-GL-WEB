import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Db } from './db.js';
import { HttpError, pgToHttp } from './http.js';
import { mastersRoutes, partyDuplicates } from './routes/masters.js';
import { lrRoutes } from './routes/lrs.js';
import { settingsRoutes } from './routes/settings.js';
import { invoiceRoutes, noteRoutes, paymentRoutes } from './routes/finance.js';
import { expenseRoutes, ledgerRoutes, tripRoutes, vendorPaymentRoutes } from './routes/operations.js';
import { insightRoutes } from './routes/insights.js';
import { fileRoutes } from './routes/files.js';
import { backupRoutes } from './routes/backup.js';
import { importRoutes } from './routes/importer.js';
import { currentSession, login, logout, type AuthConfig, type AuthContext } from './auth.js';

export interface AppOptions {
  /** Owner login settings (OWNER_EMAIL / OWNER_PASSWORD / APP_SESSION_SECRET). Required. */
  auth: AuthConfig;
  /** Local mode: only accept requests whose Host is localhost / 127.0.0.1 (blocks DNS-rebinding). */
  localOnly?: boolean;
  /** Always use Secure cookies (online / HTTPS). */
  secureCookies?: boolean;
  /** Behind a trusted proxy (Vercel): take the client address from x-forwarded-for. */
  trustProxy?: boolean;
  /** Clock in ms (tests only). */
  now?: () => number;
}

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/** API paths that work without a login. Everything else under /api answers 401 without a valid session. */
export const PUBLIC_API = new Set(['/api/health', '/api/auth/login', '/api/auth/logout', '/api/auth/me']);

export function createApp(db: Db, opts: AppOptions) {
  if (!opts?.auth) throw new Error('createApp: login settings (auth) are required');
  const app = new Hono();
  const auth: AuthContext = { db, config: opts.auth, now: opts.now ?? Date.now, secureCookies: opts.secureCookies, trustProxy: opts.trustProxy };

  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    if (c.req.path.startsWith('/api/')) c.header('Cache-Control', 'no-store');
  });

  app.get('/api/health', async (c) => {
    await db.one(`select 1`);
    return c.json({ ok: true });
  });

  // ---------- Request checks for every other /api route ----------
  app.use('/api/*', async (c, next) => {
    if (opts.localOnly && !LOCAL_HOST.test(c.req.header('host') ?? '')) {
      return c.json({ error: 'This server only accepts requests from this computer.' }, 403);
    }
    // CSRF: a custom header cannot be sent cross-site without a CORS pre-flight, which this server never allows.
    if (c.req.header('x-sscr-client') !== '1') return c.json({ error: 'Forbidden' }, 403);
    // CSRF (defence in depth): browsers say where a request comes from; refuse other sites.
    if (c.req.header('sec-fetch-site') === 'cross-site') return c.json({ error: 'Forbidden' }, 403);
    const origin = c.req.header('origin');
    if (origin && c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      let same = false;
      try { same = new URL(origin).host === new URL(c.req.url).host; } catch { /* "null" or malformed */ }
      if (!same) return c.json({ error: 'Forbidden' }, 403);
    }
    await next();
  });

  app.use('/api/backup/restore', bodyLimit({ maxSize: 200 * 1024 * 1024, onError: (c) => c.json({ error: 'Backup file is too large' }, 413) }));
  app.use('/api/*', async (c, next) => {
    if (c.req.path === '/api/backup/restore') return next();
    return bodyLimit({ maxSize: 11 * 1024 * 1024, onError: (cc) => cc.json({ error: 'Upload is too large' }, 413) })(c, next);
  });

  // ---------- Login ----------
  app.post('/api/auth/login', async (c) => {
    let b: Record<string, unknown> = {};
    try { b = await c.req.json(); } catch { /* empty / not JSON */ }
    return login(c, auth, b?.email, b?.password);
  });
  app.post('/api/auth/logout', (c) => logout(c, auth));
  app.get('/api/auth/me', async (c) => {
    const s = await currentSession(auth, c.req.header('cookie'));
    return s ? c.json({ authenticated: true, expiresAt: new Date(s.exp * 1000).toISOString() })
      : c.json({ authenticated: false, error: 'Please log in.', code: 'auth_required' }, 401);
  });

  // ---------- Every other API route needs a valid session ----------
  app.use('/api/*', async (c, next) => {
    if (PUBLIC_API.has(c.req.path)) return next();
    if (!(await currentSession(auth, c.req.header('cookie')))) return c.json({ error: 'Please log in.', code: 'auth_required' }, 401);
    await next();
  });

  app.get('/api/session', (c) => c.json({ owner: true, authenticated: true }));

  app.route('/api/m', mastersRoutes(db));
  app.get('/api/check/party-duplicates', async (c) =>
    c.json(await partyDuplicates(db, c.req.query('name') ?? '', c.req.query('gstin') || null, c.req.query('exclude') || undefined)));
  app.route('/api/settings', settingsRoutes(db));
  app.route('/api/lrs', lrRoutes(db));
  app.route('/api/invoices', invoiceRoutes(db));
  app.route('/api/notes', noteRoutes(db));
  app.route('/api/payments', paymentRoutes(db));
  app.route('/api/trips', tripRoutes(db));
  app.route('/api/expenses', expenseRoutes(db));
  app.route('/api/vendor-payments', vendorPaymentRoutes(db));
  app.route('/api/ledger', ledgerRoutes(db));
  app.route('/api', insightRoutes(db));
  app.route('/api', fileRoutes(db));
  app.route('/api/backup', backupRoutes(db));
  app.route('/api/import', importRoutes(db));

  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

  app.onError((err, c) => {
    const e = err instanceof HttpError ? err : pgToHttp(err);
    if (e) return c.json({ error: e.message, code: e.code, details: e.details }, e.status as 400);
    console.error('[api error]', c.req.method, c.req.path, err);
    return c.json({ error: 'Something went wrong on the server. Nothing was saved. Details are in the server log.' }, 500);
  });

  return app;
}
