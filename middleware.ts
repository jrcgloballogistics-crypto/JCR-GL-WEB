/**
 * Vercel Routing Middleware: server-side page protection for the website on Vercel
 * (the local server does the same with pageGate() in server/auth.ts).
 *
 * Before any page is served, the session cookie's signature and expiry are checked with the
 * same key as server/auth.ts (APP_SESSION_SECRET + OWNER_EMAIL + OWNER_PASSWORD). Without a
 * valid cookie every page except /login answers 302 -> /login?next=<page>.
 * Missing or incomplete login settings = no page is served (fails closed).
 *
 * /api/* is NOT handled here: every API route checks the session itself, including whether
 * it was logged out (database), and answers 401. /assets/* is the compiled app code only
 * (no business data), which the login page needs too.
 *
 * Web Crypto only (no node: imports), so it runs on Vercel's default middleware runtime.
 */

export const config = {
  matcher: ['/((?!api/|api$|assets/).*)'],
};

const COOKIE_NAMES = ['__Host-sscr_session', 'sscr_session'];
const enc = new TextEncoder();
type Env = Record<string, string | undefined>;

function b64url(buf: ArrayBuffer) {
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function hmac(key: BufferSource, data: string) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, enc.encode(data));
}

function readCookie(header: string | null): string | undefined {
  if (!header) return undefined;
  const found = new Map<string, string>();
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) found.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  for (const n of COOKIE_NAMES) if (found.has(n)) return found.get(n);
  return undefined;
}

/** Same rules as verifyToken() in server/auth.ts: format, HMAC signature, not expired. */
export async function validSessionCookie(cookieHeader: string | null, env: Env, nowMs = Date.now()): Promise<boolean> {
  const email = (env.OWNER_EMAIL ?? '').trim();
  const password = env.OWNER_PASSWORD ?? '';
  const secret = (env.APP_SESSION_SECRET ?? '').trim();
  if (!email || !password || secret.length < 32) return false;
  const token = readCookie(cookieHeader);
  if (!token || token.length > 200) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [id, expText, sig] = parts;
  if (!/^[A-Za-z0-9_-]{43}$/.test(id) || !/^\d{1,12}$/.test(expText)) return false;
  if (Number(expText) * 1000 <= nowMs) return false;
  const pwHash = hex(await crypto.subtle.digest('SHA-256', enc.encode(password)));
  const signingKey = await hmac(enc.encode(secret), `sscr-session-v1\n${email.toLowerCase()}\n${pwHash}`);
  const expected = b64url(await hmac(signingKey, `${id}.${expText}`));
  if (expected.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0;
}

/** Continue to the requested page (what next() from @vercel/functions returns). */
const pass = () => new Response(null, { headers: { 'x-middleware-next': '1' } });

export async function pageGuard(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === '/login' || path === '/api' || path.startsWith('/api/') || path.startsWith('/assets/')) return pass();
  if (await validSessionCookie(request.headers.get('cookie'), env)) return pass();
  const back = path + url.search;
  const location = back === '/' ? '/login' : `/login?next=${encodeURIComponent(back)}`;
  return new Response(null, { status: 302, headers: { Location: location, 'Cache-Control': 'no-store' } });
}

export default function middleware(request: Request) {
  return pageGuard(request, process.env);
}
