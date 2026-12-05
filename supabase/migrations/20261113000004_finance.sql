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
