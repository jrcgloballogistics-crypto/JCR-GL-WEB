-- =====================================================================
-- 009: owner login (server/auth.ts).
--   The login email / password live ONLY in server environment variables
--   (OWNER_EMAIL, OWNER_PASSWORD). Nothing about the owner or the password is
--   stored here. These two tables only let the server:
--     auth_sessions        end a session for real on logout (only a SHA-256 hash of
--                          the random session id is kept, never the cookie itself)
--     auth_login_failures  limit failed login attempts across restarts / instances
--   Not part of backups (short-lived security data). Additive only.
-- =====================================================================

create table if not exists public.auth_sessions (
  id_hash     text primary key check (length(id_hash) = 64),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index if not exists auth_sessions_expires_idx on public.auth_sessions (expires_at);

create table if not exists public.auth_login_failures (
  id   bigint generated always as identity primary key,
  ip   text not null,
  at   timestamptz not null default now()
);
create index if not exists auth_login_failures_ip_at_idx on public.auth_login_failures (ip, at);
create index if not exists auth_login_failures_at_idx on public.auth_login_failures (at);

-- Same protection as every other table: the Supabase public Data API sees nothing.
alter table public.auth_sessions enable row level security;
alter table public.auth_login_failures enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on public.auth_sessions, public.auth_login_failures from anon, authenticated';
    execute 'revoke all on all sequences in schema public from anon, authenticated';
  end if;
end $$;
