/** Test-only owner login settings and a helper that logs in and returns the session cookie. */
import type { AuthConfig } from '../server/auth.js';

export const TEST_AUTH: AuthConfig = {
  email: 'owner@test.local',
  password: 'correct horse battery staple',
  secret: 'test-session-secret-0123456789-abcdefghij',
  sessionHours: 12,
};

export const TEST_ENV = {
  OWNER_EMAIL: TEST_AUTH.email,
  OWNER_PASSWORD: TEST_AUTH.password,
  APP_SESSION_SECRET: TEST_AUTH.secret,
};

/** "name=value" from a response's Set-Cookie header (the session cookie), or '' if none. */
export function sessionCookieFrom(res: Response): string {
  const all = typeof (res.headers as any).getSetCookie === 'function' ? (res.headers as any).getSetCookie() as string[] : [res.headers.get('set-cookie') ?? ''];
  for (const line of all) {
    const m = line.match(/^((?:__Host-)?sscr_session)=([^;]*)/);
    if (m && m[2]) return `${m[1]}=${m[2]}`;
  }
  return '';
}

type Fetcher = (input: string | Request, init?: RequestInit) => Response | Promise<Response>;

/** Logs in through POST /api/auth/login and returns the cookie to send as the Cookie header. */
export async function loginCookie(fetcher: Fetcher, base = '', extraHeaders: Record<string, string> = {}, creds = TEST_AUTH): Promise<string> {
  const res = await fetcher(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'x-sscr-client': '1', 'content-type': 'application/json', ...extraHeaders },
    body: JSON.stringify({ email: creds.email, password: creds.password }),
  });
  const cookie = sessionCookieFrom(res);
  if (res.status !== 200 || !cookie) throw new Error(`login failed: ${res.status} ${await res.text()}`);
  return cookie;
}
