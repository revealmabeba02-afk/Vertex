-- Run this once in Supabase: Dashboard -> SQL Editor -> New query -> paste -> Run.
-- Requires supabase/credits_setup.sql to already be set up (uses the same
-- credit_balances table as the fallback once free scans run out).
--
-- Gives every signed-in user 2 free scans a day, resetting at midnight UTC.
-- Once those are used, scanning falls back to paid credit balance exactly
-- as before. Free scans never touch credit_balances, so they can't be
-- "spent" by buying more — they're just a daily allowance on top.
--
-- Every successful use_scan() creates one row in scan_charge_log and returns
-- its charge_id. Failed scans are refunded against that exact charge by
-- public.refund_scan_secure() in f19_billing_security.sql. There is no
-- client-callable refund_scan() here.

create table if not exists public.free_scan_log (
  user_id uuid not null references auth.users(id) on delete cascade,
  scan_date date not null default current_date,
  count integer not null default 0,
  primary key (user_id, scan_date)
);

alter table public.free_scan_log enable row level security;
-- No policies granted to authenticated/anon on purpose — this table is only
-- ever touched through the security-definer functions below, never direct
-- REST access, so RLS being on with no policies is the safe default (deny
-- all direct access).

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
create unique index if not exists scan_charge_log_request_idx
  on public.scan_charge_log (user_id, request_key)
  where request_key is not null;

-- Spends one scan for the signed-in user: today's free allowance first (2 a
-- day), then falls back to their paid credit balance. Raises an exception
-- (caught server-side) only when both are exhausted, so there's never a way
-- to scan into a negative balance even with two requests at once — Postgres
-- serializes the row locks here. Returns the charge_id used by the refund
-- path.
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

  -- A durable request key makes retries idempotent. Never charge twice and
  -- never start a provider run for an active/completed charge. A refunded
  -- request is allowed to start a new charge. The advisory lock serializes
  -- two concurrent retries before either can insert the first charge row.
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

  -- Free scans used up for today — fall back to paid credits.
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

-- How many free scans the signed-in user has left today, for the credits
-- page to display (resets at midnight UTC, same logic as use_scan()).
create or replace function public.free_scans_remaining()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_free_count integer;
  v_free_limit constant integer := 2;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  select count into v_free_count
  from public.free_scan_log
  where user_id = auth.uid() and scan_date = current_date;

  return v_free_limit - coalesce(v_free_count, 0);
end;
$$;
revoke all on function public.free_scans_remaining() from public;
grant execute on function public.free_scans_remaining() to authenticated;
