/**
 * Vercel Function: the whole SSCR API (server/app.ts) for every /api/* request.
 * vercel.json rewrites /api/:path* to this file; the website itself is served from dist/.
 *
 * Environment variables (Vercel → Project → Settings → Environment Variables):
 *   DATABASE_URL        Supabase TRANSACTION pooler URL (…pooler.supabase.com:6543/postgres)
 *   OWNER_EMAIL         owner login email
 *   OWNER_PASSWORD      owner login password (8+ characters, 12+ recommended)
 *   APP_SESSION_SECRET  32+ random characters (signs the login cookie)
 * Change any of the three and redeploy: every device is logged out and must use the new login.
 *
 * Migrations never run here. Before deploying code that adds a migration, run
 * `npm run db:migrate` on your PC against the Supabase database. Until then this
 * function answers 503 instead of running new code against an old schema.
 */
import type { Hono } from 'hono';
import { connect, type Db } from '../server/db.js';
import { createApp } from '../server/app.js';
import { authConfigFromEnv } from '../server/auth.js';
import { schemaStatus } from '../server/schema.js';

const ROUTE_PARAM = '__route';

/**
 * vercel.json sends /api/<path> here as /api?__route=<path>. Whether or not the platform
 * keeps the original path in the URL, rebuild it so Hono sees /api/<path>?<original query>.
 */
export function originalRequest(req: Request): Request {
  const url = new URL(req.url);
  if (!url.searchParams.has(ROUTE_PARAM)) return req;
  const route = (url.searchParams.get(ROUTE_PARAM) ?? '').replace(/^\/+/, '');
  url.searchParams.delete(ROUTE_PARAM);
  if (url.pathname === '/api' || url.pathname === '/api/' || url.pathname === '/api/index') {
    url.pathname = route ? `/api/${route}` : '/api';
  }
  const init: RequestInit & { duplex?: 'half' } = { method: req.method, headers: req.headers, signal: req.signal };
  if (req.body && req.method !== 'GET' && req.method !== 'HEAD') { init.body = req.body; init.duplex = 'half'; } // streamed body
  return new Request(url, init);
}

const json = (status: number, error: string, code: string) =>
  new Response(JSON.stringify({ error, code }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

interface Ready { app: Hono; db: Db }
type Env = Record<string, string | undefined>;
export interface HandlerOptions {
  /** environment variables (default: process.env, read on first request) */
  env?: () => Env;
  /** database connector (tests pass an in-memory one) */
  connectDb?: (url: string) => Promise<Db>;
  /** tests only: accept non-Postgres URLs such as memory: */
  allowLocalDatabase?: boolean;
}

/** Builds the request handler. The deployed function uses the defaults below. */
export function makeHandler(opts: HandlerOptions = {}) {
  const getEnv = opts.env ?? (() => process.env);
  const connectDb = opts.connectDb ?? connect;
  let ready: Promise<Ready | Response> | null = null;
  let schemaOk = false;

  async function init(): Promise<Ready | Response> {
    const env = getEnv();
    const authEnv = authConfigFromEnv(env);
    if ('error' in authEnv) {
      console.error(`[sscr] ${authEnv.error}`);
      return json(503, 'Server not configured: set OWNER_EMAIL, OWNER_PASSWORD and APP_SESSION_SECRET in Vercel. Refusing to expose business data without a login.', 'not_configured');
    }
    const url = (env.DATABASE_URL ?? '').trim();
    if (!/^postgres(ql)?:\/\//i.test(url) && !(opts.allowLocalDatabase && url)) {
      // pglite / memory databases would live on the function's temporary disk and lose data
      console.error('[sscr] DATABASE_URL must be a postgres:// connection string on Vercel');
      return json(503, 'Server not configured: set DATABASE_URL to the Supabase connection string in Vercel.', 'not_configured');
    }
    if (/pooler\.supabase\.com:5432\b/.test(url)) {
      console.warn('[sscr] DATABASE_URL uses the Supabase SESSION pooler (5432). Use the TRANSACTION pooler (6543) on Vercel to avoid running out of connections.');
    }
    const db = await connectDb(url);
    return { app: createApp(db, { auth: authEnv.config, secureCookies: true, trustProxy: true }), db };
  }

  return async function handler(raw: Request): Promise<Response> {
    const req = originalRequest(raw);
    if (!ready) ready = init();
    let r: Ready | Response;
    try { r = await ready; } catch (e) {
      ready = null; // try again on the next request
      console.error('[sscr] startup failed:', (e as Error).message);
      return json(503, 'The server could not start. Please try again in a minute.', 'startup_failed');
    }
    if (r instanceof Response) { ready = null; return r.clone(); } // re-read settings next time

    // Don't run new code against an old database (checked until it passes; health check always answers)
    if (!schemaOk && new URL(req.url).pathname !== '/api/health') {
      try {
        const s = await schemaStatus(r.db);
        if (!s.ok) {
          console.error(`[sscr] database schema ${s.reason}: have ${s.latest ?? 'nothing'}, need ${s.needed}. Run "npm run db:migrate".`);
          return json(503, 'The database needs an update before this version can run. Run "npm run db:migrate" from the office PC.', 'schema_outdated');
        }
        schemaOk = true;
      } catch (e) {
        console.error('[sscr] database check failed:', (e as Error).message);
        return json(503, 'The database is not reachable right now. Please try again in a minute.', 'db_unreachable');
      }
    }
    return r.app.fetch(req);
  };
}

// Vercel Node.js functions accept Web-standard handlers per HTTP method.
const h = makeHandler();
export const GET = h;
export const POST = h;
export const PUT = h;
export const PATCH = h;
export const DELETE = h;
export const OPTIONS = h;
export const HEAD = h;
