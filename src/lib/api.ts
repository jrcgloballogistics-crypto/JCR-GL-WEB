/**
 * Browser -> SSCR server API. The browser never talks to the database directly.
 * Every request carries x-sscr-client (blocks cross-site requests). The login session is an
 * HttpOnly cookie the browser sends by itself; this code never sees it. A 401 from any data
 * call means the session ended (logged out, expired or login changed): the app returns to /login.
 */
export const UNAUTHORIZED_EVENT = 'sscr:unauthorized';

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public details?: any) { super(message); }
}

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return { 'x-sscr-client': '1', ...extra };
}

export type Query = Record<string, string | number | boolean | null | undefined>;
export const qs = (q?: Query) => {
  if (!q) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

async function handle<T>(res: Response, authCall = false): Promise<T> {
  // login / session-check calls report 401 themselves; any other 401 = session over
  if (res.status === 401 && !authCall) window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT));
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    if (data?.error) throw new ApiError(res.status, data.error, data.code, data.details);
    // replies from the hosting platform itself (not JSON from the SSCR server)
    if (res.status === 413) throw new ApiError(413, 'This file is too large for the online server (limit about 4 MB). Make the file smaller, or do this from the office PC (npm start).', 'too_large');
    if (res.status === 504) throw new ApiError(504, 'The server took too long to answer. Please try again; for very large jobs use the office PC.', 'timeout');
    throw new ApiError(res.status, `Request failed (${res.status})`);
  }
  return data as T;
}

export async function api<T = any>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}${qs(query)}`, {
      method,
      credentials: 'same-origin',
      headers: headers(body !== undefined ? { 'content-type': 'application/json' } : {}),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Is it running? (Start it with "npm start".)');
  }
  return handle<T>(res, path.startsWith('/auth/'));
}

export const get = <T = any>(path: string, query?: Query) => api<T>('GET', path, undefined, query);
export const post = <T = any>(path: string, body?: unknown) => api<T>('POST', path, body ?? {});
export const put = <T = any>(path: string, body?: unknown) => api<T>('PUT', path, body ?? {});
export const del = <T = any>(path: string) => api<T>('DELETE', path);

export async function uploadFile(file: File): Promise<{ id: string; file_name: string; mime_type: string; size_bytes: number }> {
  const fd = new FormData();
  fd.append('file', file);
  const res = await fetch('/api/files', { method: 'POST', body: fd, headers: headers(), credentials: 'same-origin' });
  return handle(res);
}

/** Download a protected file / backup as a Blob (needs the login session). */
export async function fetchBlob(path: string): Promise<Blob> {
  const res = await fetch(`/api${path}`, { headers: headers(), credentials: 'same-origin' });
  if (!res.ok) await handle(res);
  return res.blob();
}

export async function postRaw<T = any>(path: string, raw: string): Promise<T> {
  const res = await fetch(`/api${path}`, { method: 'POST', body: raw, headers: headers({ 'content-type': 'application/json' }), credentials: 'same-origin' });
  return handle<T>(res);
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  return (e as Error)?.message ?? String(e);
}

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
