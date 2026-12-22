-- ==========================================================================
-- VERTEX PASTE #2 of 2  (run once, safe to re-run)
-- Supabase Dashboard -> SQL Editor -> New query -> paste ALL of this -> Run.
--
-- Billing hardening (f19): enables orphaned-charge recovery (kills the
-- boot warning), the secure refund path and the charge log.
-- ==========================================================================

-- ============================================================================
-- Vertex F-19 — billing, refund and charge-log hardening
-- ============================================================================
-- REVIEW ONLY. Apply after credits_setup.sql, free_scans.sql, agent_money.sql,
-- user_bans.sql and low_credit_alert.sql. The owner must verify that Render
-- CREDIT_FULFILL_SECRET equals public.agent_config.money_secret before this is
-- used in production.
--
-- Why this exists:
--   refund_scan(text) and refund_credit() were executable by every signed-in
--   user and could mint credits. They are revoked here. The only refund path
--   is now a secret-gated, per-charge, idempotent function.
--
-- Every charge is recorded in scan_charge_log. A refund names the exact
-- charge_id and user_id, locks that row, and can succeed only once. A
-- completed charge cannot be refunded. A pending charge older than the
-- recovery window can be refunded on startup.
--
-- If agent_config is missing or its secret does not match, refunds fail closed.
-- They never fall back to auth.uid() or a client-supplied user id without the
-- secret. A failed refund must be reconciled by the owner.
-- ============================================================================

begin;

create extension if not exists pgcrypto;

-- Shared server-only secret check. Execute is revoked from every client.
create or replace function public.billing_secret_ok(p_secret text)
returns boolean
language sql
security definer
set search_path = public, pg_temp
stable
as $$
  select p_secret is not null
     and length(p_secret) >= 24
     and p_secret = (select money_secret from public.agent_config where id = 1);
$$;
revoke all on function public.billing_secret_ok(text)
  from public, anon, authenticated;

-- Rerun-safe on databases that already ran free_scans.sql. The base script
-- creates this table too; this block only helps existing installs.
create table if not exists public.scan_charge_log (
  charge_id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  source text not null check (source in ('free', 'paid')),
  charged_on date not null default current_date,
  status text not null default 'pending' check (status in ('pending', 'completed', 'refunded')),
  request_key text,
  owner_id text,
  lease_until timestamptz,
  result jsonb,
  result_timeframe text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  refunded_at timestamptz
);
alter table public.scan_charge_log
  add column if not exists request_key text;
alter table public.scan_charge_log
  add column if not exists owner_id text;
alter table public.scan_charge_log
  add column if not exists lease_until timestamptz;
alter table public.scan_charge_log
  add column if not exists result jsonb;
alter table public.scan_charge_log
  add column if not exists result_timeframe text;
alter table public.scan_charge_log
  add column if not exists updated_at timestamptz not null default now();

alter table public.scan_charge_log enable row level security;
revoke all on public.scan_charge_log from public, anon, authenticated;
create index if not exists scan_charge_log_pending_idx
  on public.scan_charge_log (status, created_at);
create index if not exists scan_charge_log_user_idx
  on public.scan_charge_log (user_id, created_at);
create index if not exists scan_charge_log_lease_idx
  on public.scan_charge_log (status, lease_until);
create unique index if not exists scan_charge_log_request_idx
  on public.scan_charge_log (user_id, request_key)
  where request_key is not null;

create table if not exists public.scan_recovery_log (
  id uuid primary key default gen_random_uuid(),
  charge_id uuid not null,
  user_id uuid not null,
  action text not null,
  reason text,
  created_at timestamptz not null default now()
);
alter table public.scan_recovery_log enable row level security;
revoke all on public.scan_recovery_log from public, anon, authenticated;

-- Replace use_scan() so every charge gets a charge_id and a pending row.
-- This is the same body as supabase/free_scans.sql; keep them in sync.
create or replace function public.use_scan(
  p_request_key text,
  p_owner_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_free_count integer;
  v_balance integer;
  v_low_sent boolean;
  v_new_balance integer;
  v_low_alert boolean := false;
  v_charge_id uuid;
  v_existing public.scan_charge_log;
  v_free_limit constant integer := 2;
  v_low_threshold constant integer := 2;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  if exists (select 1 from public.user_bans where user_id = auth.uid()) then
    raise exception 'Account suspended';
  end if;

  -- Durable request key: never charge twice and never start a provider run for
  -- an active/completed charge. Refunded requests may start a new charge. The
  -- advisory lock serializes two concurrent retries before either inserts.
  if p_request_key is not null then
    perform pg_advisory_xact_lock(
      hashtextextended(auth.uid()::text || ':' || p_request_key, 0)
    );

    select * into v_existing
    from public.scan_charge_log
    where user_id = auth.uid()
      and request_key = p_request_key
    order by created_at desc
    limit 1
    for update;

    if found then
      if v_existing.status = 'refunded' then
        update public.scan_charge_log
          set request_key = null, updated_at = now()
          where charge_id = v_existing.charge_id;
      elsif v_existing.status = 'completed' then
        return jsonb_build_object(
          'source', v_existing.source,
          'charge_id', v_existing.charge_id,
          'replayed', true,
          'status', 'completed'
        );
      elsif v_existing.lease_until is not null and v_existing.lease_until > now() then
        return jsonb_build_object(
          'source', v_existing.source,
          'charge_id', v_existing.charge_id,
          'replayed', true,
          'status', 'processing'
        );
      else
        return jsonb_build_object(
          'source', v_existing.source,
          'charge_id', v_existing.charge_id,
          'replayed', true,
          'status', 'expired'
        );
      end if;
    end if;
  end if;

  insert into public.free_scan_log (user_id, scan_date, count)
  values (auth.uid(), current_date, 0)
  on conflict (user_id, scan_date) do nothing;

  select count into v_free_count
  from public.free_scan_log
  where user_id = auth.uid() and scan_date = current_date
  for update;

  if v_free_count < v_free_limit then
    update public.free_scan_log
      set count = count + 1
      where user_id = auth.uid() and scan_date = current_date;

    insert into public.scan_charge_log
      (user_id, source, charged_on, request_key, owner_id, lease_until)
    values
      (auth.uid(), 'free', current_date, p_request_key, p_owner_id, now() + interval '15 minutes')
    returning charge_id into v_charge_id;

    return jsonb_build_object(
      'source', 'free',
      'free_remaining', v_free_limit - v_free_count - 1,
      'charge_id', v_charge_id
    );
  end if;

  insert into public.credit_balances (user_id, balance)
  values (auth.uid(), 0)
  on conflict (user_id) do nothing;

  select balance, low_alert_sent into v_balance, v_low_sent
  from public.credit_balances
  where user_id = auth.uid()
  for update;

  if v_balance is null or v_balance <= 0 then
    raise exception 'No credits left';
  end if;

  v_new_balance := v_balance - 1;
  v_low_alert := v_new_balance <= v_low_threshold and not coalesce(v_low_sent, false);

  update public.credit_balances
    set balance = v_new_balance,
        low_alert_sent = low_alert_sent or v_low_alert,
        updated_at = now()
    where user_id = auth.uid();

  insert into public.scan_charge_log
    (user_id, source, charged_on, request_key, owner_id, lease_until)
  values
    (auth.uid(), 'paid', current_date, p_request_key, p_owner_id, now() + interval '15 minutes')
  returning charge_id into v_charge_id;

  return jsonb_build_object(
    'source', 'paid',
    'balance', v_new_balance,
    'low_credit_alert', v_low_alert,
    'charge_id', v_charge_id
  );
end;
$$;
revoke all on function public.use_scan(text, text)
  from public, anon, authenticated;
grant execute on function public.use_scan(text, text) to authenticated;

-- Old overloads without a durable key/lease must not survive.
drop function if exists public.use_scan();
drop function if exists public.use_scan(text);

-- Persist the completed result against the exact charge. This is what lets a
-- retry return the same analysis without running the provider again.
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

-- Own-result read for the polling/replay path. It never exposes another
-- user's result and never reads scan_charge_log directly.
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

-- Marks a pending charge as successfully consumed. Called only after the
-- scan result has been produced. A completed charge cannot be refunded.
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

-- The only refund path. It is idempotent: a second call for the same charge
-- returns refunded:false and never adds credits again. It refunds the exact
-- charge date, not current_date.
create or replace function public.refund_scan_secure(
  p_charge_id uuid,
  p_user_id uuid,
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
  if p_charge_id is null or p_user_id is null then
    raise exception 'Charge and user are required';
  end if;

  select * into v_charge
  from public.scan_charge_log
  where charge_id = p_charge_id
  for update;

  if not found then
    raise exception 'Charge not found';
  end if;
  if v_charge.user_id is distinct from p_user_id then
    raise exception 'Not authorized';
  end if;
  if v_charge.status = 'refunded' then
    return jsonb_build_object('refunded', false, 'reason', 'already_refunded');
  end if;
  if v_charge.status = 'completed' then
    return jsonb_build_object('refunded', false, 'reason', 'already_completed');
  end if;

  if v_charge.source = 'free' then
    update public.free_scan_log
      set count = greatest(count - 1, 0)
      where user_id = v_charge.user_id and scan_date = v_charge.charged_on;
  else
    insert into public.credit_balances (user_id, balance)
    values (v_charge.user_id, 0)
    on conflict (user_id) do nothing;

    update public.credit_balances
      set balance = balance + 1, updated_at = now()
      where user_id = v_charge.user_id;
  end if;

  update public.scan_charge_log
    set status = 'refunded',
        refunded_at = now(),
        lease_until = null,
        updated_at = now()
    where charge_id = p_charge_id;

  return jsonb_build_object('refunded', true, 'source', v_charge.source);
end;
$$;
revoke all on function public.refund_scan_secure(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.refund_scan_secure(uuid, uuid, text)
  to anon, authenticated;

-- Periodic/startup recovery: refund only pending charges whose lease has
-- expired. Active jobs keep a future lease and are never touched. Recovery is
-- idempotent and records every decision.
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

-- Remove the old public mint paths. Conditional so this is rerun-safe on a
-- database that never had the legacy refund_credit().
do $$
begin
  if to_regprocedure('public.refund_scan(text)') is not null then
    execute 'revoke all on function public.refund_scan(text) from public, anon, authenticated';
  end if;
  if to_regprocedure('public.refund_credit()') is not null then
    execute 'revoke all on function public.refund_credit() from public, anon, authenticated';
  end if;
end $$;

commit;
