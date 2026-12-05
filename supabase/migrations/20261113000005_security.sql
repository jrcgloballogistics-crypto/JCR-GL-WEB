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
