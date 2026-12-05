-- GENERATED FILE: do not edit. Source: supabase/migrations/*.sql (npm run sql:bundle)
-- Paste into Supabase Dashboard -> SQL Editor -> New query -> Run. Run ONCE on a new project.

-- >>>>>>>>>> 20261113000001_core.sql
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

-- >>>>>>>>>> 20261113000002_masters.sql
-- =====================================================================
-- SSCR TMS  |  Migration 2: master data
--   parties, party_addresses, vehicles, drivers, vendors,
--   destinations, materials
-- =====================================================================

-- GSTIN format: 2-digit state + 10-char PAN + entity + 'Z' + checksum
create or replace function public.is_valid_gstin(p text)
returns boolean
language sql
immutable
as $$
  select p is null or p = '' or p ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$';
$$;

-- Vehicle numbers stored as RJ27GB7723 (upper-case, no spaces / dashes)
create or replace function public.normalize_vehicle_no(p text)
returns text
language sql
immutable
as $$
  select nullif(upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g')), '');
$$;

-- ---------- Parties ---------------------------------------------------
-- One party can be consignor, consignee or both; never locked to a role.
create table public.parties (
  id               uuid primary key default gen_random_uuid(),
  party_code       bigint generated always as identity unique,
  name             text not null check (length(trim(name)) > 0),
  party_type       public.party_type not null default 'both',
  gstin            text check (public.is_valid_gstin(gstin)),
  pan              text,
  address          text,
  city             text,
  district         text,
  state            text,
  state_code       text check (state_code is null or state_code ~ '^[0-9]{2}$'),
  pin_code         text check (pin_code is null or pin_code ~ '^[0-9]{6}$'),
  contact_person   text,
  mobile           text,
  alt_mobile       text,
  email            text,
  billing_address  text,
  notes            text,
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  created_by       uuid,
  updated_by       uuid
);
create index parties_name_trgm on public.parties using gin (name gin_trgm_ops);
create index parties_gstin_idx on public.parties (gstin);
create index parties_mobile_idx on public.parties (mobile);

create or replace function public.tg_parties_normalize()
returns trigger
language plpgsql
as $$
begin
  new.name := regexp_replace(trim(new.name), '\s+', ' ', 'g');
  new.gstin := nullif(upper(regexp_replace(coalesce(new.gstin, ''), '\s', '', 'g')), '');
  new.pin_code := nullif(trim(coalesce(new.pin_code, '')), '');
  new.state_code := nullif(trim(coalesce(new.state_code, '')), '');
  if new.gstin is not null then
    new.state_code := coalesce(new.state_code, left(new.gstin, 2));
    new.pan := coalesce(nullif(new.pan, ''), substr(new.gstin, 3, 10));
  end if;
  return new;
end;
$$;
create trigger parties_normalize before insert or update on public.parties
  for each row execute function public.tg_parties_normalize();
create trigger parties_stamp before insert or update on public.parties
  for each row execute function public.tg_stamp();

-- Additional addresses (branches, plants, warehouses) per party
create table public.party_addresses (
  id           uuid primary key default gen_random_uuid(),
  party_id     uuid not null references public.parties (id) on delete cascade,
  label        text not null default 'Branch',
  address      text not null,
  city         text,
  district     text,
  state        text,
  state_code   text check (state_code is null or state_code ~ '^[0-9]{2}$'),
  pin_code     text check (pin_code is null or pin_code ~ '^[0-9]{6}$'),
  gstin        text check (public.is_valid_gstin(gstin)),
  contact_person text,
  mobile       text,
  is_default   boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  created_by   uuid,
  updated_by   uuid
);
create index party_addresses_party_idx on public.party_addresses (party_id);
create unique index party_addresses_one_default on public.party_addresses (party_id) where is_default;
create trigger party_addresses_stamp before insert or update on public.party_addresses
  for each row execute function public.tg_stamp();

-- ---------- Vehicles --------------------------------------------------
create table public.vehicles (
  id                uuid primary key default gen_random_uuid(),
  vehicle_code      bigint generated always as identity unique,
  vehicle_number    text not null unique,
  vehicle_type      text,
  capacity          numeric(12,3) check (capacity is null or capacity >= 0),
  capacity_unit     public.weight_unit not null default 'MT',
  category          text not null default 'own' check (category in ('own', 'attached', 'market')),
  owner_name        text,
  owner_mobile      text,
  rc_number         text,
  rc_expiry         date,
  insurance_company text,
  insurance_policy_no text,
  insurance_expiry  date,
  fitness_expiry    date,
  permit_number     text,
  permit_expiry     date,
  notes             text,
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  created_by        uuid,
  updated_by        uuid
);
create index vehicles_number_trgm on public.vehicles using gin (vehicle_number gin_trgm_ops);

create or replace function public.tg_vehicles_normalize()
returns trigger
language plpgsql
as $$
begin
  new.vehicle_number := public.normalize_vehicle_no(new.vehicle_number);
  if new.vehicle_number is null then
    raise exception 'Vehicle number is required';
  end if;
  return new;
end;
$$;
create trigger vehicles_normalize before insert or update on public.vehicles
  for each row execute function public.tg_vehicles_normalize();
create trigger vehicles_stamp before insert or update on public.vehicles
  for each row execute function public.tg_stamp();

-- ---------- Drivers ---------------------------------------------------
create table public.drivers (
  id                   uuid primary key default gen_random_uuid(),
  driver_code          bigint generated always as identity unique,
  name                 text not null check (length(trim(name)) > 0),
  mobile               text,
  alt_mobile           text,
  licence_number       text,
  licence_expiry       date,
  address              text,
  assigned_vehicle_id  uuid references public.vehicles (id) on delete set null,
  emergency_contact_name   text,
  emergency_contact_number text,
  notes                text,
  is_active            boolean not null default true,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  created_by           uuid,
  updated_by           uuid
);
create index drivers_name_trgm on public.drivers using gin (name gin_trgm_ops);
create unique index drivers_licence_unique on public.drivers (upper(licence_number)) where licence_number is not null and licence_number <> '';
create index drivers_vehicle_idx on public.drivers (assigned_vehicle_id);
create trigger drivers_stamp before insert or update on public.drivers
  for each row execute function public.tg_stamp();

-- ---------- Vendors (fleet owners, brokers, fuel pumps, repair shops) -
create table public.vendors (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (length(trim(name)) > 0),
  vendor_type  text,
  gstin        text check (public.is_valid_gstin(gstin)),
  mobile       text,
  address      text,
  bank_details text,
  notes        text,
  is_active    boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  created_by   uuid,
  updated_by   uuid
);
create trigger vendors_stamp before insert or update on public.vendors
  for each row execute function public.tg_stamp();

-- ---------- Destinations / stations ----------------------------------
create table public.destinations (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (length(trim(name)) > 0),
  district     text,
  state        text,
  pin_code     text,
  default_distance_km numeric(8,1),
  default_transit_days smallint,
  is_active    boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  created_by   uuid,
  updated_by   uuid
);
create unique index destinations_name_unique on public.destinations (lower(name));
create trigger destinations_stamp before insert or update on public.destinations
  for each row execute function public.tg_stamp();

-- ---------- Materials -------------------------------------------------
create table public.materials (
  id              uuid primary key default gen_random_uuid(),
  name            text not null check (length(trim(name)) > 0),
  hsn_code        text,
  default_packing text,
  default_unit    text,
  notes           text,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid,
  updated_by      uuid
);
create unique index materials_name_unique on public.materials (lower(name));
create trigger materials_stamp before insert or update on public.materials
  for each row execute function public.tg_stamp();

-- >>>>>>>>>> 20261113000003_lr.sql
-- =====================================================================
-- SSCR TMS  |  Migration 3: trips, LR / bilty and children
-- Every LR stores a SNAPSHOT of party / vehicle / driver / company data
-- at the time it was made, so later master edits never alter old LRs.
-- =====================================================================

create table public.trips (
  id            uuid primary key default gen_random_uuid(),
  trip_number   text not null unique,
  vehicle_id    uuid references public.vehicles (id) on delete set null,
  vehicle_number text,
  driver_id     uuid references public.drivers (id) on delete set null,
  vendor_id     uuid references public.vendors (id) on delete set null,
  start_date    date,
  end_date      date,
  from_station  text,
  to_station    text,
  hire_amount   numeric(14,2),
  status        text not null default 'open' check (status in ('open', 'closed', 'cancelled')),
  notes         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  created_by    uuid,
  updated_by    uuid
);
create trigger trips_stamp before insert or update on public.trips
  for each row execute function public.tg_stamp();

create table public.lrs (
  id                 uuid primary key default gen_random_uuid(),
  -- A. Basic
  lr_number          text not null check (length(trim(lr_number)) > 0),   -- GR No.
  lr_date            date not null default (now() at time zone 'Asia/Kolkata')::date,
  cn_number          text,
  status             public.lr_status not null default 'draft',
  trip_id            uuid references public.trips (id) on delete set null,
  vehicle_id         uuid references public.vehicles (id) on delete set null,
  vehicle_number     text,
  vehicle_type       text,
  driver_id          uuid references public.drivers (id) on delete set null,
  driver_name        text,
  driver_mobile      text,
  driver_licence     text,
  loading_station    text,
  delivery_station   text,
  distance_km        numeric(8,1) check (distance_km is null or distance_km >= 0),
  transit_days       smallint check (transit_days is null or transit_days >= 0),
  pickup_type        text,
  delivery_type      text,
  load_type          text,
  insurance_policy_no text,
  payment_status     text not null default 'To Be Billed'
                     check (payment_status in ('To Be Billed', 'Paid', 'Unpaid', 'Partially Paid', 'To Pay')),

  -- B. Consignor (snapshot + link)
  consignor_id       uuid references public.parties (id) on delete set null,
  consignor_name     text,
  consignor_address  text,
  consignor_gstin    text,
  consignor_state    text,
  consignor_state_code text,
  consignor_contact  text,

  -- C. Consignee (snapshot + link)
  consignee_id       uuid references public.parties (id) on delete set null,
  consignee_name     text,
  consignee_address  text,
  consignee_gstin    text,
  consignee_state    text,
  consignee_state_code text,
  consignee_contact  text,

  -- Who is invoiced for this LR (defaults to consignor in the UI)
  billing_party_id   uuid references public.parties (id) on delete set null,
  billing_party_name text,

  -- E. Weights: every value entered manually, each with its own unit
  net_weight              numeric(14,3) check (net_weight is null or net_weight >= 0),
  net_weight_unit         public.weight_unit not null default 'KG',
  gross_weight            numeric(14,3) check (gross_weight is null or gross_weight >= 0),
  gross_weight_unit       public.weight_unit not null default 'KG',
  charged_weight          numeric(14,3) check (charged_weight is null or charged_weight >= 0),
  charged_weight_unit     public.weight_unit not null default 'KG',
  min_guarantee_weight    numeric(14,3) check (min_guarantee_weight is null or min_guarantee_weight >= 0),
  min_guarantee_weight_unit public.weight_unit not null default 'KG',
  actual_loading_weight   numeric(14,3) check (actual_loading_weight is null or actual_loading_weight >= 0),
  actual_loading_weight_unit public.weight_unit not null default 'KG',
  actual_unloading_weight numeric(14,3) check (actual_unloading_weight is null or actual_unloading_weight >= 0),
  actual_unloading_weight_unit public.weight_unit not null default 'KG',

  -- F. Primary documents (more rows in lr_documents)
  eway_bill_no       text,
  eway_bill_date     date,
  eway_bill_valid_upto date,
  invoice_no         text,
  invoice_date       date,

  -- G. Freight
  freight_amount     numeric(14,2) check (freight_amount is null or freight_amount >= 0),
  rate_per_mt        numeric(14,2) check (rate_per_mt is null or rate_per_mt >= 0),
  advance_amount     numeric(14,2) check (advance_amount is null or advance_amount >= 0),
  balance_amount     numeric(14,2),
  payment_mode       text,
  freight_paid_by    text,
  gst_paid_by        text,
  octroi_paid_by     text,
  amount_charges_text text,          -- e.g. "To Be Billed" printed in the AMOUNT CHARGES box

  -- H. Insurance & other
  transit_insurance_by text,
  insurance_company  text,
  policy_date        date,
  gst_applicability  text,
  exempt_status      text,
  loading_detention  text,
  reporting_at       timestamptz,
  releasing_at       timestamptz,
  detention_reason   text,
  booked_by          text,
  remarks            text,

  -- Snapshot of company header / terms used for this LR's PDF
  company_snapshot   jsonb,

  duplicated_from    uuid references public.lrs (id) on delete set null,
  cancelled_at       timestamptz,
  cancelled_by       uuid,
  cancel_reason      text,

  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  created_by         uuid,
  updated_by         uuid,

  constraint lrs_cancel_reason check (status <> 'cancelled' or cancel_reason is not null)
);

create unique index lrs_number_unique on public.lrs (upper(trim(lr_number)));
create index lrs_date_idx on public.lrs (lr_date desc);
create index lrs_vehicle_idx on public.lrs (vehicle_number);
create index lrs_consignor_idx on public.lrs (consignor_id);
create index lrs_consignee_idx on public.lrs (consignee_id);
create index lrs_billing_party_idx on public.lrs (billing_party_id);
create index lrs_status_idx on public.lrs (status, payment_status);
create index lrs_eway_idx on public.lrs (eway_bill_no);
create index lrs_search_trgm on public.lrs using gin (
  (coalesce(lr_number, '') || ' ' || coalesce(vehicle_number, '') || ' ' ||
   coalesce(consignor_name, '') || ' ' || coalesce(consignee_name, '') || ' ' ||
   coalesce(delivery_station, '') || ' ' || coalesce(eway_bill_no, '')) gin_trgm_ops);

-- Normalise vehicle no., auto-link to Vehicle Master when it matches,
-- trim LR number, and enforce the freight-permission setting.
create or replace function public.tg_lrs_before()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role public.app_role := public.current_app_role();
  v_ops_freight boolean;
begin
  new.lr_number := trim(new.lr_number);
  new.vehicle_number := public.normalize_vehicle_no(new.vehicle_number);
  if new.vehicle_number is not null and new.vehicle_id is null then
    select id into new.vehicle_id from public.vehicles where vehicle_number = new.vehicle_number;
  end if;

  if v_role = 'operations' then
    select operations_can_edit_freight into v_ops_freight from public.company_settings where id = 1;
    if not coalesce(v_ops_freight, true) then
      if tg_op = 'INSERT' then
        if coalesce(new.freight_amount, new.rate_per_mt, new.advance_amount, new.balance_amount) is not null then
          raise exception 'Your role is not permitted to enter freight amounts';
        end if;
      elsif (new.freight_amount, new.rate_per_mt, new.advance_amount, new.balance_amount)
            is distinct from (old.freight_amount, old.rate_per_mt, old.advance_amount, old.balance_amount) then
        raise exception 'Your role is not permitted to change freight amounts';
      end if;
    end if;
  end if;

  if tg_op = 'UPDATE' and old.status = 'cancelled' and new.status = 'cancelled'
     and to_jsonb(new) - array['updated_at','updated_by'] is distinct from to_jsonb(old) - array['updated_at','updated_by'] then
    raise exception 'Cancelled LR % cannot be edited', old.lr_number;
  end if;

  if new.status = 'cancelled' and (tg_op = 'INSERT' or old.status <> 'cancelled') then
    new.cancelled_at := now();
    new.cancelled_by := auth.uid();
  end if;
  return new;
end;
$$;
create trigger lrs_before before insert or update on public.lrs
  for each row execute function public.tg_lrs_before();
create trigger lrs_stamp before insert or update on public.lrs
  for each row execute function public.tg_stamp();

-- D. Material rows (unlimited per LR)
create table public.lr_materials (
  id              uuid primary key default gen_random_uuid(),
  lr_id           uuid not null references public.lrs (id) on delete cascade,
  sr_no           smallint not null,
  material_id     uuid references public.materials (id) on delete set null,
  description     text not null,
  hsn_code        text,
  packages        numeric(12,2),
  packing_method  text,
  goods_value     numeric(14,2) check (goods_value is null or goods_value >= 0),
  invoice_no      text,
  quantity        numeric(14,3),
  unit            text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid,
  updated_by      uuid,
  unique (lr_id, sr_no)
);
create index lr_materials_lr_idx on public.lr_materials (lr_id);
create trigger lr_materials_stamp before insert or update on public.lr_materials
  for each row execute function public.tg_stamp();

-- F. Additional documents
create table public.lr_documents (
  id           uuid primary key default gen_random_uuid(),
  lr_id        uuid not null references public.lrs (id) on delete cascade,
  doc_type     text not null,           -- 'Invoice', 'E-Way Bill', 'Delivery Challan', 'Other'
  doc_number   text,
  doc_date     date,
  details      text,
  file_path    text,                    -- optional scan in storage bucket 'lr-files'
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  created_by   uuid,
  updated_by   uuid
);
create index lr_documents_lr_idx on public.lr_documents (lr_id);
create trigger lr_documents_stamp before insert or update on public.lr_documents
  for each row execute function public.tg_stamp();

-- I. Signatures
create table public.lr_signatures (
  id                 uuid primary key default gen_random_uuid(),
  lr_id              uuid not null references public.lrs (id) on delete cascade,
  role               text not null check (role in ('consignor', 'consignee', 'driver', 'transporter')),
  signer_name        text,
  designation_contact text,
  signature_path     text,              -- PNG in storage bucket 'signatures'
  signed_at          timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  created_by         uuid,
  updated_by         uuid,
  unique (lr_id, role)
);
create trigger lr_signatures_stamp before insert or update on public.lr_signatures
  for each row execute function public.tg_stamp();

-- >>>>>>>>>> 20261113000004_finance.sql
-- =====================================================================
-- SSCR TMS  |  Migration 4: invoices, invoice lines, payments, expenses
-- =====================================================================

create table public.invoices (
  id                  uuid primary key default gen_random_uuid(),
  invoice_number      text not null check (length(trim(invoice_number)) > 0),
  invoice_date        date not null default (now() at time zone 'Asia/Kolkata')::date,
  status              public.invoice_status not null default 'draft',
  party_id            uuid references public.parties (id) on delete set null,
  -- party snapshot as printed on the invoice
  party_name          text not null,
  party_address       text,
  party_gstin         text,
  party_state         text,
  party_state_code    text,
  vendor_code         text,               -- customer's vendor code for us (printed on invoice)
  place_of_supply     text,
  tax_type            text not null default 'intra'
                      check (tax_type in ('intra', 'inter', 'rcm', 'exempt')),
  taxable_value       numeric(14,2) not null default 0,
  cgst_rate           numeric(5,2) not null default 0,
  cgst_amount         numeric(14,2) not null default 0,
  sgst_rate           numeric(5,2) not null default 0,
  sgst_amount         numeric(14,2) not null default 0,
  igst_rate           numeric(5,2) not null default 0,
  igst_amount         numeric(14,2) not null default 0,
  round_off           numeric(8,2) not null default 0,
  grand_total         numeric(14,2) not null default 0,
  amount_in_words     text,
  amount_paid         numeric(14,2) not null default 0,
  payment_terms       text,
  due_date            date,
  notes               text,
  company_snapshot    jsonb,
  cancelled_at        timestamptz,
  cancel_reason       text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  created_by          uuid,
  updated_by          uuid,
  constraint invoices_cancel_reason check (status <> 'cancelled' or cancel_reason is not null)
);
create unique index invoices_number_unique on public.invoices (upper(trim(invoice_number)));
create index invoices_party_idx on public.invoices (party_id, invoice_date desc);
create index invoices_date_idx on public.invoices (invoice_date desc);
create trigger invoices_stamp before insert or update on public.invoices
  for each row execute function public.tg_stamp();

-- Invoice lines. A line may reference an LR (lr_id) or be a free line
-- (e.g. "MATERIAL SIFT" job with no LR, as in existing invoice no. 383).
create table public.invoice_lrs (
  id              uuid primary key default gen_random_uuid(),
  invoice_id      uuid not null references public.invoices (id) on delete cascade,
  line_no         smallint not null,
  lr_id           uuid references public.lrs (id) on delete restrict,
  lr_number       text,
  lr_date         date,
  vehicle_number  text,
  from_station    text,
  to_station      text,
  description     text,
  hsn_sac         text,
  charged_weight  numeric(14,3),
  weight_unit     public.weight_unit,
  rate            numeric(14,2),
  amount          numeric(14,2) not null default 0,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid,
  updated_by      uuid,
  unique (invoice_id, line_no)
);
-- *** Prevents billing the same LR twice on live invoices ***
create unique index invoice_lrs_lr_once on public.invoice_lrs (lr_id) where lr_id is not null and is_active;
create index invoice_lrs_invoice_idx on public.invoice_lrs (invoice_id);
create trigger invoice_lrs_stamp before insert or update on public.invoice_lrs
  for each row execute function public.tg_stamp();

create or replace function public.tg_invoice_lrs_check()
returns trigger
language plpgsql
as $$
declare
  v_status public.lr_status;
begin
  if new.lr_id is not null and new.is_active then
    select status into v_status from public.lrs where id = new.lr_id;
    if v_status = 'cancelled' then
      raise exception 'Cannot bill a cancelled LR';
    end if;
  end if;
  return new;
end;
$$;
create trigger invoice_lrs_check before insert or update on public.invoice_lrs
  for each row execute function public.tg_invoice_lrs_check();

-- Cancelling an invoice releases its LRs so they can be billed again.
create or replace function public.tg_invoices_cancel()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    new.cancelled_at := now();
    update public.invoice_lrs set is_active = false where invoice_id = new.id;
  elsif new.status <> 'cancelled' and old.status = 'cancelled' then
    raise exception 'A cancelled invoice cannot be re-opened. Create a new invoice.';
  end if;
  return new;
end;
$$;
create trigger invoices_cancel before update on public.invoices
  for each row execute function public.tg_invoices_cancel();

-- ---------- Payments received against invoices / parties --------------
create table public.payments (
  id              uuid primary key default gen_random_uuid(),
  receipt_number  text,
  payment_date    date not null default (now() at time zone 'Asia/Kolkata')::date,
  party_id        uuid references public.parties (id) on delete set null,
  invoice_id      uuid references public.invoices (id) on delete restrict,
  lr_id           uuid references public.lrs (id) on delete set null,
  amount          numeric(14,2) not null check (amount > 0),
  tds_amount      numeric(14,2) not null default 0 check (tds_amount >= 0),
  mode            text not null default 'Bank Transfer',
  reference_no    text,
  notes           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid,
  updated_by      uuid
);
create index payments_party_idx on public.payments (party_id, payment_date desc);
create index payments_invoice_idx on public.payments (invoice_id);
create trigger payments_stamp before insert or update on public.payments
  for each row execute function public.tg_stamp();

-- Keep invoices.amount_paid in sync with payments (amount + TDS settle the bill)
create or replace function public.tg_payments_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids uuid[];
begin
  v_ids := array_remove(array[
    case when tg_op <> 'INSERT' then old.invoice_id end,
    case when tg_op <> 'DELETE' then new.invoice_id end], null);
  update public.invoices i
     set amount_paid = coalesce((select sum(p.amount + p.tds_amount) from public.payments p where p.invoice_id = i.id), 0)
   where i.id = any (v_ids);
  return null;
end;
$$;
create trigger payments_sync after insert or update or delete on public.payments
  for each row execute function public.tg_payments_sync();

-- ---------- Expenses (diesel, toll, driver advance, repairs ...) ------
create table public.expenses (
  id            uuid primary key default gen_random_uuid(),
  expense_date  date not null default (now() at time zone 'Asia/Kolkata')::date,
  category      text not null,
  amount        numeric(14,2) not null check (amount > 0),
  vehicle_id    uuid references public.vehicles (id) on delete set null,
  driver_id     uuid references public.drivers (id) on delete set null,
  trip_id       uuid references public.trips (id) on delete set null,
  lr_id         uuid references public.lrs (id) on delete set null,
  vendor_id     uuid references public.vendors (id) on delete set null,
  payment_mode  text,
  reference_no  text,
  notes         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  created_by    uuid,
  updated_by    uuid
);
create index expenses_date_idx on public.expenses (expense_date desc);
create index expenses_vehicle_idx on public.expenses (vehicle_id);
create trigger expenses_stamp before insert or update on public.expenses
  for each row execute function public.tg_stamp();

-- >>>>>>>>>> 20261113000005_security.sql
-- =====================================================================
-- SSCR TMS  |  Migration 5: audit triggers, Row Level Security,
--              storage buckets, dashboard / activity RPCs
--
-- Roles
--   admin       everything, incl. delete, users, settings, audit log
--   operations  LRs, parties, vehicles, drivers, materials, trips
--   accounts    invoices, payments, expenses, financial reports
--               (+ can maintain parties for billing details)
--   viewer      read-only (no finance tables)
-- =====================================================================

-- ---------- Audit triggers on all business tables --------------------
do $$
declare t text;
begin
  foreach t in array array[
    'profiles','company_settings','document_sequences','parties','party_addresses',
    'vehicles','drivers','vendors','destinations','materials','trips','lrs',
    'lr_materials','lr_documents','lr_signatures','invoices','invoice_lrs',
    'payments','expenses']
  loop
    execute format('create trigger %I after insert or update or delete on public.%I
                    for each row execute function public.tg_audit()', t || '_audit', t);
  end loop;
end $$;

-- ---------- Guard: never lose the last admin --------------------------
create or replace function public.tg_profiles_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.role = 'admin' and old.is_active
     and (new.role <> 'admin' or not new.is_active)
     and (select count(*) from public.profiles where role = 'admin' and is_active) <= 1 then
    raise exception 'At least one active admin is required';
  end if;
  return new;
end;
$$;
create trigger profiles_guard before update on public.profiles
  for each row execute function public.tg_profiles_guard();

-- ---------- Enable RLS everywhere ------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'profiles','company_settings','document_sequences','audit_logs','parties','party_addresses',
    'vehicles','drivers','vendors','destinations','materials','trips','lrs',
    'lr_materials','lr_documents','lr_signatures','invoices','invoice_lrs',
    'payments','expenses']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
  end loop;
end $$;

-- profiles
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.has_role('admin'));
create policy profiles_update on public.profiles for update to authenticated
  using (public.has_role('admin')) with check (public.has_role('admin'));

-- settings & sequences: everyone signed-in reads, admin writes
create policy settings_select on public.company_settings for select to authenticated
  using (public.is_active_user());
create policy settings_update on public.company_settings for update to authenticated
  using (public.has_role('admin')) with check (public.has_role('admin'));

create policy sequences_select on public.document_sequences for select to authenticated
  using (public.is_active_user());
create policy sequences_update on public.document_sequences for update to authenticated
  using (public.has_role('admin')) with check (public.has_role('admin'));

-- audit log: admin only (writes happen through the security-definer trigger)
create policy audit_select on public.audit_logs for select to authenticated
  using (public.has_role('admin'));

-- Helper to declare standard read / write / delete policies
create or replace function public._std_policies(p_table text, p_read text, p_write text)
returns void
language plpgsql
as $$
begin
  execute format('create policy %I on public.%I for select to authenticated using (%s)',
                 p_table || '_select', p_table, p_read);
  execute format('create policy %I on public.%I for insert to authenticated with check (%s)',
                 p_table || '_insert', p_table, p_write);
  execute format('create policy %I on public.%I for update to authenticated using (%s) with check (%s)',
                 p_table || '_update', p_table, p_write, p_write);
  execute format('create policy %I on public.%I for delete to authenticated using (public.has_role(''admin''))',
                 p_table || '_delete', p_table);
end;
$$;

-- Master data: all active users read
select public._std_policies('parties',         'public.is_active_user()', 'public.has_role(''admin'',''operations'',''accounts'')');
select public._std_policies('party_addresses', 'public.is_active_user()', 'public.has_role(''admin'',''operations'',''accounts'')');
select public._std_policies('vehicles',        'public.is_active_user()', 'public.has_role(''admin'',''operations'')');
select public._std_policies('drivers',         'public.is_active_user()', 'public.has_role(''admin'',''operations'')');
select public._std_policies('destinations',    'public.is_active_user()', 'public.has_role(''admin'',''operations'')');
select public._std_policies('materials',       'public.is_active_user()', 'public.has_role(''admin'',''operations'')');
select public._std_policies('vendors',         'public.is_active_user()', 'public.has_role(''admin'',''operations'',''accounts'')');
-- Operations
select public._std_policies('trips',           'public.is_active_user()', 'public.has_role(''admin'',''operations'')');
-- Accounts need to read LRs to bill them and to update payment status
select public._std_policies('lrs',             'public.is_active_user()', 'public.has_role(''admin'',''operations'',''accounts'')');
select public._std_policies('lr_materials',    'public.is_active_user()', 'public.has_role(''admin'',''operations'')');
select public._std_policies('lr_documents',    'public.is_active_user()', 'public.has_role(''admin'',''operations'')');
select public._std_policies('lr_signatures',   'public.is_active_user()', 'public.has_role(''admin'',''operations'')');
-- Finance: hidden from operations & viewer
select public._std_policies('invoices',    'public.has_role(''admin'',''accounts'')', 'public.has_role(''admin'',''accounts'')');
select public._std_policies('invoice_lrs', 'public.has_role(''admin'',''accounts'')', 'public.has_role(''admin'',''accounts'')');
select public._std_policies('payments',    'public.has_role(''admin'',''accounts'')', 'public.has_role(''admin'',''accounts'')');
select public._std_policies('expenses',    'public.has_role(''admin'',''accounts'')', 'public.has_role(''admin'',''accounts'')');

drop function public._std_policies(text, text, text);

-- ---------- LR billing status (visible to everyone, reveals no amounts) --
create or replace function public.lr_billing_info(p_lr_ids uuid[])
returns table (lr_id uuid, invoice_number text, invoice_date date)
language sql
stable
security definer
set search_path = public
as $$
  select il.lr_id, i.invoice_number, i.invoice_date
  from public.invoice_lrs il
  join public.invoices i on i.id = il.invoice_id
  where il.is_active and il.lr_id = any (p_lr_ids) and public.is_active_user();
$$;

create or replace function public.billed_lr_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select lr_id from public.invoice_lrs
  where is_active and lr_id is not null and public.is_active_user();
$$;

-- ---------- Dashboard figures (RLS applies: security invoker) ----------
create or replace function public.dashboard_stats(p_from date default null, p_to date default null)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_from date := coalesce(p_from, date_trunc('month', v_today)::date);
  v_to   date := coalesce(p_to, v_today);
  v_fin  boolean := public.has_role('admin', 'accounts');
  r jsonb;
begin
  select jsonb_build_object(
    'total_lr',      (select count(*) from lrs where status <> 'cancelled'),
    'today_lr',      (select count(*) from lrs where status <> 'cancelled' and lr_date = v_today),
    'period_lr',     (select count(*) from lrs where status <> 'cancelled' and lr_date between v_from and v_to),
    'cancelled_lr',  (select count(*) from lrs where status = 'cancelled'),
    'total_vehicles',(select count(*) from vehicles where is_active),
    'total_parties', (select count(*) from parties where is_active),
    'total_drivers', (select count(*) from drivers where is_active),
    'pending_billing', (select count(*) from lrs l
                        where l.status = 'final'
                          and l.id not in (select b from public.billed_lr_ids() b)),
    'period_from', v_from,
    'period_to', v_to,
    'finance_visible', v_fin
  ) into r;

  if v_fin then
    r := r || jsonb_build_object(
      'total_invoices',   (select count(*) from invoices where status <> 'cancelled'),
      'period_billing',   (select coalesce(sum(grand_total), 0) from invoices
                           where status <> 'cancelled' and invoice_date between v_from and v_to),
      'total_outstanding',(select coalesce(sum(grand_total - amount_paid), 0) from invoices
                           where status = 'issued'),
      'pending_payments', (select count(*) from invoices
                           where status = 'issued' and grand_total - amount_paid > 0.009),
      'period_received',  (select coalesce(sum(amount + tds_amount), 0) from payments
                           where payment_date between v_from and v_to)
    );
  end if;
  return r;
end;
$$;

-- ---------- Recent activity feed (safe summary of audit log) ------------
create or replace function public.recent_activity(p_limit int default 15)
returns table (id bigint, table_name text, action text, label text, changed_at timestamptz, changed_by_name text)
language sql
stable
security definer
set search_path = public
as $$
  select a.id, a.table_name, a.action,
         coalesce(d ->> 'lr_number', d ->> 'invoice_number', d ->> 'vehicle_number',
                  d ->> 'name', d ->> 'description', d ->> 'company_name', d ->> 'receipt_number', '') as label,
         a.changed_at,
         p.full_name
  from public.audit_logs a
  cross join lateral (select coalesce(a.new_data, a.old_data) as d) x
  left join public.profiles p on p.id = a.changed_by
  where public.is_active_user()
    and a.table_name in ('parties','vehicles','drivers','materials','destinations','lrs','trips',
                         'invoices','payments','expenses','company_settings')
    and (a.table_name not in ('invoices','payments','expenses') or public.has_role('admin','accounts'))
  order by a.changed_at desc
  limit least(greatest(p_limit, 1), 100);
$$;

-- ---------- Party history: change log + LR usage ------------------------
create or replace function public.party_history(p_party_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case when not public.is_active_user() then null else jsonb_build_object(
    'lr_count', (select count(*) from lrs where consignor_id = p_party_id or consignee_id = p_party_id or billing_party_id = p_party_id),
    'as_consignor', (select count(*) from lrs where consignor_id = p_party_id),
    'as_consignee', (select count(*) from lrs where consignee_id = p_party_id),
    'last_lr_date', (select max(lr_date) from lrs where consignor_id = p_party_id or consignee_id = p_party_id),
    'changes', coalesce((
      select jsonb_agg(jsonb_build_object('action', a.action, 'fields', a.changed_fields,
                                          'at', a.changed_at, 'by', p.full_name) order by a.changed_at desc)
      from (select * from audit_logs where table_name = 'parties' and record_id = p_party_id::text
            order by changed_at desc limit 50) a
      left join profiles p on p.id = a.changed_by), '[]'::jsonb)
  ) end;
$$;

revoke execute on function public.take_document_number(text) from anon;
revoke execute on function public.dashboard_stats(date, date) from anon;
revoke execute on function public.recent_activity(int) from anon;
revoke execute on function public.party_history(uuid) from anon;
revoke execute on function public.lr_billing_info(uuid[]) from anon;
revoke execute on function public.billed_lr_ids() from anon;

-- ---------- Storage buckets ------------------------------------------
insert into storage.buckets (id, name, public) values
  ('branding',   'branding',   true),   -- logo / company stamp (shown on PDFs)
  ('signatures', 'signatures', false),
  ('lr-files',   'lr-files',   false),
  ('imports',    'imports',    false)
on conflict (id) do nothing;

create policy storage_read on storage.objects for select to authenticated
  using (bucket_id in ('branding', 'signatures', 'lr-files', 'imports') and public.is_active_user());

create policy storage_branding_write on storage.objects for insert to authenticated
  with check (bucket_id = 'branding' and public.has_role('admin'));
create policy storage_branding_update on storage.objects for update to authenticated
  using (bucket_id = 'branding' and public.has_role('admin'));
create policy storage_branding_delete on storage.objects for delete to authenticated
  using (bucket_id = 'branding' and public.has_role('admin'));

create policy storage_ops_write on storage.objects for insert to authenticated
  with check (bucket_id in ('signatures', 'lr-files') and public.has_role('admin', 'operations'));
create policy storage_ops_update on storage.objects for update to authenticated
  using (bucket_id in ('signatures', 'lr-files') and public.has_role('admin', 'operations'));
create policy storage_ops_delete on storage.objects for delete to authenticated
  using (bucket_id in ('signatures', 'lr-files') and public.has_role('admin'));

create policy storage_imports_write on storage.objects for insert to authenticated
  with check (bucket_id = 'imports' and public.has_role('admin'));

-- >>>>>>>>>> 20261114000006_owner_mode_and_modules.sql
-- =====================================================================
-- SSCR TMS  |  Migration 6
--   A. Single-owner mode: the database is reached ONLY through the
--      application server (which holds the credentials). Supabase's
--      public Data API roles (anon / authenticated) get no access at all.
--   B. Remaining modules: LR charges & billing lock, payment allocation,
--      credit / debit notes, vendor payables, expense categories, trips,
--      documents & files, alerts, backups, smarter document numbering.
-- Additive & safe to run on a database that already has migrations 1-5.
-- =====================================================================

-- ---------------------------------------------------------------------
-- A. Owner mode
-- ---------------------------------------------------------------------
-- Inside the server connection there is no Supabase JWT, so the
-- connection is the owner. Requests coming through PostgREST (anon /
-- authenticated JWT) never resolve to a role (and have no grants anyway).
create or replace function public.current_app_role()
returns public.app_role
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select role from public.profiles where id = auth.uid() and is_active),
    case
      when auth.uid() is null
       and coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') not in ('anon', 'authenticated')
       and coalesce(current_setting('request.jwt.claim.role', true), '') not in ('anon', 'authenticated')
      then 'admin'::public.app_role
    end);
$$;

-- Owner (table owner) is not subject to RLS once FORCE is removed.
-- RLS stays ENABLED with no anon policies => Data API sees nothing.
do $$
declare t record;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind = 'r' and c.relforcerowsecurity
  loop
    execute format('alter table public.%I no force row level security', t.relname);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- B1. Document numbering
-- ---------------------------------------------------------------------
alter table public.document_sequences drop constraint if exists document_sequences_doc_type_check;
alter table public.document_sequences add constraint document_sequences_doc_type_check
  check (doc_type in ('lr', 'invoice', 'trip', 'payment', 'credit_note', 'debit_note', 'vendor_payment'));
insert into public.document_sequences (doc_type, mode, prefix, next_number) values
  ('credit_note', 'auto', 'CN-', 1),
  ('debit_note', 'auto', 'DN-', 1),
  ('vendor_payment', 'auto', 'VP-', 1)
on conflict (doc_type) do nothing;

-- ---------------------------------------------------------------------
-- B2. Masters: extra fields
-- ---------------------------------------------------------------------
alter table public.parties
  add column if not exists opening_balance numeric(14,2) not null default 0,   -- + receivable (Dr) / - advance (Cr)
  add column if not exists opening_balance_date date;

alter table public.vehicles
  add column if not exists puc_number text,
  add column if not exists puc_expiry date;

alter table public.destinations
  add column if not exists state_code text check (state_code is null or state_code ~ '^[0-9]{2}$'),
  add column if not exists address text;

alter table public.materials
  add column if not exists description text;

alter table public.vendors
  add column if not exists opening_balance numeric(14,2) not null default 0,   -- + we owe the vendor
  add column if not exists opening_balance_date date,
  add column if not exists pan text,
  add column if not exists state text,
  add column if not exists contact_person text,
  add column if not exists email text;

create table if not exists public.expense_categories (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(trim(name)) > 0),
  applies_to  text not null default 'any' check (applies_to in ('any', 'vehicle', 'trip', 'office')),
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  created_by  uuid,
  updated_by  uuid
);
create unique index if not exists expense_categories_name_unique on public.expense_categories (lower(name));
drop trigger if exists expense_categories_stamp on public.expense_categories;
create trigger expense_categories_stamp before insert or update on public.expense_categories
  for each row execute function public.tg_stamp();
-- Starting categories (configuration, editable in Settings; not business data)
insert into public.expense_categories (name, applies_to) values
  ('Diesel', 'trip'), ('Toll', 'trip'), ('Loading', 'trip'), ('Unloading', 'trip'),
  ('Driver Bhatta / Advance', 'trip'), ('Vehicle Hire', 'trip'), ('Repair & Maintenance', 'vehicle'),
  ('Tyres', 'vehicle'), ('Vehicle Insurance', 'vehicle'), ('Permit / Tax / Fitness', 'vehicle'),
  ('Salary', 'office'), ('Office Expenses', 'office'), ('Other', 'any')
on conflict do nothing;

-- ---------------------------------------------------------------------
-- B3. LR: charges, billing party, references, station links, billing lock
-- ---------------------------------------------------------------------
alter table public.lrs
  add column if not exists from_station_id uuid references public.destinations (id) on delete set null,
  add column if not exists to_station_id   uuid references public.destinations (id) on delete set null,
  add column if not exists billing_party_type text not null default 'consignor'
      check (billing_party_type in ('consignor', 'consignee', 'other')),
  add column if not exists billing_party_address text,
  add column if not exists billing_party_gstin text,
  add column if not exists billing_party_state text,
  add column if not exists billing_party_state_code text,
  add column if not exists reference_no text,
  add column if not exists loading_charges   numeric(14,2) check (loading_charges is null or loading_charges >= 0),
  add column if not exists unloading_charges numeric(14,2) check (unloading_charges is null or unloading_charges >= 0),
  add column if not exists other_charges     numeric(14,2) check (other_charges is null or other_charges >= 0),
  add column if not exists other_charges_desc text,
  add column if not exists total_amount      numeric(14,2),
  add column if not exists finalized_at timestamptz;

create index if not exists lrs_trip_idx on public.lrs (trip_id);
create index if not exists lrs_from_to_idx on public.lrs (loading_station, delivery_station);

-- Totals are always computed by the database: total = freight + loading + unloading + other,
-- balance = total - advance. Status rules: final can't go back to draft.
create or replace function public.tg_lrs_amounts()
returns trigger
language plpgsql
as $$
begin
  if coalesce(new.freight_amount, new.loading_charges, new.unloading_charges, new.other_charges) is null then
    new.total_amount := null;
    new.balance_amount := case when new.advance_amount is null then null else -new.advance_amount end;
  else
    new.total_amount := coalesce(new.freight_amount, 0) + coalesce(new.loading_charges, 0)
                      + coalesce(new.unloading_charges, 0) + coalesce(new.other_charges, 0);
    new.balance_amount := new.total_amount - coalesce(new.advance_amount, 0);
  end if;
  if tg_op = 'UPDATE' and old.status = 'final' and new.status = 'draft' then
    raise exception 'A finalised LR cannot be turned back into a draft';
  end if;
  if new.status = 'final' and (tg_op = 'INSERT' or old.status <> 'final') then
    new.finalized_at := now();
  end if;
  return new;
end;
$$;
drop trigger if exists lrs_amounts on public.lrs;
create trigger lrs_amounts before insert or update on public.lrs
  for each row execute function public.tg_lrs_amounts();

-- A billed LR cannot change its billing-relevant data or be cancelled
-- until the invoice is cancelled.
create or replace function public.tg_lrs_billed_lock()
returns trigger
language plpgsql
as $$
begin
  if exists (select 1 from public.invoice_lrs where lr_id = old.id and is_active) then
    if (new.status, new.lr_number, new.charged_weight, new.charged_weight_unit, new.freight_amount,
        new.loading_charges, new.unloading_charges, new.other_charges, new.billing_party_id, new.rate_per_mt)
       is distinct from
       (old.status, old.lr_number, old.charged_weight, old.charged_weight_unit, old.freight_amount,
        old.loading_charges, old.unloading_charges, old.other_charges, old.billing_party_id, old.rate_per_mt) then
      raise exception 'LR % is already billed. Cancel its invoice first to change freight, weight, billing party or status.', old.lr_number;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists lrs_billed_lock on public.lrs;
create trigger lrs_billed_lock before update on public.lrs
  for each row execute function public.tg_lrs_billed_lock();

create or replace function public.tg_lrs_no_delete_billed()
returns trigger
language plpgsql
as $$
begin
  if exists (select 1 from public.invoice_lrs where lr_id = old.id) then
    raise exception 'LR % appears on an invoice and cannot be deleted. Cancel it instead.', old.lr_number;
  end if;
  return old;
end;
$$;
drop trigger if exists lrs_no_delete_billed on public.lrs;
create trigger lrs_no_delete_billed before delete on public.lrs
  for each row execute function public.tg_lrs_no_delete_billed();

-- Only final (not draft, not cancelled) LRs can be billed
create or replace function public.tg_invoice_lrs_check()
returns trigger
language plpgsql
as $$
declare
  v_status public.lr_status;
begin
  if new.lr_id is not null and new.is_active then
    select status into v_status from public.lrs where id = new.lr_id;
    if v_status = 'cancelled' then
      raise exception 'Cannot bill a cancelled LR';
    elsif v_status = 'draft' then
      raise exception 'Cannot bill a draft LR. Finalise it first.';
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- B4. Invoices: line charge breakdown, notes totals, cancel rules
-- ---------------------------------------------------------------------
alter table public.invoice_lrs
  add column if not exists freight_amount    numeric(14,2) not null default 0,
  add column if not exists loading_charges   numeric(14,2) not null default 0,
  add column if not exists unloading_charges numeric(14,2) not null default 0,
  add column if not exists other_charges     numeric(14,2) not null default 0,
  add column if not exists material          text;

alter table public.invoices
  add column if not exists credit_total numeric(14,2) not null default 0,
  add column if not exists debit_total  numeric(14,2) not null default 0;

create or replace function public.tg_invoices_cancel()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    if exists (select 1 from public.payment_allocations a join public.payments p on p.id = a.payment_id
               where a.invoice_id = new.id and p.status = 'active') then
      raise exception 'Invoice % has payments allocated. Cancel or re-allocate those payments first.', old.invoice_number;
    end if;
    if exists (select 1 from public.party_notes where invoice_id = new.id and status = 'active') then
      raise exception 'Invoice % has active credit/debit notes. Cancel them first.', old.invoice_number;
    end if;
    new.cancelled_at := now();
    update public.invoice_lrs set is_active = false where invoice_id = new.id;
  elsif new.status <> 'cancelled' and old.status = 'cancelled' then
    raise exception 'A cancelled invoice cannot be re-opened. Create a new invoice.';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- B5. Credit / debit notes
-- ---------------------------------------------------------------------
create table if not exists public.party_notes (
  id             uuid primary key default gen_random_uuid(),
  note_type      text not null check (note_type in ('credit', 'debit')),
  note_number    text not null check (length(trim(note_number)) > 0),
  note_date      date not null default (now() at time zone 'Asia/Kolkata')::date,
  party_id       uuid not null references public.parties (id) on delete restrict,
  party_name     text not null,
  invoice_id     uuid references public.invoices (id) on delete restrict,
  reason         text not null,
  taxable_value  numeric(14,2) not null default 0 check (taxable_value >= 0),
  cgst_amount    numeric(14,2) not null default 0,
  sgst_amount    numeric(14,2) not null default 0,
  igst_amount    numeric(14,2) not null default 0,
  total          numeric(14,2) not null check (total > 0),
  status         text not null default 'active' check (status in ('active', 'cancelled')),
  cancel_reason  text,
  cancelled_at   timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  created_by     uuid,
  updated_by     uuid,
  constraint party_notes_cancel_reason check (status <> 'cancelled' or cancel_reason is not null)
);
create unique index if not exists party_notes_number_unique on public.party_notes (note_type, upper(trim(note_number)));
create index if not exists party_notes_party_idx on public.party_notes (party_id, note_date);
drop trigger if exists party_notes_stamp on public.party_notes;
create trigger party_notes_stamp before insert or update on public.party_notes
  for each row execute function public.tg_stamp();

-- ---------------------------------------------------------------------
-- B6. Payments: status, allocations to many invoices, advance receipts
-- ---------------------------------------------------------------------
alter table public.payments
  add column if not exists party_name    text,
  add column if not exists status        text not null default 'active',
  add column if not exists cancel_reason text,
  add column if not exists cancelled_at  timestamptz;
alter table public.payments drop constraint if exists payments_status_check;
alter table public.payments add constraint payments_status_check check (status in ('active', 'cancelled'));
alter table public.payments drop constraint if exists payments_cancel_reason;
alter table public.payments add constraint payments_cancel_reason check (status <> 'cancelled' or cancel_reason is not null);

create unique index if not exists payments_receipt_unique on public.payments (upper(receipt_number)) where receipt_number is not null;
-- Same cheque / UTR / UPI reference cannot be recorded twice for a party
create unique index if not exists payments_reference_unique on public.payments (party_id, upper(trim(reference_no)))
  where reference_no is not null and trim(reference_no) <> '' and status = 'active';

create table if not exists public.payment_allocations (
  id          uuid primary key default gen_random_uuid(),
  payment_id  uuid not null references public.payments (id) on delete cascade,
  invoice_id  uuid not null references public.invoices (id) on delete restrict,
  amount      numeric(14,2) not null check (amount > 0),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  created_by  uuid,
  updated_by  uuid,
  unique (payment_id, invoice_id)
);
create index if not exists payment_allocations_invoice_idx on public.payment_allocations (invoice_id);
drop trigger if exists payment_allocations_stamp on public.payment_allocations;
create trigger payment_allocations_stamp before insert or update on public.payment_allocations
  for each row execute function public.tg_stamp();

-- Carry over any payment recorded against a single invoice (migration 4 style)
insert into public.payment_allocations (payment_id, invoice_id, amount)
select p.id, p.invoice_id, p.amount + p.tds_amount from public.payments p
where p.invoice_id is not null
  and not exists (select 1 from public.payment_allocations a where a.payment_id = p.id);

drop trigger if exists payments_sync on public.payments;

create or replace function public.recompute_invoices(p_ids uuid[])
returns void
language sql
security definer
set search_path = public
as $$
  update public.invoices i set
    amount_paid  = coalesce((select sum(a.amount) from public.payment_allocations a
                             join public.payments p on p.id = a.payment_id
                             where a.invoice_id = i.id and p.status = 'active'), 0),
    credit_total = coalesce((select sum(n.total) from public.party_notes n
                             where n.invoice_id = i.id and n.note_type = 'credit' and n.status = 'active'), 0),
    debit_total  = coalesce((select sum(n.total) from public.party_notes n
                             where n.invoice_id = i.id and n.note_type = 'debit' and n.status = 'active'), 0)
  where i.id = any (p_ids);
$$;

-- Guard against over-allocation and keep invoice totals in sync
create or replace function public.tg_allocations_after()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inv uuid[];
  r record;
begin
  v_inv := array_remove(array[
    case when tg_op <> 'INSERT' then old.invoice_id end,
    case when tg_op <> 'DELETE' then new.invoice_id end], null);
  perform public.recompute_invoices(v_inv);

  if tg_op <> 'DELETE' then
    select p.amount + p.tds_amount as cap, coalesce(sum(a.amount), 0) as used into r
    from public.payments p left join public.payment_allocations a on a.payment_id = p.id
    where p.id = new.payment_id group by p.id;
    if r.used > r.cap + 0.005 then
      raise exception 'Allocated amount (%) exceeds the payment amount (%)', r.used, r.cap;
    end if;
    select i.invoice_number, i.status, i.grand_total + i.debit_total - i.credit_total as net, i.amount_paid into r
    from public.invoices i where i.id = new.invoice_id;
    if r.status = 'cancelled' then
      raise exception 'Cannot allocate a payment to cancelled invoice %', r.invoice_number;
    end if;
    if r.amount_paid > r.net + 0.005 then
      raise exception 'Invoice % would be over-paid (net % , paid %)', r.invoice_number, r.net, r.amount_paid;
    end if;
  end if;
  return null;
end;
$$;
drop trigger if exists payment_allocations_after on public.payment_allocations;
create trigger payment_allocations_after after insert or update or delete on public.payment_allocations
  for each row execute function public.tg_allocations_after();

create or replace function public.tg_payments_after()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and (new.status is distinct from old.status or new.amount <> old.amount or new.tds_amount <> old.tds_amount) then
    if new.status = 'active' and exists (
      select 1 from public.payment_allocations a where a.payment_id = new.id
      group by a.payment_id having sum(a.amount) > new.amount + new.tds_amount + 0.005) then
      raise exception 'Payment amount is less than what is already allocated to invoices';
    end if;
    perform public.recompute_invoices(array(select invoice_id from public.payment_allocations where payment_id = new.id));
  end if;
  if tg_op = 'UPDATE' and old.status = 'cancelled' and new.status = 'active' then
    raise exception 'A cancelled receipt cannot be re-activated. Record a new receipt.';
  end if;
  if tg_op = 'UPDATE' and new.status = 'cancelled' and old.status <> 'cancelled' then
    update public.payments set cancelled_at = now() where id = new.id and cancelled_at is null;
  end if;
  return null;
end;
$$;
drop trigger if exists payments_after on public.payments;
create trigger payments_after after update on public.payments
  for each row execute function public.tg_payments_after();

create or replace function public.tg_party_notes_after()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
begin
  perform public.recompute_invoices(array_remove(array[
    case when tg_op <> 'INSERT' then old.invoice_id end,
    case when tg_op <> 'DELETE' then new.invoice_id end], null));
  if tg_op <> 'DELETE' and new.invoice_id is not null and new.status = 'active' then
    select invoice_number, status, grand_total + debit_total - credit_total as net, amount_paid into r
    from public.invoices where id = new.invoice_id;
    if r.status = 'cancelled' then
      raise exception 'Cannot add a note to cancelled invoice %', r.invoice_number;
    end if;
    if r.net < r.amount_paid - 0.005 or r.net < -0.005 then
      raise exception 'Credit note is larger than the remaining value of invoice %', r.invoice_number;
    end if;
  end if;
  return null;
end;
$$;
drop trigger if exists party_notes_after on public.party_notes;
create trigger party_notes_after after insert or update or delete on public.party_notes
  for each row execute function public.tg_party_notes_after();

-- ---------------------------------------------------------------------
-- B7. Expenses (single source of every cost) + vendor payables
--   payment_type = 'paid'   -> paid on the spot (cash / bank / UPI)
--   payment_type = 'credit' -> vendor bill, payable to the vendor
-- Vendor payments only SETTLE credit expenses; they are never counted
-- as an expense again.
-- ---------------------------------------------------------------------
alter table public.expenses
  add column if not exists category_id   uuid references public.expense_categories (id) on delete set null,
  add column if not exists payment_type  text not null default 'paid',
  add column if not exists bill_no       text,
  add column if not exists due_date      date;
alter table public.expenses drop constraint if exists expenses_payment_type_check;
alter table public.expenses add constraint expenses_payment_type_check check (payment_type in ('paid', 'credit'));
alter table public.expenses drop constraint if exists expenses_credit_vendor;
alter table public.expenses add constraint expenses_credit_vendor check (payment_type <> 'credit' or vendor_id is not null);
create index if not exists expenses_trip_idx on public.expenses (trip_id);
create index if not exists expenses_vendor_idx on public.expenses (vendor_id);
create index if not exists expenses_category_idx on public.expenses (category_id);

create table if not exists public.vendor_payments (
  id              uuid primary key default gen_random_uuid(),
  payment_number  text,
  payment_date    date not null default (now() at time zone 'Asia/Kolkata')::date,
  vendor_id       uuid not null references public.vendors (id) on delete restrict,
  amount          numeric(14,2) not null check (amount > 0),
  mode            text not null default 'Bank Transfer',
  reference_no    text,
  notes           text,
  status          text not null default 'active' check (status in ('active', 'cancelled')),
  cancel_reason   text,
  cancelled_at    timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid,
  updated_by      uuid,
  constraint vendor_payments_cancel_reason check (status <> 'cancelled' or cancel_reason is not null)
);
create unique index if not exists vendor_payments_number_unique on public.vendor_payments (upper(payment_number)) where payment_number is not null;
create unique index if not exists vendor_payments_reference_unique on public.vendor_payments (vendor_id, upper(trim(reference_no)))
  where reference_no is not null and trim(reference_no) <> '' and status = 'active';
create index if not exists vendor_payments_vendor_idx on public.vendor_payments (vendor_id, payment_date);
drop trigger if exists vendor_payments_stamp on public.vendor_payments;
create trigger vendor_payments_stamp before insert or update on public.vendor_payments
  for each row execute function public.tg_stamp();

create table if not exists public.vendor_payment_allocations (
  id                 uuid primary key default gen_random_uuid(),
  vendor_payment_id  uuid not null references public.vendor_payments (id) on delete cascade,
  expense_id         uuid not null references public.expenses (id) on delete restrict,
  amount             numeric(14,2) not null check (amount > 0),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  created_by         uuid,
  updated_by         uuid,
  unique (vendor_payment_id, expense_id)
);
create index if not exists vendor_payment_allocations_expense_idx on public.vendor_payment_allocations (expense_id);
drop trigger if exists vendor_payment_allocations_stamp on public.vendor_payment_allocations;
create trigger vendor_payment_allocations_stamp before insert or update on public.vendor_payment_allocations
  for each row execute function public.tg_stamp();

create or replace function public.tg_vendor_alloc_after()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare r record;
begin
  if tg_op = 'DELETE' then return null; end if;
  select vp.amount as cap, coalesce(sum(a.amount), 0) as used into r
  from public.vendor_payments vp left join public.vendor_payment_allocations a on a.vendor_payment_id = vp.id
  where vp.id = new.vendor_payment_id group by vp.id;
  if r.used > r.cap + 0.005 then
    raise exception 'Allocated amount (%) exceeds the vendor payment (%)', r.used, r.cap;
  end if;
  select e.amount, e.payment_type, e.vendor_id,
         coalesce((select sum(a.amount) from public.vendor_payment_allocations a
                   join public.vendor_payments vp on vp.id = a.vendor_payment_id
                   where a.expense_id = e.id and vp.status = 'active'), 0) as paid,
         (select vendor_id from public.vendor_payments where id = new.vendor_payment_id) as pay_vendor
    into r from public.expenses e where e.id = new.expense_id;
  if r.payment_type <> 'credit' then
    raise exception 'Only vendor bills (credit expenses) can be settled by a vendor payment';
  end if;
  if r.vendor_id <> r.pay_vendor then
    raise exception 'The bill belongs to a different vendor';
  end if;
  if r.paid > r.amount + 0.005 then
    raise exception 'Vendor bill would be over-paid (bill %, paid %)', r.amount, r.paid;
  end if;
  return null;
end;
$$;
drop trigger if exists vendor_payment_allocations_after on public.vendor_payment_allocations;
create trigger vendor_payment_allocations_after after insert or update on public.vendor_payment_allocations
  for each row execute function public.tg_vendor_alloc_after();

create or replace function public.tg_expenses_guard()
returns trigger
language plpgsql
as $$
declare v_paid numeric;
begin
  select coalesce(sum(a.amount), 0) into v_paid from public.vendor_payment_allocations a
    join public.vendor_payments vp on vp.id = a.vendor_payment_id
   where a.expense_id = old.id and vp.status = 'active';
  if tg_op = 'DELETE' then
    if exists (select 1 from public.vendor_payment_allocations where expense_id = old.id) then
      raise exception 'This vendor bill has payments recorded against it and cannot be deleted';
    end if;
    return old;
  end if;
  if v_paid > 0 and (new.amount < v_paid - 0.005 or new.payment_type <> 'credit' or new.vendor_id is distinct from old.vendor_id) then
    raise exception 'This vendor bill already has payments of %; amount/vendor/type cannot be changed below that', v_paid;
  end if;
  return new;
end;
$$;
drop trigger if exists expenses_guard on public.expenses;
create trigger expenses_guard before update or delete on public.expenses
  for each row execute function public.tg_expenses_guard();

-- ---------------------------------------------------------------------
-- B8. Trips
-- ---------------------------------------------------------------------
alter table public.trips drop constraint if exists trips_status_check;
update public.trips set status = case status when 'open' then 'planned' when 'closed' then 'completed' else status end;
alter table public.trips alter column status set default 'planned';
alter table public.trips add constraint trips_status_check check (status in ('planned', 'in_transit', 'completed', 'cancelled'));
alter table public.trips
  add column if not exists driver_name text,
  add column if not exists start_km numeric(10,1),
  add column if not exists end_km numeric(10,1);
create index if not exists trips_vehicle_idx on public.trips (vehicle_id, start_date);

create or replace function public.tg_trips_normalize()
returns trigger
language plpgsql
as $$
begin
  new.vehicle_number := public.normalize_vehicle_no(new.vehicle_number);
  if new.vehicle_number is not null and new.vehicle_id is null then
    select id into new.vehicle_id from public.vehicles where vehicle_number = new.vehicle_number;
  end if;
  if new.end_date is not null and new.start_date is not null and new.end_date < new.start_date then
    raise exception 'Trip end date is before start date';
  end if;
  return new;
end;
$$;
drop trigger if exists trips_normalize on public.trips;
create trigger trips_normalize before insert or update on public.trips
  for each row execute function public.tg_trips_normalize();

-- ---------------------------------------------------------------------
-- B9. Files & documents (stored inside the database => included in every
--     database backup automatically)
-- ---------------------------------------------------------------------
create table if not exists public.files (
  id          uuid primary key default gen_random_uuid(),
  file_name   text not null,
  mime_type   text not null,
  size_bytes  integer not null check (size_bytes > 0 and size_bytes <= 10485760),
  sha256      text not null,
  data        bytea not null,
  created_at  timestamptz not null default now()
);
create index if not exists files_sha_idx on public.files (sha256);

create table if not exists public.documents (
  id           uuid primary key default gen_random_uuid(),
  file_id      uuid not null references public.files (id) on delete restrict,
  category     text not null,
  title        text not null,
  doc_number   text,
  doc_date     date,
  expiry_date  date,
  party_id     uuid references public.parties (id) on delete set null,
  vehicle_id   uuid references public.vehicles (id) on delete set null,
  driver_id    uuid references public.drivers (id) on delete set null,
  vendor_id    uuid references public.vendors (id) on delete set null,
  lr_id        uuid references public.lrs (id) on delete set null,
  invoice_id   uuid references public.invoices (id) on delete set null,
  payment_id   uuid references public.payments (id) on delete set null,
  expense_id   uuid references public.expenses (id) on delete set null,
  trip_id      uuid references public.trips (id) on delete set null,
  notes        text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  created_by   uuid,
  updated_by   uuid
);
create index if not exists documents_links_idx on public.documents (party_id, vehicle_id, driver_id, lr_id, invoice_id);
create index if not exists documents_created_idx on public.documents (created_at desc);
drop trigger if exists documents_stamp on public.documents;
create trigger documents_stamp before insert or update on public.documents
  for each row execute function public.tg_stamp();

alter table public.company_settings
  add column if not exists logo_file_id uuid references public.files (id) on delete set null,
  add column if not exists signature_file_id uuid references public.files (id) on delete set null,
  add column if not exists invoice_title text not null default 'TAX INVOICE',
  add column if not exists payment_terms text,
  add column if not exists invoice_due_days integer not null default 30 check (invoice_due_days between 0 and 365),
  add column if not exists fy_start_month smallint not null default 4 check (fy_start_month between 1 and 12),
  add column if not exists date_format text not null default 'DD-MM-YYYY',
  add column if not exists currency text not null default 'INR',
  add column if not exists doc_max_mb smallint not null default 4 check (doc_max_mb between 1 and 10),
  add column if not exists doc_allowed_types text not null default 'pdf,jpg,jpeg,png,webp',
  add column if not exists alert_expiry_days smallint not null default 30 check (alert_expiry_days between 1 and 180),
  add column if not exists draft_alert_days smallint not null default 2 check (draft_alert_days between 0 and 60);

-- ---------------------------------------------------------------------
-- B10. Alerts, backups
-- ---------------------------------------------------------------------
create table if not exists public.alert_resolutions (
  alert_key    text primary key,
  resolved_at  timestamptz not null default now(),
  note         text
);

create table if not exists public.backup_log (
  id           bigint generated always as identity primary key,
  kind         text not null check (kind in ('export', 'restore', 'snapshot')),
  status       text not null check (status in ('completed', 'failed')),
  created_at   timestamptz not null default now(),
  details      jsonb not null default '{}'::jsonb
);

-- Automatic safety copies taken before restore / bulk import (data only, no file bytes)
create table if not exists public.backup_snapshots (
  id          bigint generated always as identity primary key,
  reason      text not null,
  created_at  timestamptz not null default now(),
  data        jsonb not null
);

-- ---------------------------------------------------------------------
-- B11. Smarter numbering: never suggest a number that already exists, and
--      continue after the highest number actually used.
-- ---------------------------------------------------------------------
create or replace function public.document_number_exists(p_doc_type text, p_number text)
returns boolean
language plpgsql
stable
as $$
declare
  n text := upper(trim(p_number));
begin
  return case p_doc_type
    when 'lr'             then exists (select 1 from public.lrs where upper(trim(lr_number)) = n)
    when 'invoice'        then exists (select 1 from public.invoices where upper(trim(invoice_number)) = n)
    when 'payment'        then exists (select 1 from public.payments where upper(receipt_number) = n)
    when 'credit_note'    then exists (select 1 from public.party_notes where note_type = 'credit' and upper(trim(note_number)) = n)
    when 'debit_note'     then exists (select 1 from public.party_notes where note_type = 'debit' and upper(trim(note_number)) = n)
    when 'trip'           then exists (select 1 from public.trips where upper(trip_number) = n)
    when 'vendor_payment' then exists (select 1 from public.vendor_payments where upper(payment_number) = n)
    else false end;
end;
$$;

create or replace function public.max_document_number(p_doc_type text, p_prefix text, p_suffix text)
returns bigint
language plpgsql
stable
as $$
declare
  re text := '^' || regexp_replace(coalesce(p_prefix, ''), '([.*+?^${}()|\[\]\\/-])', '\\\1', 'g')
          || '([0-9]{1,15})'
          || regexp_replace(coalesce(p_suffix, ''), '([.*+?^${}()|\[\]\\/-])', '\\\1', 'g') || '$';
  v bigint;
begin
  select max((substring(x from re))::bigint) into v from (
    select trim(lr_number) x from public.lrs where p_doc_type = 'lr'
    union all select trim(invoice_number) from public.invoices where p_doc_type = 'invoice'
    union all select receipt_number from public.payments where p_doc_type = 'payment'
    union all select trim(note_number) from public.party_notes where p_doc_type = 'credit_note' and note_type = 'credit'
    union all select trim(note_number) from public.party_notes where p_doc_type = 'debit_note' and note_type = 'debit'
    union all select trip_number from public.trips where p_doc_type = 'trip'
    union all select payment_number from public.vendor_payments where p_doc_type = 'vendor_payment'
  ) s where x ~ re;
  return v;
end;
$$;

create or replace function public.peek_document_number(p_doc_type text)
returns text
language plpgsql
stable
as $$
declare
  s public.document_sequences;
  v_num bigint;
  v_txt text;
begin
  select * into s from public.document_sequences where doc_type = p_doc_type;
  if not found then return null; end if;
  v_num := greatest(s.next_number, coalesce(public.max_document_number(p_doc_type, s.prefix, s.suffix) + 1, 0));
  loop
    v_txt := s.prefix || lpad(v_num::text, greatest(s.padding, length(v_num::text)), '0') || s.suffix;
    exit when not public.document_number_exists(p_doc_type, v_txt);
    v_num := v_num + 1;
  end loop;
  return v_txt;
end;
$$;

create or replace function public.take_document_number(p_doc_type text)
returns text
language plpgsql
as $$
declare
  s public.document_sequences;
  v_num bigint;
  v_txt text;
begin
  select * into s from public.document_sequences where doc_type = p_doc_type for update;
  if not found then
    raise exception 'Unknown document type %', p_doc_type;
  end if;
  v_num := greatest(s.next_number, coalesce(public.max_document_number(p_doc_type, s.prefix, s.suffix) + 1, 0));
  loop
    v_txt := s.prefix || lpad(v_num::text, greatest(s.padding, length(v_num::text)), '0') || s.suffix;
    exit when not public.document_number_exists(p_doc_type, v_txt);
    v_num := v_num + 1;
  end loop;
  update public.document_sequences set next_number = v_num + 1 where id = s.id;
  return v_txt;
end;
$$;

-- ---------------------------------------------------------------------
-- Audit + RLS for new tables, and lock out the public Data API roles
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['expense_categories', 'party_notes', 'payment_allocations', 'vendor_payments',
                           'vendor_payment_allocations', 'documents']
  loop
    execute format('drop trigger if exists %I on public.%I', t || '_audit', t);
    execute format('create trigger %I after insert or update or delete on public.%I
                    for each row execute function public.tg_audit()', t || '_audit', t);
  end loop;
  -- (files are not audited: their bytes would bloat the audit log; documents are.)
  foreach t in array array['expense_categories', 'party_notes', 'payment_allocations', 'vendor_payments',
                           'vendor_payment_allocations', 'documents', 'files', 'alert_resolutions',
                           'backup_log', 'backup_snapshots']
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all tables in schema public from anon, authenticated';
    execute 'revoke all on all sequences in schema public from anon, authenticated';
    execute 'revoke all on all functions in schema public from anon, authenticated';
    execute 'alter default privileges in schema public revoke all on tables from anon, authenticated';
    execute 'alter default privileges in schema public revoke all on sequences from anon, authenticated';
    execute 'alter default privileges in schema public revoke all on functions from anon, authenticated';
  end if;
end $$;
-- Our own functions are callable only by their owner (the server connection),
-- not by PUBLIC (which anon would inherit). Extension functions are left alone.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop
    execute format('revoke execute on function %s from public', f.sig);
  end loop;
end $$;

-- >>>>>>>>>> 20261115000007_billing_details_detention.sql
-- =====================================================================
-- 007: invoice reporting / unloading times, detention claims, more bank & invoice
--      details in settings, and repair of double-encoded JSON values.
-- Additive only: no table, column or row is removed. Existing invoices / LRs keep working
-- (all new columns are nullable or have defaults).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Repair JSON values that were stored as a JSON *string* instead of an object.
--    Cause: the online database driver encoded already-encoded JSON a second time,
--    so e.g. invoices.company_snapshot = '"{\"company_name\": ...}"'. PDFs then could
--    not read company / bank details. Same content, just decoded once. Values that are
--    not a valid JSON object/array inside the string are left untouched.
-- ---------------------------------------------------------------------
do $$
declare
  c record;
  fixed bigint;
begin
  for c in
    select table_name, column_name from information_schema.columns
    where table_schema = 'public' and data_type = 'jsonb'
  loop
    begin
      execute format(
        'update public.%I set %I = (%I #>> ''{}'')::jsonb
          where jsonb_typeof(%I) = ''string'' and left(btrim(%I #>> ''{}''), 1) in (''{'', ''['')',
        c.table_name, c.column_name, c.column_name, c.column_name, c.column_name);
      get diagnostics fixed = row_count;
      if fixed > 0 then raise notice 'repaired % row(s) in %.%', fixed, c.table_name, c.column_name; end if;
    exception when others then
      raise notice 'skipped %.% (%)', c.table_name, c.column_name, sqlerrm;
    end;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 2. Company settings: more bank / invoice details and detention rules
-- ---------------------------------------------------------------------
alter table public.company_settings
  add column if not exists bank_account_holder   text,
  add column if not exists bank_upi_id           text,
  add column if not exists authorised_signatory  text,   -- name / designation printed under the signature
  add column if not exists invoice_declaration   text default 'We declare that this invoice shows the actual price of the transport services described and that all particulars are true and correct.',
  -- Detention (waiting at the unloading point) rules
  add column if not exists detention_free_hours    numeric(8,2)  not null default 24 check (detention_free_hours >= 0),
  add column if not exists detention_grace_hours   numeric(8,2)  not null default 0  check (detention_grace_hours >= 0),
  add column if not exists detention_min_hours     numeric(8,2)  not null default 0  check (detention_min_hours >= 0),
  add column if not exists detention_basis         text          not null default 'day' check (detention_basis in ('hour', 'day')),
  add column if not exists detention_rate_per_hour numeric(14,2) not null default 0  check (detention_rate_per_hour >= 0),
  add column if not exists detention_rate_per_day  numeric(14,2) not null default 0  check (detention_rate_per_day >= 0);

-- ---------------------------------------------------------------------
-- 3. Invoice lines: reporting / unloading date-time and detention claim lines
-- ---------------------------------------------------------------------
alter table public.invoice_lrs
  add column if not exists line_type       text not null default 'standard',
  add column if not exists reporting_at    timestamptz,   -- vehicle reported at the unloading point
  add column if not exists unloading_at    timestamptz,   -- unloading completed
  add column if not exists detention_charges numeric(14,2) not null default 0,
  -- detention claim lines (line_type = 'detention'): the calculation as claimed on the invoice
  add column if not exists detention_lr_id            uuid references public.lrs (id) on delete set null,
  add column if not exists detention_lr_number        text,
  add column if not exists detention_total_hours      numeric(10,2),
  add column if not exists detention_free_hours       numeric(10,2),
  add column if not exists detention_chargeable_hours numeric(10,2),
  add column if not exists detention_basis            text,
  add column if not exists detention_units            numeric(10,2),
  add column if not exists detention_rate             numeric(14,2),
  add column if not exists detention_calculated_amount numeric(14,2),
  add column if not exists detention_adjustment_reason text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'invoice_lrs_line_type_check') then
    alter table public.invoice_lrs add constraint invoice_lrs_line_type_check check (line_type in ('standard', 'detention'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'invoice_lrs_unloading_after_reporting') then
    alter table public.invoice_lrs add constraint invoice_lrs_unloading_after_reporting
      check (reporting_at is null or unloading_at is null or unloading_at >= reporting_at);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'invoice_lrs_detention_charges_check') then
    alter table public.invoice_lrs add constraint invoice_lrs_detention_charges_check check (detention_charges >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'invoice_lrs_detention_basis_check') then
    alter table public.invoice_lrs add constraint invoice_lrs_detention_basis_check check (detention_basis is null or detention_basis in ('hour', 'day'));
  end if;
end $$;

create index if not exists invoice_lrs_detention_idx on public.invoice_lrs (detention_lr_id) where line_type = 'detention';
create index if not exists invoice_lrs_lr_idx on public.invoice_lrs (lr_id) where lr_id is not null;

-- >>>>>>>>>> 20261205000008_blank_company_details.sql
-- =====================================================================
-- 008: company details are entered by the owner in Settings, not pre-filled.
--   Older versions of migration 1 seeded one specific company's name, address, GSTIN,
--   phones and bank account. This clears those seeded values on databases set up
--   earlier. A field is cleared ONLY if it still holds the exact seeded value, so
--   anything already typed in Settings is kept. LRs / invoices already issued keep
--   their own company snapshot and are not touched.
-- =====================================================================

update public.company_settings set
  company_name    = coalesce(nullif(company_name, 'SHREE SANWARIYA CONSTRUCTION & ROADLINES'), ''),
  header_blessing = nullif(header_blessing, '" Om Jai Shree Sanwariya Seth "    " Shree Ganeshaya Namah "    " Shree Khajuriya Shyam "'),
  address_line1   = nullif(address_line1, 'Surajbari Mata Ji Temple, Rajpura Dariba'),
  city            = nullif(city, 'Rajpura Dariba'),
  tehsil          = nullif(tehsil, 'Railmagra'),
  district        = nullif(district, 'Rajsamand'),
  -- state / state code are generic on their own: clear them only with the seeded GSTIN
  state           = case when gstin = '08CGYPJ6030P1ZJ' and state = 'Rajasthan' then null else state end,
  state_code      = case when gstin = '08CGYPJ6030P1ZJ' and state_code = '08' then null else state_code end,
  pin_code        = nullif(pin_code, '313211'),
  gstin           = nullif(gstin, '08CGYPJ6030P1ZJ'),
  pan             = nullif(pan, 'CGYPJ6030P'),
  phones          = nullif(phones, '7627081211, 8890616320'),
  bank_name       = case when bank_account_no = '44860200000684' and bank_name = 'Bank of Baroda' then null else bank_name end,
  bank_account_no = nullif(bank_account_no, '44860200000684'),
  bank_ifsc       = nullif(bank_ifsc, 'BARB0RAILMA'),
  bank_branch     = case when bank_account_no = '44860200000684' and bank_branch = 'Railmagra' then null else bank_branch end,
  invoice_terms   = nullif(invoice_terms, E'(1) Goods once sold will not be taken back or exchanged.\n(2) Interest @18% p.a. will be charged for payment after due date.\n(3) Subject to Railmagra jurisdiction only.')
where id = 1;

-- Starting numbers taken from that company's books (LR 436, invoice 384) go back to 1.
-- Numbering still continues after the highest number actually used, so nothing repeats.
update public.document_sequences set next_number = 1
 where (doc_type = 'lr' and next_number = 436) or (doc_type = 'invoice' and next_number = 384);

-- >>>>>>>>>> 20261205000009_login_sessions.sql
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
