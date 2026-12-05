/**
 * .env loading and the default database location, shared by the server and scripts.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Reads KEY=value lines from .env without overriding variables already set. */
export function loadEnv(file = '.env') {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

/**
 * Local database folder used when DATABASE_URL is not set.
 * On Windows it lives in %LOCALAPPDATA%\SSCR-TMS\data, OUTSIDE OneDrive/Desktop:
 * cloud sync touching a live database folder can corrupt it.
 */
export function defaultDataDir() {
  const base = process.platform === 'win32' && process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, 'SSCR-TMS')
    : join(process.cwd(), '.sscr');
  return join(base, 'data');
}

/** DATABASE_URL, or a persistent local PGlite database when it is not configured. */
export function databaseUrl(log: (s: string) => void = console.log): string {
  const url = process.env.DATABASE_URL?.trim();
  if (url) return url;
  const fallback = `pglite:${defaultDataDir()}`;
  log(`[db] DATABASE_URL not set; using the local database at ${defaultDataDir()}`);
  return fallback;
}

/** Safe description of the database for logs (never prints a password). */
export function describeDb(url: string) {
  if (url === 'memory:') return 'in-memory (data is NOT kept)';
  if (url.startsWith('pglite:')) return `local PGlite at ${url.slice('pglite:'.length)}`;
  try { const u = new URL(url); return `PostgreSQL at ${u.hostname}`; } catch { return 'PostgreSQL'; }
}
