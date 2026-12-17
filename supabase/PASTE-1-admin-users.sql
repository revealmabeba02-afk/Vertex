-- ==========================================================================
-- VERTEX PASTE #1 of 2  (run once, safe to re-run)
-- Supabase Dashboard -> SQL Editor -> New query -> paste ALL of this -> Run.
-- Then run PASTE #2 the same way.
--
-- Gives the admin Users table real data: every email WITH scans, credits,
-- paid, ban status, plus a working Ban/Unban button.
-- ==========================================================================

-- Run this once in Supabase: Dashboard -> SQL Editor -> New query -> paste -> Run.
-- (Safe to run again — IF NOT EXISTS / create or replace make it idempotent.)
--
-- Lets King suspend an abusive/fraudulent account (chargebacks, scam
-- signups) without deleting their data, and without a service_role key —
-- same pattern as every other admin_* function: Postgres checks the
-- caller's own JWT email, not a secret the client could replay.
--
-- No RLS policies are granted here on purpose (deny-all by default): this
-- table is only ever touched through the security-definer functions below,
-- same as free_scan_log.

create table if not exists public.user_bans (
  user_id uuid primary key references auth.users(id) on delete cascade,
  reason text,
  banned_at timestamptz not null default now()
);

alter table public.user_bans enable row level security;

-- Ban or unban a user by email. Banning inserts a row; unbanning removes it
-- (so "is this user banned" is just "does a row exist", checked inline by
-- use_scan() without a second round trip).
create or replace function public.admin_set_user_banned(p_email text, p_banned boolean, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid;
begin
  if (auth.jwt() ->> 'email') is distinct from (select admin_email from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;

  select id into v_user_id from auth.users where lower(auth.users.email) = lower(p_email) limit 1;
  if v_user_id is null then
    raise exception 'No user with that email';
  end if;

  if p_banned then
    insert into public.user_bans (user_id, reason, banned_at)
    values (v_user_id, p_reason, now())
    on conflict (user_id) do update set reason = excluded.reason, banned_at = now();
  else
    delete from public.user_bans where user_id = v_user_id;
  end if;

  insert into public.admin_audit_log (actor_email, action, detail)
  values (
    (auth.jwt() ->> 'email'),
    case when p_banned then 'ban_user' else 'unban_user' end,
    p_email || case when p_banned and p_reason is not null and p_reason <> '' then ' — ' || p_reason else '' end
  );
end;
$$;
-- F-20: this email-only function is historical. Clients use the
-- server-secret admin_set_user_banned_secure() wrapper instead.
revoke all on function public.admin_set_user_banned(text, boolean, text)
  from public, anon, authenticated;

-- admin_list_users() (admin_setup.sql) already lists everyone; this adds the
-- banned flag to that same listing so the admin page can show it without a
-- second query per row.
drop function if exists public.admin_list_users();
create or replace function public.admin_list_users()
returns table (
  id uuid,
  email text,
  full_name text,
  created_at timestamptz,
  last_sign_in_at timestamptz,
  banned boolean
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if (auth.jwt() ->> 'email') is distinct from (select admin_email from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;

  return query
    select
      u.id,
      u.email::text,
      coalesce(u.raw_user_meta_data ->> 'full_name', '')::text as full_name,
      u.created_at,
      u.last_sign_in_at,
      (b.user_id is not null) as banned
    from auth.users u
    left join public.user_bans b on b.user_id = u.id
    order by u.created_at desc
    limit 200;
end;
$$;
revoke all on function public.admin_list_users() from public;
revoke all on function public.admin_list_users() from public, anon, authenticated;

-- ============================================================================
-- Vertex F-20 — final admin, Q3 and direct-RPC security corrections
-- ============================================================================
-- REVIEW ONLY. Apply after f18_q2_lockdown.sql, f19_security_corrections.sql,
-- f19_billing_security.sql, credits_setup.sql, user_bans.sql, admin_audit_log.sql
-- and agent_money.sql.
--
-- Why this exists:
--   The Express routes gained a PIN, but the financial and user-ban RPCs still
--   trusted only auth.jwt()->>'email'. A stolen admin JWT could call them
--   directly through PostgREST and bypass the route PIN. The secure functions
--   below require both the owner email and the server-only credit secret.
--
--   Q3 can no longer be activated by a client. The setter is revoked and the
--   flag is forced off. Q3 remains off until ownership/quota/rate controls are
--   separately approved and implemented.
-- ============================================================================

begin;

create extension if not exists pgcrypto;

-- Rerun-safe in case f19_billing_security.sql is applied in the same window.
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

-- ---------------------------------------------------------------------------
-- 1. Financial admin: owner email + server-only credit secret
-- ---------------------------------------------------------------------------

create or replace function public.admin_mark_order_paid_secure(
  p_order_id uuid,
  p_secret text
)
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
  if (auth.jwt() ->> 'email') is distinct from
     (select admin_email from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;
  if public.billing_secret_ok(p_secret) is not true then
    raise exception 'Not authorized';
  end if;

  select * into v_order
  from public.credit_orders
  where id = p_order_id and status = 'pending'
  for update;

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

  insert into public.admin_audit_log (actor_email, action, detail)
  values ((auth.jwt() ->> 'email'), 'mark_order_paid', p_order_id::text);

  return query
    select v_order.id, v_order.user_id, v_order.bundle, v_order.scans,
           v_order.amount_usd, v_order.status, v_order.created_at,
           v_order.paid_at, u.email::text
    from auth.users u where u.id = v_order.user_id;
end;
$$;
revoke all on function public.admin_mark_order_paid_secure(uuid, text)
  from public, anon, authenticated;
grant execute on function public.admin_mark_order_paid_secure(uuid, text)
  to authenticated;

create or replace function public.admin_adjust_credits_secure(
  p_email text,
  p_delta int,
  p_reason text,
  p_secret text
)
returns table (user_id uuid, email text, new_balance int)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid;
  v_balance int;
begin
  if (auth.jwt() ->> 'email') is distinct from
     (select admin_email from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;
  if public.billing_secret_ok(p_secret) is not true then
    raise exception 'Not authorized';
  end if;
  if p_delta = 0 then
    raise exception 'Delta must not be zero';
  end if;

  select id into v_user_id
  from auth.users
  where lower(auth.users.email) = lower(p_email)
  limit 1;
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
revoke all on function public.admin_adjust_credits_secure(text, int, text, text)
  from public, anon, authenticated;
grant execute on function public.admin_adjust_credits_secure(text, int, text, text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 2. User ban/unban: owner email + server-only credit secret
-- ---------------------------------------------------------------------------

create or replace function public.admin_set_user_banned_secure(
  p_email text,
  p_banned boolean,
  p_reason text,
  p_secret text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid;
begin
  if (auth.jwt() ->> 'email') is distinct from
     (select admin_email from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;
  if public.billing_secret_ok(p_secret) is not true then
    raise exception 'Not authorized';
  end if;

  select id into v_user_id
  from auth.users
  where lower(auth.users.email) = lower(p_email)
  limit 1;
  if v_user_id is null then
    raise exception 'No user with that email';
  end if;

  if p_banned then
    insert into public.user_bans (user_id, reason, banned_at)
    values (v_user_id, p_reason, now())
    on conflict (user_id) do update
      set reason = excluded.reason, banned_at = now();
  else
    delete from public.user_bans where user_id = v_user_id;
  end if;

  insert into public.admin_audit_log (actor_email, action, detail)
  values (
    (auth.jwt() ->> 'email'),
    case when p_banned then 'ban_user' else 'unban_user' end,
    p_email || case when p_banned and p_reason is not null and p_reason <> ''
      then ' — ' || p_reason else '' end
  );
end;
$$;
revoke all on function public.admin_set_user_banned_secure(text, boolean, text, text)
  from public, anon, authenticated;
grant execute on function public.admin_set_user_banned_secure(text, boolean, text, text)
  to authenticated;

-- Remove the old email-only client paths. The functions stay for historical
-- review/owner use, but clients cannot execute them.
do $$
begin
  if to_regprocedure('public.admin_mark_order_paid(uuid)') is not null then
    execute 'revoke all on function public.admin_mark_order_paid(uuid) from public, anon, authenticated';
  end if;
  if to_regprocedure('public.admin_adjust_credits(text, int, text)') is not null then
    execute 'revoke all on function public.admin_adjust_credits(text, int, text) from public, anon, authenticated';
  end if;
  if to_regprocedure('public.admin_set_user_banned(text, boolean, text)') is not null then
    execute 'revoke all on function public.admin_set_user_banned(text, boolean, text) from public, anon, authenticated';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Q3 — keep it off and remove the client activation path
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'app_config'
      and column_name = 'q3_insight'
  ) then
    update public.app_config
      set q3_insight = false,
          updated_at = now()
      where id = 1;
  end if;
end $$;

do $$
begin
  if to_regprocedure('public.admin_set_q3_insight(boolean)') is not null then
    execute 'revoke all on function public.admin_set_q3_insight(boolean) from public, anon, authenticated';
  end if;
end $$;

commit;

-- Evidence only; no secret values.
select
  to_regprocedure('public.admin_mark_order_paid_secure(uuid, text)') is not null as mark_paid_secure,
  to_regprocedure('public.admin_adjust_credits_secure(text, int, text, text)') is not null as adjust_credits_secure,
  to_regprocedure('public.admin_set_user_banned_secure(text, boolean, text, text)') is not null as user_ban_secure;

-- Vertex admin enrichment: per-user scan counts + live credit balance.
-- Run once in Supabase: Dashboard → SQL Editor → paste → Run.
-- Idempotent (create or replace). Safe to re-run.
--
-- Adds ONE secure read RPC used by GET /api/admin/users. It follows the same
-- security pattern as every other admin_*_secure function: SECURITY DEFINER,
-- and it re-checks BOTH the caller's admin email and the server-only billing
-- secret via public.admin_secure_ok(p_secret). A stolen admin JWT alone cannot
-- read another user's counts or balance.
--
-- Dependencies (must already exist):
--   public.admin_secure_ok(text)          -> f21_final_blocker_corrections.sql
--   public.scan_history.source text       -> credits_setup.sql / f22_whop_removal.sql
--   public.credit_balances.balance int    -> credits_setup.sql
--   public.user_bans                       -> user_bans.sql (banned flag lives there)

create or replace function public.admin_user_usage_secure(p_secret text)
returns table (
  user_id uuid,
  pair_scans bigint,
  image_scans bigint,
  balance integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if public.admin_secure_ok(p_secret) is not true then
    raise exception 'Not authorized';
  end if;

  return query
    select
      a.id as user_id,
      coalesce(count(*) filter (where s.source = 'pair'), 0)::bigint as pair_scans,
      coalesce(count(*) filter (where s.source = 'image'), 0)::bigint as image_scans,
      coalesce(cb.balance, 0) as balance
    from auth.users a
    left join public.scan_history s on s.user_id = a.id
    left join public.credit_balances cb on cb.user_id = a.id
    group by a.id, cb.balance
    order by a.created_at desc
    limit 200;
end;
$$;

revoke all on function public.admin_user_usage_secure(text)
  from public, anon, authenticated;
grant execute on function public.admin_user_usage_secure(text)
  to authenticated;
