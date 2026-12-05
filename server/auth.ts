/**
 * Single-owner login. The ONLY credentials are three server-side environment variables:
 *   OWNER_EMAIL         login email
 *   OWNER_PASSWORD      login password (never stored anywhere else, never sent to the browser)
 *   APP_SESSION_SECRET  32+ random characters used to sign session cookies
 * Optional: APP_SESSION_HOURS (default 12, 1-720) = how long a login lasts.
 *
 * Sessions
 *  - Cookie value  "<random id>.<expiry unix seconds>.<HMAC-SHA256 signature>", HttpOnly, SameSite=Lax,
 *    Secure (and the __Host- prefix) over HTTPS.
 *  - The signing key is derived from APP_SESSION_SECRET + OWNER_EMAIL + OWNER_PASSWORD, so changing ANY
 *    of them and restarting / redeploying logs every device out.
 *  - Each session is also recorded server-side (auth_sessions, only a SHA-256 hash of the id), so logout
 *    really ends it: a copied cookie stops working immediately.
 * Failed logins are counted in the database (auth_login_failures) so the limit holds across restarts and
 * across serverless instances.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import type { Db } from './db.js';

export interface AuthConfig {
  email: string;
  password: string;
  secret: string;
  /** session lifetime in hours */
  sessionHours: number;
}

export const MIN_PASSWORD = 8;
export const MIN_SECRET = 32;

/** Reads and validates the login settings. Returns a readable error instead of throwing. */
export function authConfigFromEnv(env: Record<string, string | undefined>): { config: AuthConfig } | { error: string } {
  const email = (env.OWNER_EMAIL ?? '').trim();
  const password = env.OWNER_PASSWORD ?? '';
  const secret = (env.APP_SESSION_SECRET ?? '').trim();
  const hoursRaw = (env.APP_SESSION_HOURS ?? '').trim();
  const missing = [!email && 'OWNER_EMAIL', !password && 'OWNER_PASSWORD', !secret && 'APP_SESSION_SECRET'].filter(Boolean);
  if (missing.length) return { error: `Login is not configured: set ${missing.join(', ')} (see .env.example).` };
  if (!/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 254) return { error: 'OWNER_EMAIL is not a valid email address.' };
  if (password.length < MIN_PASSWORD) return { error: `OWNER_PASSWORD must be at least ${MIN_PASSWORD} characters (12+ recommended).` };
  if (password.length > 200) return { error: 'OWNER_PASSWORD is too long (max 200 characters).' };
  if (secret.length < MIN_SECRET) return { error: `APP_SESSION_SECRET must be at least ${MIN_SECRET} random characters.` };
  if (secret === password) return { error: 'APP_SESSION_SECRET must be different from OWNER_PASSWORD.' };
  let sessionHours = 12;
  if (hoursRaw) {
    sessionHours = Number(hoursRaw);
    if (!Number.isFinite(sessionHours) || sessionHours < 1 || sessionHours > 720) return { error: 'APP_SESSION_HOURS must be a number from 1 to 720.' };
  }
  return { config: { email, password, secret, sessionHours } };
}

// ---------- rate limiting ----------
export const LOGIN_WINDOW_MINUTES = 15;
/** failed attempts allowed per IP address in the window */
export const LOGIN_MAX_PER_IP = 5;
/** failed attempts allowed from ALL addresses together in the window (slows distributed guessing) */
export const LOGIN_MAX_TOTAL = 50;

const COOKIE_SECURE = '__Host-sscr_session';
const COOKIE_PLAIN = 'sscr_session';

const b64url = (b: Buffer) => b.toString('base64url');
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Constant-time string comparison that does not leak the length either. */
const COMPARE_KEY = randomBytes(32);
function sameText(a: string, b: string) {
  const x = createHmac('sha256', COMPARE_KEY).update(a).digest();
  const y = createHmac('sha256', COMPARE_KEY).update(b).digest();
  return timingSafeEqual(x, y);
}

export interface AuthContext {
  db: Db;
  config: AuthConfig;
  /** current time in ms (tests replace it) */
  now: () => number;
  /** force the Secure cookie (always true online); otherwise decided per request (https or not) */
  secureCookies?: boolean;
  /** trust x-forwarded-for / x-real-ip (only behind a proxy that sets them, e.g. Vercel) */
  trustProxy?: boolean;
}

function signingKey(cfg: AuthConfig) {
  return createHmac('sha256', cfg.secret)
    .update(`sscr-session-v1\n${cfg.email.toLowerCase()}\n${sha256(cfg.password)}`)
    .digest();
}

function sign(cfg: AuthConfig, payload: string) {
  return b64url(createHmac('sha256', signingKey(cfg)).update(payload).digest());
}

export function createToken(cfg: AuthConfig, nowMs: number) {
  const id = b64url(randomBytes(32));
  const exp = Math.floor(nowMs / 1000) + Math.round(cfg.sessionHours * 3600);
  const payload = `${id}.${exp}`;
  return { token: `${payload}.${sign(cfg, payload)}`, id, exp };
}

/** Checks format, signature and expiry (no database). Returns the session id or null. */
export function verifyToken(cfg: AuthConfig, token: string | undefined, nowMs: number): { id: string; exp: number } | null {
  if (!token || token.length > 200) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [id, expText, sig] = parts;
  if (!/^[A-Za-z0-9_-]{43}$/.test(id) || !/^\d{1,12}$/.test(expText)) return null;
  const expected = Buffer.from(sign(cfg, `${id}.${expText}`));
  const got = Buffer.from(sig);
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
  const exp = Number(expText);
  if (exp * 1000 <= nowMs) return null;
  return { id, exp };
}

function isHttps(c: Context, a: AuthContext) {
  if (a.secureCookies) return true;
  if (a.trustProxy && c.req.header('x-forwarded-proto') === 'https') return true;
  return new URL(c.req.url).protocol === 'https:';
}

/** Reads the session cookie (either name) from the Cookie header. */
export function readSessionCookie(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  let plain: string | undefined;
  for (const part of cookieHeader.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (name === COOKIE_SECURE) return value;
    if (name === COOKIE_PLAIN) plain = value;
  }
  return plain;
}

function cookieHeader(c: Context, a: AuthContext, value: string, maxAgeSeconds: number) {
  const secure = isHttps(c, a);
  const name = secure ? COOKIE_SECURE : COOKIE_PLAIN;
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}

function clearCookies(c: Context, a: AuthContext) {
  const secure = isHttps(c, a);
  c.header('Set-Cookie', `${COOKIE_PLAIN}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`, { append: true });
  if (secure) c.header('Set-Cookie', `${COOKIE_SECURE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`, { append: true });
}

/** Full check: signature + expiry + the session still exists server-side (not logged out). */
export async function currentSession(a: AuthContext, cookie: string | undefined) {
  const t = verifyToken(a.config, readSessionCookie(cookie), a.now());
  if (!t) return null;
  const row = await a.db.one(`select 1 from public.auth_sessions where id_hash = $1 and expires_at > $2`, [sha256(t.id), new Date(a.now()).toISOString()]);
  return row ? t : null;
}

export function clientIp(c: Context, a: AuthContext): string {
  if (a.trustProxy) {
    const xff = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
    const ip = xff || c.req.header('x-real-ip')?.trim();
    if (ip) return ip.slice(0, 64);
  }
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming;
  return (incoming?.socket?.remoteAddress ?? 'unknown').slice(0, 64);
}

/** Seconds until another attempt is allowed, or 0 if this address may try now. */
async function loginBlockedFor(a: AuthContext, ip: string): Promise<number> {
  const since = new Date(a.now() - LOGIN_WINDOW_MINUTES * 60_000).toISOString();
  await a.db.query(`delete from public.auth_login_failures where at <= $1`, [since]);
  const r = await a.db.one<{ ip_n: number; all_n: number; oldest: string | null }>(
    `select count(*) filter (where ip = $1)::int ip_n, count(*)::int all_n, min(at) filter (where ip = $1) oldest
       from public.auth_login_failures where at > $2`, [ip, since]);
  if (!r) return 0;
  if (r.ip_n >= LOGIN_MAX_PER_IP || r.all_n >= LOGIN_MAX_TOTAL) {
    const oldest = r.oldest ? Date.parse(r.oldest) : a.now();
    return Math.max(1, Math.ceil((oldest + LOGIN_WINDOW_MINUTES * 60_000 - a.now()) / 1000));
  }
  return 0;
}

export async function login(c: Context, a: AuthContext, email: unknown, password: unknown) {
  const ip = clientIp(c, a);
  const wait = await loginBlockedFor(a, ip);
  if (wait > 0) {
    c.header('Retry-After', String(wait));
    return c.json({ error: `Too many failed attempts. Try again in ${Math.ceil(wait / 60)} minute(s).`, code: 'rate_limited' }, 429);
  }
  const e = typeof email === 'string' ? email.trim().toLowerCase().slice(0, 320) : '';
  const p = typeof password === 'string' ? password.slice(0, 500) : '';
  // compare both, always, in constant time
  const emailOk = sameText(e, a.config.email.toLowerCase());
  const passOk = sameText(p, a.config.password);
  if (!(emailOk && passOk)) {
    await a.db.query(`insert into public.auth_login_failures (ip, at) values ($1, $2)`, [ip, new Date(a.now()).toISOString()]);
    return c.json({ error: 'Invalid email or password.', code: 'invalid_credentials' }, 401);
  }
  const { token, id, exp } = createToken(a.config, a.now());
  const nowIso = new Date(a.now()).toISOString();
  await a.db.query(`delete from public.auth_sessions where expires_at <= $1`, [nowIso]);
  await a.db.query(`delete from public.auth_login_failures where ip = $1`, [ip]);
  await a.db.query(`insert into public.auth_sessions (id_hash, created_at, expires_at) values ($1, $2, $3)`,
    [sha256(id), nowIso, new Date(exp * 1000).toISOString()]);
  c.header('Set-Cookie', cookieHeader(c, a, token, exp - Math.floor(a.now() / 1000)));
  return c.json({ authenticated: true, expiresAt: new Date(exp * 1000).toISOString() });
}

export async function logout(c: Context, a: AuthContext) {
  // a validly signed cookie (even if already expired server-side) ends that session
  const raw = readSessionCookie(c.req.header('cookie'));
  const t = raw ? raw.split('.') : [];
  if (t.length === 3 && verifyToken(a.config, raw, 0)) {
    await a.db.query(`delete from public.auth_sessions where id_hash = $1`, [sha256(t[0])]);
  }
  clearCookies(c, a);
  return c.json({ authenticated: false });
}

/**
 * Server-side page protection for the built website (local server): without a valid session,
 * every page except /login answers 302 -> /login?next=<page>. Register it before the
 * index.html fallback. (Pages hold no data; every /api call checks the session itself.)
 */
export function pageGate(a: AuthContext) {
  return async (c: Context, next: () => Promise<void>) => {
    if (c.req.path === '/login' || c.req.path.startsWith('/api/')) return next();
    if (await currentSession(a, c.req.header('cookie'))) return next();
    const back = c.req.path + (new URL(c.req.url).search || '');
    return c.redirect(back === '/' ? '/login' : `/login?next=${encodeURIComponent(back)}`, 302);
  };
}
