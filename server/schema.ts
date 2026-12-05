/**
 * Which database schema this code needs. Serverless functions can't read the migration
 * files at run time, so the latest name is kept here; tests/unit.test.ts fails if this
 * gets out of step with supabase/migrations/.
 * When you add a migration: add the .sql file AND update LATEST_MIGRATION.
 */
import type { Db } from './db.js';

export const LATEST_MIGRATION = '20261205000009_login_sessions.sql';

export type SchemaStatus =
  | { ok: true; latest: string }
  | { ok: false; reason: 'not_set_up' | 'outdated'; latest: string | null; needed: string };

/** Cheap check (one indexed query): is every migration this code relies on applied? */
export async function schemaStatus(db: Db): Promise<SchemaStatus> {
  let latest: string | null = null;
  try {
    latest = (await db.one<{ latest: string | null }>(`select max(name) as latest from public.schema_migrations`))?.latest ?? null;
  } catch (e) {
    if ((e as { code?: string }).code === '42P01') return { ok: false, reason: 'not_set_up', latest: null, needed: LATEST_MIGRATION };
    throw e;
  }
  if (!latest) return { ok: false, reason: 'not_set_up', latest: null, needed: LATEST_MIGRATION };
  // file names start with a timestamp, so text order = apply order
  if (latest < LATEST_MIGRATION) return { ok: false, reason: 'outdated', latest, needed: LATEST_MIGRATION };
  return { ok: true, latest };
}
