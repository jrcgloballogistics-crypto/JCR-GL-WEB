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
