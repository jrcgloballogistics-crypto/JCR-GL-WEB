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
