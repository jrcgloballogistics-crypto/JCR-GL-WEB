import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from './db.js';

/** Minimal stand-ins for Supabase's auth / storage schemas (PGlite only). */
const SUPABASE_STUB = `
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  end $$;
  create schema if not exists auth;
  create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
  create or replace function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create schema if not exists storage;
  create table if not exists storage.buckets (id text primary key, name text, public boolean default false);
  create table if not exists storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
`;

export function migrationsDir(root = process.cwd()) {
  return join(root, 'supabase', 'migrations');
}

export function listMigrations(dir = migrationsDir()) {
  return readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
}

/**
 * Applies pending migrations, each in its own transaction, recording them in
 * public.schema_migrations. A Supabase project set up earlier by pasting
 * setup_all.sql (migrations 1-5) is detected and recorded instead of re-run.
 *
 * Production safety:
 *  - only ever ADDS migrations that are not recorded yet; never drops or re-runs one
 *  - each migration runs in a transaction: it applies completely or not at all
 *  - a transaction-scoped advisory lock lets only one process migrate at a time
 *    (works through Supabase's transaction pooler, unlike a session lock)
 *  - dryRun: report what would be applied without changing anything
 * Returns the migrations applied (or, with dryRun, the ones pending).
 */
export async function migrate(db: Db, opts: { dir?: string; log?: (s: string) => void; dryRun?: boolean } = {}) {
  const dir = opts.dir ?? migrationsDir();
  const log = opts.log ?? (() => {});
  const files = listMigrations(dir);

  if (opts.dryRun) {
    const hasTable = await db.one(`select 1 from pg_tables where schemaname = 'public' and tablename = 'schema_migrations'`);
    const applied = new Set(hasTable ? (await db.query<{ name: string }>(`select name from public.schema_migrations`)).map((r) => r.name) : []);
    const pending = files.filter((f) => !applied.has(f));
    pending.forEach((f) => log(`pending ${f}`));
    return pending;
  }

  if (db.kind === 'pglite') {
    const hasAuth = await db.one(`select 1 from pg_namespace where nspname = 'auth'`);
    if (!hasAuth) await db.exec(SUPABASE_STUB);
  }

  await db.exec(`create table if not exists public.schema_migrations (
    name text primary key, applied_at timestamptz not null default now())`);
  await db.exec(`alter table public.schema_migrations enable row level security`);

  const applied = new Set((await db.query<{ name: string }>(`select name from public.schema_migrations`)).map((r) => r.name));

  if (applied.size === 0) {
    const hasCore = await db.one(`select 1 from pg_tables where schemaname = 'public' and tablename = 'lrs'`);
    if (hasCore) {
      // Pre-existing schema from setup_all.sql. Record what's already there.
      const marker: Record<string, string> = {
        '20261113000001_core.sql': `select 1 from pg_tables where schemaname='public' and tablename='company_settings'`,
        '20261113000002_masters.sql': `select 1 from pg_tables where schemaname='public' and tablename='parties'`,
        '20261113000003_lr.sql': `select 1 from pg_tables where schemaname='public' and tablename='lrs'`,
        '20261113000004_finance.sql': `select 1 from pg_tables where schemaname='public' and tablename='invoices'`,
        '20261113000005_security.sql': `select 1 from pg_proc where proname='dashboard_stats'`,
        '20261114000006_owner_mode_and_modules.sql': `select 1 from pg_tables where schemaname='public' and tablename='payment_allocations'`,
      };
      for (const f of files) {
        if (marker[f] && (await db.one(marker[f]))) {
          await db.query(`insert into public.schema_migrations (name) values ($1) on conflict do nothing`, [f]);
          applied.add(f);
          log(`recorded existing ${f}`);
        }
      }
    }
  }

  const done: string[] = [];
  for (const f of files) {
    if (applied.has(f)) continue;
    const sql = readFileSync(join(dir, f), 'utf8');
    const ran = await db.tx(async (t) => {
      await t.query(`select pg_advisory_xact_lock(hashtext('sscr_schema_migrations'))`);
      // another process may have applied it while we waited for the lock
      if (await t.one(`select 1 from public.schema_migrations where name = $1`, [f])) return false;
      await t.exec(sql);
      await t.query(`insert into public.schema_migrations (name) values ($1)`, [f]);
      return true;
    });
    if (!ran) { log(`skipped ${f} (already applied by another process)`); continue; }
    done.push(f);
    log(`applied ${f}`);
  }
  return done;
}
