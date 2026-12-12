-- ============================================================================
-- Vertex F-22 — retire the Whop payment integration (existing installs)
-- ============================================================================
-- REVIEW ONLY. Apply after credits_setup.sql and F-21, in the same combined
-- maintenance window as the Whop-removal code deploy.
--
-- This migration:
--   1. adds the shared payment-order fields to credit_orders;
--   2. creates the provider-neutral credit_order_by_email() function;
--   3. recreates the manual and Peach wrappers against that neutral function;
--   4. revokes and drops every whop_credit_by_email overload.
--
-- It does not delete any historical credit_orders rows. Existing rows with
-- source = 'whop' (or 'binance') are preserved for reporting and reconciliation.
--
-- Do not run this in production without a verified backup/PITR, an approved
-- maintenance window and a tested rollback. Do not restore the Whop function
-- or webhook after this migration.
-- ============================================================================

begin;

alter table public.credit_orders
  add column if not exists external_id text;
alter table public.credit_orders
  add column if not exists source text not null default 'manual';
alter table public.credit_orders
  alter column source set default 'manual';
create unique index if not exists credit_orders_external_id_idx
  on public.credit_orders (external_id)
  where external_id is not null;

-- Shared, provider-neutral, idempotent fulfilment. The secret gate is the
-- same as the rest of the payment functions: agent_config.money_secret.
create or replace function public.credit_order_by_email(
  p_email text,
  p_bundle text,
  p_scans integer,
  p_amount_usd numeric,
  p_external_id text,
  p_secret text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid;
  v_existing public.credit_orders;
  v_order public.credit_orders;
begin
  if p_secret is null or length(p_secret) < 24
     or p_secret is distinct from
       (select money_secret from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;
  if p_external_id is null or length(trim(p_external_id)) = 0 then
    raise exception 'External payment id is required';
  end if;
  if p_scans is null or p_scans <= 0
     or p_amount_usd is null or p_amount_usd <= 0
     or p_bundle is null or length(trim(p_bundle)) = 0 then
    raise exception 'Invalid credit amount';
  end if;

  select * into v_existing
  from public.credit_orders
  where external_id = p_external_id;
  if found then
    return jsonb_build_object(
      'already_processed', true,
      'order_id', v_existing.id
    );
  end if;

  select id into v_user_id
  from auth.users
  where lower(email) = lower(p_email)
  limit 1;
  if v_user_id is null then
    raise exception 'No Vertex account found for email %', p_email;
  end if;

  begin
    insert into public.credit_orders
      (user_id, bundle, scans, amount_usd, status, paid_at, external_id, source)
    values
      (v_user_id, p_bundle, p_scans, p_amount_usd, 'paid', now(), p_external_id, 'manual')
    returning * into v_order;
  exception when unique_violation then
    select * into v_existing
    from public.credit_orders
    where external_id = p_external_id;
    if found then
      return jsonb_build_object(
        'already_processed', true,
        'order_id', v_existing.id
      );
    end if;
    raise;
  end;

  insert into public.credit_balances (user_id, balance, updated_at)
  values (v_user_id, p_scans, now())
  on conflict (user_id) do update
    set balance = public.credit_balances.balance + p_scans,
        updated_at = now();

  return jsonb_build_object(
    'already_processed', false,
    'order_id', v_order.id,
    'user_id', v_user_id
  );
end;
$$;
revoke all on function public.credit_order_by_email(text, text, integer, numeric, text, text)
  from public, anon, authenticated;
grant execute on function public.credit_order_by_email(text, text, integer, numeric, text, text)
  to anon, authenticated;

-- Recreate the optional label wrappers against the neutral function before
-- dropping the old Whop function, so no wrapper depends on it.
create or replace function public.manual_credit_by_email(
  p_email text,
  p_bundle text,
  p_scans integer,
  p_amount_usd numeric,
  p_external_id text,
  p_secret text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_result jsonb;
begin
  v_result := public.credit_order_by_email(
    p_email, p_bundle, p_scans, p_amount_usd, p_external_id, p_secret
  );

  update public.credit_orders
     set source = 'manual'
   where external_id = p_external_id;

  return v_result;
end;
$$;
revoke all on function public.manual_credit_by_email(text, text, integer, numeric, text, text)
  from public, anon, authenticated;
grant execute on function public.manual_credit_by_email(text, text, integer, numeric, text, text)
  to anon, authenticated;

create or replace function public.peach_credit_by_email(
  p_email text,
  p_bundle text,
  p_scans integer,
  p_amount_usd numeric,
  p_external_id text,
  p_secret text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_result jsonb;
begin
  v_result := public.credit_order_by_email(
    p_email, p_bundle, p_scans, p_amount_usd, p_external_id, p_secret
  );

  update public.credit_orders
     set source = 'peach'
   where external_id = p_external_id;

  return v_result;
end;
$$;
revoke all on function public.peach_credit_by_email(text, text, integer, numeric, text, text)
  from public, anon, authenticated;
grant execute on function public.peach_credit_by_email(text, text, integer, numeric, text, text)
  to anon, authenticated;

-- First make every old Whop overload inert, then drop it. If an unknown
-- dependent object still references it, the drop fails and the transaction
-- aborts rather than using CASCADE and deleting something unintended.
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and p.proname = 'whop_credit_by_email'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
  end loop;
end $$;

do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and p.proname = 'whop_credit_by_email'
  loop
    execute format('drop function %s', r.sig);
  end loop;
exception when dependent_objects_still_exist then
  raise exception 'whop_credit_by_email still has dependent objects; review before dropping';
end $$;

commit;

-- Evidence only; no secrets or customer data.
select
  to_regprocedure('public.whop_credit_by_email(text, text, integer, numeric, text, text)') is null
    as whop_function_removed,
  to_regprocedure('public.credit_order_by_email(text, text, integer, numeric, text, text)') is not null
    as neutral_function_present,
  to_regprocedure('public.manual_credit_by_email(text, text, integer, numeric, text, text)') is not null
    as manual_wrapper_present,
  to_regprocedure('public.peach_credit_by_email(text, text, integer, numeric, text, text)') is not null
    as peach_wrapper_present;
