-- =====================================================================
-- SSCR TMS  |  Migration 1: core types, helpers, profiles, settings,
--              document sequences, audit log
-- =====================================================================

create extension if not exists pg_trgm;

-- ---------- Enumerations ---------------------------------------------
create type public.app_role as enum ('admin', 'operations', 'accounts', 'viewer');
create type public.party_type as enum ('consignor', 'consignee', 'both');
create type public.weight_unit as enum ('KG', 'MT');
create type public.lr_status as enum ('draft', 'final', 'cancelled');
create type public.invoice_status as enum ('draft', 'issued', 'cancelled');

-- ---------- Generic timestamp / user-stamp trigger --------------------
-- Sets created_by/updated_by from the logged-in Supabase user and
-- keeps updated_at current. created_* can never be changed on update.
create or replace function public.tg_stamp()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := coalesce(new.created_at, now());
    new.created_by := coalesce(new.created_by, auth.uid());
  else
    new.created_at := old.created_at;
    new.created_by := old.created_by;
  end if;
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end;
$$;

-- ---------- Profiles (one per auth user) ------------------------------
create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  full_name   text not null default '',
  email       text,
  role        public.app_role not null default 'viewer',
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  created_by  uuid,
  updated_by  uuid
);
create trigger profiles_stamp before insert or update on public.profiles
  for each row execute function public.tg_stamp();

-- New sign-ups get a profile. The very first user becomes an active admin.
-- Everyone after that starts as an INACTIVE viewer and sees nothing until
-- an admin approves them and assigns a role (Settings -> Users).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_first boolean := not exists (select 1 from public.profiles);
begin
  insert into public.profiles (id, full_name, email, role, is_active, created_by)
  values (new.id,
          coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)),
          new.email,
          case when v_first then 'admin'::public.app_role else 'viewer'::public.app_role end,
          v_first,
          new.id);
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- Role helpers (used by RLS) --------------------------------
create or replace function public.current_app_role()
returns public.app_role
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where id = auth.uid() and is_active;
$$;

create or replace function public.has_role(variadic roles public.app_role[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.current_app_role() = any (roles), false);
$$;

create or replace function public.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.current_app_role() is not null;
$$;

-- ---------- Company settings (single row) -----------------------------
create table public.company_settings (
  id                       smallint primary key default 1 check (id = 1),
  company_name             text not null,
  header_blessing          text,
  address_line1            text,
  address_line2            text,
  city                     text,
  tehsil                   text,
  district                 text,
  state                    text,
  state_code               text,
  pin_code                 text,
  gstin                    text,
  pan                      text,
  phones                   text,
  email                    text,
  website                  text,
  logo_path                text,
  signature_path           text,
  bank_name                text,
  bank_account_no          text,
  bank_ifsc                text,
  bank_branch              text,
  lr_title                 text not null default 'CONSIGNMENT NOTE / NON NEGOTIABLE WAY BILL',
  lr_caution_text          text,
  lr_terms                 text,
  lr_declaration           text,
  invoice_terms            text,
  default_pickup_type      text,
  default_delivery_type    text,
  default_payment_status   text,
  default_weight_unit      public.weight_unit not null default 'KG',
  default_sac_code         text,
  cgst_rate                numeric(5,2) not null default 9,
  sgst_rate                numeric(5,2) not null default 9,
  igst_rate                numeric(5,2) not null default 18,
  operations_can_edit_freight boolean not null default true,
  pdf_settings             jsonb not null default '{}'::jsonb,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  created_by               uuid,
  updated_by               uuid
);
create trigger company_settings_stamp before insert or update on public.company_settings
  for each row execute function public.tg_stamp();

-- The single settings row starts EMPTY of company details: the owner enters the company
-- name, address, GSTIN, bank details etc. in Settings. Only generic document defaults are set.
insert into public.company_settings (
  company_name,
  lr_caution_text, lr_declaration,
  default_pickup_type, default_delivery_type, default_payment_status,
  default_weight_unit, default_sac_code, pdf_settings
) values (
  '',
  'GOODS ARE CARRIED AT OWNER''S RISK ONLY',
  '"Received above shipment along with all the documents in order and in good condition. I/We hereby agree to pay all the charges including octroi & taxes as applicable."',
  'Door to Door', 'Door to Door', 'To Be Billed',
  'KG', '9965',
  '{"lr_orientation":"landscape","lr_copies":["Consignor Copy","Consignee Copy","Driver Copy","Office Copy"],"show_logo":true}'::jsonb
);

-- ---------- Document number sequences --------------------------------
create table public.document_sequences (
  id            uuid primary key default gen_random_uuid(),
  doc_type      text not null unique check (doc_type in ('lr', 'invoice', 'trip', 'payment')),
  mode          text not null default 'manual' check (mode in ('manual', 'auto')),
  prefix        text not null default '',
  suffix        text not null default '',
  next_number   bigint not null default 1 check (next_number > 0),
  padding       smallint not null default 0 check (padding between 0 and 10),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  created_by    uuid,
  updated_by    uuid
);
create trigger document_sequences_stamp before insert or update on public.document_sequences
  for each row execute function public.tg_stamp();

-- LR and invoice numbers start at 1 (set the starting number in Settings -> Numbering).
-- Both default to MANUAL entry; admin can switch to auto in Settings.
insert into public.document_sequences (doc_type, mode, prefix, next_number) values
  ('lr', 'manual', '', 1),
  ('invoice', 'manual', '', 1),
  ('trip', 'auto', 'TRIP-', 1),
  ('payment', 'auto', 'RCPT-', 1);

-- Preview the next number without consuming it.
create or replace function public.peek_document_number(p_doc_type text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select prefix || lpad(next_number::text, greatest(padding, length(next_number::text)), '0') || suffix
  from public.document_sequences where doc_type = p_doc_type;
$$;

-- Atomically consume the next number (row lock prevents two users
-- getting the same number).
create or replace function public.take_document_number(p_doc_type text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_seq public.document_sequences;
begin
  if not public.is_active_user() then
    raise exception 'Not authorised';
  end if;
  select * into v_seq from public.document_sequences where doc_type = p_doc_type for update;
  if not found then
    raise exception 'Unknown document type %', p_doc_type;
  end if;
  update public.document_sequences set next_number = next_number + 1 where id = v_seq.id;
  return v_seq.prefix
      || lpad(v_seq.next_number::text, greatest(v_seq.padding, length(v_seq.next_number::text)), '0')
      || v_seq.suffix;
end;
$$;

-- ---------- Audit log --------------------------------------------------
create table public.audit_logs (
  id          bigint generated always as identity primary key,
  table_name  text not null,
  record_id   text,
  action      text not null check (action in ('INSERT', 'UPDATE', 'DELETE')),
  old_data    jsonb,
  new_data    jsonb,
  changed_fields text[],
  changed_by  uuid,
  changed_at  timestamptz not null default now()
);
create index audit_logs_record_idx on public.audit_logs (table_name, record_id, changed_at desc);
create index audit_logs_changed_at_idx on public.audit_logs (changed_at desc);

create or replace function public.tg_audit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_changed text[];
begin
  if tg_op in ('UPDATE', 'DELETE') then v_old := to_jsonb(old); end if;
  if tg_op in ('INSERT', 'UPDATE') then v_new := to_jsonb(new); end if;
  if tg_op = 'UPDATE' then
    select array_agg(key) into v_changed
    from jsonb_each(v_new) n
    where n.key not in ('updated_at', 'updated_by')
      and n.value is distinct from v_old -> n.key;
    if v_changed is null then
      return new; -- nothing meaningful changed
    end if;
  end if;
  insert into public.audit_logs (table_name, record_id, action, old_data, new_data, changed_fields, changed_by)
  values (tg_table_name,
          coalesce((v_new ->> 'id'), (v_old ->> 'id')),
          tg_op, v_old, v_new, v_changed, auth.uid());
  return coalesce(new, old);
end;
$$;
