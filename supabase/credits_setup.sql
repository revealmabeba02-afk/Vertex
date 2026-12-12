-- Run this once in Supabase: Dashboard -> SQL Editor -> New query -> paste -> Run.
--
-- Pay-per-scan credits, built the same way as admin_setup.sql: no
-- service_role key anywhere. Two kinds of access:
--
--  1. The signed-in user's own token (RLS + functions that check auth.uid())
--     — used for checking your own balance, buying a bundle, and spending a
--     credit when you scan.
--
--  2. A small set of "system" functions that the server calls on its own
--     (no user is logged in for these — it's a background job watching for
--     payments). Those functions take a secret text parameter instead of
--     checking auth.uid(), the same way admin_user_count() checks a
--     hardcoded email. The secret lives in Render's environment as
--     CREDIT_FULFILL_SECRET and must match public.agent_config.money_secret.
--
-- IMPORTANT: there is no literal secret in this file. Run agent_money.sql
-- first to create agent_config, then set Render CREDIT_FULFILL_SECRET to the
-- same value. The system functions check agent_config directly. Treat it like
-- a password — anyone who has it could credit themselves free scans. Rotate
-- both copies together.

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------

create table if not exists public.credit_balances (
  user_id uuid primary key references auth.users(id) on delete cascade,
  balance integer not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.credit_balances enable row level security;

drop policy if exists "read own balance" on public.credit_balances;
create policy "read own balance" on public.credit_balances
  for select using (auth.uid() = user_id);

-- No insert/update/delete policies for normal users — every change to a
-- balance goes through one of the SECURITY DEFINER functions below, so the
-- numbers can never be edited directly by a client.

create table if not exists public.credit_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  bundle text not null,
  scans integer not null,
  amount_usd numeric(10,2) not null,
  status text not null default 'pending', -- 'pending' | 'paid' | 'expired'
  created_at timestamptz not null default now(),
  paid_at timestamptz
);

-- Shared payment-order fields. These are not provider-specific: manual sales,
-- bank/PayPal claims and historical rows all use the same table. Historical
-- source values (including old rows labelled 'whop') are preserved.
alter table public.credit_orders
  add column if not exists external_id text;
alter table public.credit_orders
  add column if not exists source text not null default 'manual';
alter table public.credit_orders
  alter column source set default 'manual';
create unique index if not exists credit_orders_external_id_idx
  on public.credit_orders (external_id)
  where external_id is not null;

alter table public.credit_orders enable row level security;

drop policy if exists "read own orders" on public.credit_orders;
create policy "read own orders" on public.credit_orders
  for select using (auth.uid() = user_id);

-- No direct insert policy: orders are created through create_credit_order()
-- below, so the price/scans for a bundle can never be supplied by the
-- client — they come from the hardcoded table in that function.

create index if not exists credit_orders_status_idx on public.credit_orders (status, created_at);

-- The server-only secret store is created here as well so the system
-- functions below can resolve it before agent_money.sql runs. agent_money.sql
-- seeds the row and preserves an existing money_secret on rerun.
create table if not exists public.agent_config (
  id integer primary key check (id = 1),
  money_secret text not null,
  admin_email text not null
);

alter table public.agent_config enable row level security;
revoke all on public.agent_config from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- User-facing functions (run as the signed-in user, via their own token)
-- ---------------------------------------------------------------------

-- Current balance, 0 if the user has never had a row created yet.
create or replace function public.my_credit_balance()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  result integer;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  select balance into result from public.credit_balances where user_id = auth.uid();
  return coalesce(result, 0);
end;
$$;
revoke all on function public.my_credit_balance() from public;
grant execute on function public.my_credit_balance() to authenticated;

-- Starts a new order for one of the four bundles. Price and scan count are
-- fixed here, never taken from the client, so nobody can order "150 scans
-- for $0.01" by editing a request.
create or replace function public.create_credit_order(p_bundle text)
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

  if p_bundle = 'quick' then
    v_scans := 10; v_amount := 4.99;
  elsif p_bundle = 'starter' then
    v_scans := 20; v_amount := 8.99;
  elsif p_bundle = 'trader' then
    v_scans := 60; v_amount := 12.99;
  elsif p_bundle = 'pro' then
    v_scans := 150; v_amount := 19.99;
  else
    raise exception 'Unknown bundle';
  end if;

  insert into public.credit_orders (user_id, bundle, scans, amount_usd, status)
  values (auth.uid(), p_bundle, v_scans, v_amount, 'pending')
  returning * into v_order;

  return v_order;
end;
$$;
revoke all on function public.create_credit_order(text) from public;
grant execute on function public.create_credit_order(text) to authenticated;

-- Shared server-only fulfilment for a payment that has already been verified
-- by a human or a trusted webhook. This is provider-neutral and idempotent:
-- the same external payment id returns the existing order instead of crediting
-- twice. It does not enable automatic crediting for any provider.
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

-- Spends exactly one credit for the signed-in user. Raises an exception
-- (caught server-side) if they have none left, so there is never a way to
-- scan into a negative balance even with two requests at once — Postgres
-- serializes the update within this function call.
create or replace function public.spend_credit()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_balance integer;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  insert into public.credit_balances (user_id, balance)
  values (auth.uid(), 0)
  on conflict (user_id) do nothing;

  select balance into v_balance from public.credit_balances where user_id = auth.uid() for update;

  if v_balance is null or v_balance <= 0 then
    raise exception 'No credits left';
  end if;

  update public.credit_balances
    set balance = balance - 1, updated_at = now()
    where user_id = auth.uid();

  return v_balance - 1;
end;
$$;
revoke all on function public.spend_credit() from public;
grant execute on function public.spend_credit() to authenticated;

-- Gives one credit back. Used by the server when a scan was paid for in
-- credits but then failed (provider error), so a failed scan never costs
-- the user anything.
create or replace function public.refund_credit()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_balance integer;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  insert into public.credit_balances (user_id, balance)
  values (auth.uid(), 0)
  on conflict (user_id) do nothing;

  update public.credit_balances
    set balance = balance + 1, updated_at = now()
    where user_id = auth.uid()
  returning balance into v_balance;

  return v_balance;
end;
$$;
-- F-19/F-20: refund_credit() grants authenticated users a direct credit mint.
-- It is retained only as a historical function; refunds go through the
-- per-charge, secret-gated refund_scan_secure() in f19_billing_security.sql.
revoke all on function public.refund_credit() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- System functions (called by the server itself, no logged-in user —
-- guarded by a shared secret instead of auth.uid(), same pattern as the
-- admin-email check in admin_setup.sql).
-- ---------------------------------------------------------------------

create or replace function public.list_pending_orders(p_secret text)
returns setof public.credit_orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_secret is null or length(p_secret) < 24
     or p_secret is distinct from (select money_secret from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;

  return query
    select * from public.credit_orders
    where status = 'pending'
      and created_at > now() - interval '48 hours'
    order by created_at asc;
end;
$$;
revoke all on function public.list_pending_orders(text) from public;
grant execute on function public.list_pending_orders(text) to anon, authenticated;

-- Marks one order paid and credits the buyer's balance. Only ever touches
-- an order that is still 'pending', so calling this twice for the same
-- order (e.g. a payment matched on two poll cycles) is harmless — the
-- second call simply finds nothing left to do.
create or replace function public.admin_credit_order(p_order_id uuid, p_secret text)
returns public.credit_orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order public.credit_orders;
begin
  if p_secret is null or length(p_secret) < 24
     or p_secret is distinct from (select money_secret from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;

  select * into v_order from public.credit_orders where id = p_order_id and status = 'pending';
  if not found then
    raise exception 'Order not found or already processed';
  end if;

  update public.credit_orders
    set status = 'paid', paid_at = now()
    where id = p_order_id
    returning * into v_order;

  insert into public.credit_balances (user_id, balance, updated_at)
  values (v_order.user_id, v_order.scans, now())
  on conflict (user_id) do update
    set balance = public.credit_balances.balance + v_order.scans,
        updated_at = now();

  return v_order;
end;
$$;
revoke all on function public.admin_credit_order(uuid, text) from public;
grant execute on function public.admin_credit_order(uuid, text) to anon, authenticated;

-- ---------------------------------------------------------------------
-- Admin-page read functions (same admin-email check as admin_setup.sql)
-- ---------------------------------------------------------------------

create or replace function public.admin_paying_users_count()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  result integer;
begin
  if (auth.jwt() ->> 'email') is distinct from (select admin_email from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;

  select count(distinct user_id) into result from public.credit_orders where status = 'paid';
  return coalesce(result, 0);
end;
$$;
revoke all on function public.admin_paying_users_count() from public;
grant execute on function public.admin_paying_users_count() to authenticated;

create or replace function public.admin_paid_summary()
returns table (user_id uuid, paid_usd numeric, paid_scans integer, orders_count integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if (auth.jwt() ->> 'email') is distinct from (select admin_email from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;

  return query
    select
      co.user_id,
      sum(co.amount_usd)::numeric as paid_usd,
      sum(co.scans)::integer as paid_scans,
      count(*)::integer as orders_count
    from public.credit_orders co
    where co.status = 'paid'
    group by co.user_id;
end;
$$;
revoke all on function public.admin_paid_summary() from public;
revoke all on function public.admin_paid_summary() from public, anon, authenticated;

-- Lists pending orders with the buyer's email, so the admin can manually
-- confirm a payment they see land in their own Binance app and credit it
-- with one click — a fallback for when the automatic Binance Pay poller
-- can't reach Binance at all (e.g. Render's server region gets blocked
-- with a 451 "restricted location" error).
create or replace function public.admin_list_pending_orders()
returns table (
  id uuid,
  user_id uuid,
  email text,
  bundle text,
  scans integer,
  amount_usd numeric,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if (auth.jwt() ->> 'email') is distinct from (select admin_email from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;

  return query
    select co.id, co.user_id, u.email::text, co.bundle, co.scans, co.amount_usd, co.created_at
    from public.credit_orders co
    join auth.users u on u.id = co.user_id
    where co.status = 'pending'
      and co.created_at > now() - interval '48 hours'
    order by co.created_at asc;
end;
$$;
revoke all on function public.admin_list_pending_orders() from public;
revoke all on function public.admin_list_pending_orders() from public, anon, authenticated;

-- Same crediting logic as admin_credit_order() above, but gated by the
-- admin's own login (like the other admin_* functions) instead of the
-- shared secret, since this is a button the admin clicks themselves.
--
-- Returns the order row plus the buyer's email (joined from auth.users) so
-- the server can send a purchase receipt right after crediting — if you're
-- re-running this after the original version (which just returned
-- public.credit_orders), drop the old one first:
--   drop function if exists public.admin_mark_order_paid(uuid);
create or replace function public.admin_mark_order_paid(p_order_id uuid)
returns table (
  id uuid, user_id uuid, bundle text, scans int, amount_usd numeric,
  status text, created_at timestamptz, paid_at timestamptz, email text
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order public.credit_orders;
begin
  if (auth.jwt() ->> 'email') is distinct from (select admin_email from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;

  select * into v_order from public.credit_orders where id = p_order_id and status = 'pending';
  if not found then
    raise exception 'Order not found or already processed';
  end if;

  update public.credit_orders
    set status = 'paid', paid_at = now()
    where id = p_order_id
    returning * into v_order;

  insert into public.credit_balances (user_id, balance, updated_at)
  values (v_order.user_id, v_order.scans, now())
  on conflict (user_id) do update
    set balance = public.credit_balances.balance + v_order.scans,
        updated_at = now();

  return query
    select v_order.id, v_order.user_id, v_order.bundle, v_order.scans, v_order.amount_usd,
           v_order.status, v_order.created_at, v_order.paid_at, u.email::text
    from auth.users u where u.id = v_order.user_id;
end;
$$;
-- F-20: this email-only function is historical. Clients use the
-- server-secret admin_mark_order_paid_secure() wrapper instead.
revoke all on function public.admin_mark_order_paid(uuid)
  from public, anon, authenticated;

-- Manual credit adjustment for support cases (refunds, goodwill credits,
-- fixing a missed webhook) — admin-gated like the other admin_* functions.
-- Looks the user up by email, floors the resulting balance at 0 (never lets
-- an adjustment push someone negative), and logs itself to
-- admin_audit_log via admin_log_action's own table insert (requires
-- supabase/admin_audit_log.sql to already be run).
create or replace function public.admin_adjust_credits(p_email text, p_delta int, p_reason text default null)
returns table (user_id uuid, email text, new_balance int)
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid;
  v_balance int;
begin
  if (auth.jwt() ->> 'email') is distinct from (select admin_email from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;

  if p_delta = 0 then
    raise exception 'Delta must not be zero';
  end if;

  select id into v_user_id from auth.users where lower(auth.users.email) = lower(p_email) limit 1;
  if v_user_id is null then
    raise exception 'No user with that email';
  end if;

  insert into public.credit_balances (user_id, balance, updated_at)
  values (v_user_id, greatest(p_delta, 0), now())
  on conflict (user_id) do update
    set balance = greatest(public.credit_balances.balance + p_delta, 0),
        updated_at = now()
  returning balance into v_balance;

  insert into public.admin_audit_log (actor_email, action, detail)
  values (
    (auth.jwt() ->> 'email'),
    'adjust_credits',
    format('%s%s credits for %s (new balance: %s)%s',
      case when p_delta > 0 then '+' else '' end, p_delta, p_email, v_balance,
      case when p_reason is not null and p_reason <> '' then ' — ' || p_reason else '' end)
  );

  return query select v_user_id, p_email, v_balance;
end;
$$;
-- F-20: this email-only function is historical. Clients use the
-- server-secret admin_adjust_credits_secure() wrapper instead.
revoke all on function public.admin_adjust_credits(text, int, text)
  from public, anon, authenticated;
