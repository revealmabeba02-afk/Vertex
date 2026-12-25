-- ============================================================================
-- Vertex ? ADDITIVE-ONLY upgrade for the existing "Vertex" Supabase project
-- ============================================================================
-- Audit date: 2026-12-24. Read-only catalog check found 83 functions, 25 tables,
-- 12 auth users; 11 required functions and 2 required tables missing.
--
-- This script ONLY creates objects that do not currently exist:
--   * 2 CREATE TABLE IF NOT EXISTS
--   * 11 CREATE OR REPLACE FUNCTION (all 11 absent on Vertex today)
--   * GRANT/REVOKE on those 11 new functions only
--   * 1 INSERT into support_config guarded by WHERE NOT EXISTS
--
-- It does NOT drop, alter, revoke or update ANY existing table, function,
-- policy or row. Existing live code keeps working during this upgrade.
-- Exact bodies and grants are lifted verbatim from the authoritative migrations.
-- ============================================================================

begin;

create extension if not exists pgcrypto;

-- 1. Missing table: support_config (+ its secret-generating seed row)
create table if not exists public.support_config (
  id integer primary key check (id = 1),
  support_secret text not null
);
alter table public.support_config enable row level security;
revoke all on public.support_config from public, anon, authenticated;
insert into public.support_config (id, support_secret)
select 1, encode(gen_random_bytes(32), 'hex')
where not exists (select 1 from public.support_config where id = 1);

-- 2. Missing table: support_security_audit
create table if not exists public.support_security_audit (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null,
  object_kind text not null,
  object_name text not null,
  finding text not null,
  action text not null,
  created_at timestamptz not null default now()
);
alter table public.support_security_audit enable row level security;
revoke all on public.support_security_audit from public, anon, authenticated;


-- 1. support_secret_ok  (from supabase/support_setup.sql)
create or replace function public.support_secret_ok(p_secret text)
returns boolean
language sql
security definer
set search_path = public, pg_temp
stable
as $$
  select p_secret is not null
     and length(p_secret) >= 32
     and p_secret = (select support_secret from public.support_config where id = 1);
$$;
revoke all on function public.support_secret_ok(text) from public, anon, authenticated;

-- 2. admin_send_support_reply  (from supabase/f19_security_corrections.sql)
create or replace function public.admin_send_support_reply(
  p_id uuid,
  p_reply text,
  p_secret text
)
returns public.support_messages
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.support_messages;
begin
  if (auth.jwt() ->> 'email') is distinct from
     (select admin_email from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;
  if public.support_secret_ok(p_secret) is not true then
    raise exception 'Not authorized';
  end if;
  if p_reply is null or length(trim(p_reply)) = 0 then
    raise exception 'Reply cannot be empty';
  end if;
  if length(p_reply) > 8000 then
    raise exception 'Reply is too long';
  end if;

  update public.support_messages
    set reply = trim(p_reply),
        status = 'resolved',
        replied_by = 'admin',
        replied_at = now()
    where id = p_id
    returning * into v_row;

  if not found then
    raise exception 'Message not found';
  end if;

  return v_row;
end;
$$;
revoke all on function public.admin_send_support_reply(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.admin_send_support_reply(uuid, text, text)
  to authenticated;

-- 3. save_scan_result  (from supabase/f19_billing_security.sql)
create or replace function public.save_scan_result(
  p_charge_id uuid,
  p_result jsonb,
  p_timeframe text,
  p_secret text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_charge public.scan_charge_log;
begin
  if public.billing_secret_ok(p_secret) is not true then
    raise exception 'Not authorized';
  end if;
  if p_charge_id is null or p_result is null then
    raise exception 'Charge and result are required';
  end if;

  select * into v_charge
  from public.scan_charge_log
  where charge_id = p_charge_id
  for update;

  if not found then
    raise exception 'Charge not found';
  end if;
  if v_charge.status = 'refunded' then
    return jsonb_build_object('saved', false, 'reason', 'already_refunded');
  end if;
  if v_charge.status = 'completed' then
    return jsonb_build_object('saved', false, 'reason', 'already_completed');
  end if;

  update public.scan_charge_log
    set status = 'completed',
        result = p_result,
        result_timeframe = p_timeframe,
        completed_at = now(),
        lease_until = null,
        updated_at = now()
    where charge_id = p_charge_id;

  return jsonb_build_object('saved', true);
end;
$$;
revoke all on function public.save_scan_result(uuid, jsonb, text, text)
  from public, anon, authenticated;
grant execute on function public.save_scan_result(uuid, jsonb, text, text)
  to anon, authenticated;

-- 4. get_scan_state  (from supabase/f19_billing_security.sql)
create or replace function public.get_scan_state(p_charge_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_charge public.scan_charge_log;
  v_status text;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  select * into v_charge
  from public.scan_charge_log
  where charge_id = p_charge_id and user_id = auth.uid();

  if not found then
    return null;
  end if;

  v_status := v_charge.status;
  if v_charge.status = 'pending' then
    if v_charge.lease_until is not null and v_charge.lease_until > now() then
      v_status := 'processing';
    else
      v_status := 'expired';
    end if;
  end if;

  return jsonb_build_object(
    'status', v_status,
    'analysis', v_charge.result,
    'timeframe', v_charge.result_timeframe,
    'source', v_charge.source,
    'refunded_at', v_charge.refunded_at
  );
end;
$$;
revoke all on function public.get_scan_state(uuid) from public, anon, authenticated;
grant execute on function public.get_scan_state(uuid) to authenticated;

-- 5. mark_scan_charge_completed  (from supabase/f19_billing_security.sql)
create or replace function public.mark_scan_charge_completed(
  p_charge_id uuid,
  p_secret text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_charge public.scan_charge_log;
begin
  if public.billing_secret_ok(p_secret) is not true then
    raise exception 'Not authorized';
  end if;
  if p_charge_id is null then
    raise exception 'Charge is required';
  end if;

  select * into v_charge
  from public.scan_charge_log
  where charge_id = p_charge_id
  for update;

  if not found then
    raise exception 'Charge not found';
  end if;
  if v_charge.status = 'refunded' then
    return jsonb_build_object('completed', false, 'reason', 'already_refunded');
  end if;
  if v_charge.status = 'completed' then
    return jsonb_build_object('completed', false, 'reason', 'already_completed');
  end if;

  update public.scan_charge_log
    set status = 'completed',
        completed_at = now(),
        lease_until = null,
        updated_at = now()
    where charge_id = p_charge_id;

  return jsonb_build_object('completed', true);
end;
$$;
revoke all on function public.mark_scan_charge_completed(uuid, text)
  from public, anon, authenticated;
grant execute on function public.mark_scan_charge_completed(uuid, text)
  to anon, authenticated;

-- 6. recover_orphaned_scan_charges  (from supabase/f19_billing_security.sql)
create or replace function public.recover_orphaned_scan_charges(
  p_secret text
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r record;
  v_result jsonb;
  v_count integer := 0;
begin
  if public.billing_secret_ok(p_secret) is not true then
    raise exception 'Not authorized';
  end if;

  for r in
    select charge_id, user_id
    from public.scan_charge_log
    where status = 'pending'
      and (lease_until is null or lease_until < now())
    order by created_at
    limit 100
    for update skip locked
  loop
    begin
      v_result := public.refund_scan_secure(r.charge_id, r.user_id, p_secret);
    exception when others then
      v_result := jsonb_build_object('refunded', false, 'reason', sqlerrm);
    end;
    insert into public.scan_recovery_log
      (charge_id, user_id, action, reason)
    values
      (r.charge_id, r.user_id,
       case when coalesce((v_result ->> 'refunded')::boolean, false) then 'refunded' else 'skipped' end,
       case when coalesce((v_result ->> 'refunded')::boolean, false)
            then 'expired lease; refunded once'
            else coalesce(v_result ->> 'reason', 'not eligible') end);
    if coalesce((v_result ->> 'refunded')::boolean, false) then
      v_count := v_count + 1;
    end if;
  end loop;

  return v_count;
end;
$$;
revoke all on function public.recover_orphaned_scan_charges(text)
  from public, anon, authenticated;
grant execute on function public.recover_orphaned_scan_charges(text)
  to anon, authenticated;

-- 7. create_credit_order_idempotent  (from supabase/f21_final_blocker_corrections.sql)
create or replace function public.create_credit_order_idempotent(
  p_bundle text,
  p_idempotency_key text
)
returns public.credit_orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_scans integer;
  v_amount numeric(10,2);
  v_order public.credit_orders;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if p_idempotency_key is not null then
    select * into v_order
    from public.credit_orders
    where user_id = auth.uid() and idempotency_key = p_idempotency_key;
    if found then return v_order; end if;
  end if;

  if p_bundle = 'quick' then v_scans := 10; v_amount := 4.99;
  elsif p_bundle = 'starter' then v_scans := 20; v_amount := 8.99;
  elsif p_bundle = 'trader' then v_scans := 60; v_amount := 12.99;
  elsif p_bundle = 'pro' then v_scans := 150; v_amount := 19.99;
  else raise exception 'Unknown bundle';
  end if;

  begin
    insert into public.credit_orders
      (user_id, bundle, scans, amount_usd, status, idempotency_key)
    values
      (auth.uid(), p_bundle, v_scans, v_amount, 'pending', p_idempotency_key)
    returning * into v_order;
    return v_order;
  exception when unique_violation then
    select * into v_order
    from public.credit_orders
    where user_id = auth.uid() and idempotency_key = p_idempotency_key;
    if not found then raise; end if;
    return v_order;
  end;
end;
$$;
revoke all on function public.create_credit_order_idempotent(text, text)
  from public, anon, authenticated;
grant execute on function public.create_credit_order_idempotent(text, text)
  to authenticated;

-- 8. credit_order_by_email  (from supabase/f22_whop_removal.sql)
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

-- 9. manual_credit_by_email  (from supabase/f22_whop_removal.sql)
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

-- 10. peach_credit_by_email  (from supabase/f22_whop_removal.sql)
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

-- 11. spend_credits_for_news_unlock  (from news_signals.sql)
create or replace function public.spend_credits_for_news_unlock(p_event_key text, p_amount integer default 2)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_balance integer;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  if exists (
    select 1 from public.news_signal_unlocks
    where user_id = auth.uid() and event_key = p_event_key
  ) then
    return jsonb_build_object('unlocked', true, 'already', true, 'paid', false);
  end if;

  insert into public.credit_balances (user_id, balance)
  values (auth.uid(), 0)
  on conflict (user_id) do nothing;

  select balance into v_balance from public.credit_balances where user_id = auth.uid() for update;

  if v_balance is null or v_balance < p_amount then
    raise exception 'Not enough credits';
  end if;

  update public.credit_balances
    set balance = balance - p_amount, updated_at = now()
    where user_id = auth.uid();

  insert into public.news_signal_unlocks (user_id, event_key) values (auth.uid(), p_event_key);

  return jsonb_build_object('unlocked', true, 'already', false, 'paid', true, 'remaining_credits', v_balance - p_amount);
end;
$$;
revoke all on function public.spend_credits_for_news_unlock(text, integer) from public;
grant execute on function public.spend_credits_for_news_unlock(text, integer) to authenticated;

commit;
