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
