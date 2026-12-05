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
