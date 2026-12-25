-- VERTEX LIVE LOCKDOWN CHUNK 5/6 (secret-free, transactional) from f21_final_blocker_corrections.sql
-- ============================================================================
-- Vertex F-21 — final blocker corrections: admin read gate
-- ============================================================================
-- REVIEW ONLY. Apply after F-20 and after agent_money.sql/admin_audit_log.sql.
--
-- The HTTP admin routes already require entry+PIN, but a stolen admin JWT
-- could still call the read functions directly through PostgREST. These
-- wrappers require the server-only credit secret and the admin identity from
-- agent_config, and the old read functions are revoked from clients.
-- ============================================================================

begin;

-- Durable claim/order idempotency. A retried claim with the same client key
-- returns the existing order instead of creating a second pending order.
alter table public.credit_orders
  add column if not exists idempotency_key text;
create unique index if not exists credit_orders_user_idempotency_idx
  on public.credit_orders (user_id, idempotency_key)
  where idempotency_key is not null;

drop function if exists public.create_credit_order_idempotent(text, text);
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

drop function if exists public.admin_secure_ok(text);
create or replace function public.admin_secure_ok(p_secret text)
returns boolean
language sql
security definer
set search_path = public, pg_temp
stable
as $$
  select (auth.jwt() ->> 'email') = (select admin_email from public.agent_config where id = 1)
     and public.billing_secret_ok(p_secret);
$$;
revoke all on function public.admin_secure_ok(text)
  from public, anon, authenticated;

drop function if exists public.admin_list_users_secure(text);
create or replace function public.admin_list_users_secure(p_secret text)
returns setof jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if public.admin_secure_ok(p_secret) is not true then raise exception 'Not authorized'; end if;
  return query select to_jsonb(t) from public.admin_list_users() t;
end; $$;
revoke all on function public.admin_list_users_secure(text) from public, anon, authenticated;
grant execute on function public.admin_list_users_secure(text) to authenticated;

drop function if exists public.admin_list_buyers_secure(text, integer);
create or replace function public.admin_list_buyers_secure(p_secret text, p_limit integer default 200)
returns setof jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if public.admin_secure_ok(p_secret) is not true then raise exception 'Not authorized'; end if;
  return query select to_jsonb(t) from public.admin_list_buyers(p_limit) t;
end; $$;
revoke all on function public.admin_list_buyers_secure(text, integer) from public, anon, authenticated;
grant execute on function public.admin_list_buyers_secure(text, integer) to authenticated;

drop function if exists public.admin_list_support_messages_secure(text);
create or replace function public.admin_list_support_messages_secure(p_secret text)
returns setof jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if public.admin_secure_ok(p_secret) is not true then raise exception 'Not authorized'; end if;
  return query select to_jsonb(t) from public.admin_list_support_messages() t;
end; $$;
revoke all on function public.admin_list_support_messages_secure(text) from public, anon, authenticated;
grant execute on function public.admin_list_support_messages_secure(text) to authenticated;

drop function if exists public.admin_list_feedback_secure(text);
create or replace function public.admin_list_feedback_secure(p_secret text)
returns setof jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if public.admin_secure_ok(p_secret) is not true then raise exception 'Not authorized'; end if;
  return query select to_jsonb(t) from public.admin_list_feedback() t;
end; $$;
revoke all on function public.admin_list_feedback_secure(text) from public, anon, authenticated;
grant execute on function public.admin_list_feedback_secure(text) to authenticated;

drop function if exists public.admin_list_broker_accounts_secure(text);
create or replace function public.admin_list_broker_accounts_secure(p_secret text)
returns setof jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if public.admin_secure_ok(p_secret) is not true then raise exception 'Not authorized'; end if;
  return query select to_jsonb(t) from public.admin_list_broker_accounts() t;
end; $$;
revoke all on function public.admin_list_broker_accounts_secure(text) from public, anon, authenticated;
grant execute on function public.admin_list_broker_accounts_secure(text) to authenticated;

drop function if exists public.admin_get_audit_log_secure(text, integer);
create or replace function public.admin_get_audit_log_secure(p_secret text, p_limit integer default 100)
returns setof jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if public.admin_secure_ok(p_secret) is not true then raise exception 'Not authorized'; end if;
  return query select to_jsonb(t) from public.admin_get_audit_log(p_limit) t;
end; $$;
revoke all on function public.admin_get_audit_log_secure(text, integer) from public, anon, authenticated;
grant execute on function public.admin_get_audit_log_secure(text, integer) to authenticated;

drop function if exists public.admin_recent_scans_secure(text, integer);
create or replace function public.admin_recent_scans_secure(p_secret text, p_limit integer default 100)
returns setof jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if public.admin_secure_ok(p_secret) is not true then raise exception 'Not authorized'; end if;
  return query select to_jsonb(t) from public.admin_recent_scans(p_limit) t;
end; $$;
revoke all on function public.admin_recent_scans_secure(text, integer) from public, anon, authenticated;
grant execute on function public.admin_recent_scans_secure(text, integer) to authenticated;

drop function if exists public.admin_list_pending_orders_secure(text);
create or replace function public.admin_list_pending_orders_secure(p_secret text)
returns setof jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if public.admin_secure_ok(p_secret) is not true then raise exception 'Not authorized'; end if;
  return query select to_jsonb(t) from public.admin_list_pending_orders() t;
end; $$;
revoke all on function public.admin_list_pending_orders_secure(text) from public, anon, authenticated;
grant execute on function public.admin_list_pending_orders_secure(text) to authenticated;

drop function if exists public.admin_paid_summary_secure(text);
create or replace function public.admin_paid_summary_secure(p_secret text)
returns setof jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if public.admin_secure_ok(p_secret) is not true then raise exception 'Not authorized'; end if;
  return query select to_jsonb(t) from public.admin_paid_summary() t;
end; $$;
revoke all on function public.admin_paid_summary_secure(text) from public, anon, authenticated;
grant execute on function public.admin_paid_summary_secure(text) to authenticated;

-- Revoke the inner read functions from clients. SECURITY DEFINER wrappers and
-- agent_money() run as the owner and can still call them.
do $$
declare
  r record;
begin
  if to_regprocedure('public.admin_list_users()') is not null then
    execute 'revoke all on function public.admin_list_users() from public, anon, authenticated';
  end if;
  if to_regprocedure('public.admin_list_buyers(integer)') is not null then
    execute 'revoke all on function public.admin_list_buyers(integer) from public, anon, authenticated';
  end if;
  if to_regprocedure('public.admin_list_support_messages()') is not null then
    execute 'revoke all on function public.admin_list_support_messages() from public, anon, authenticated';
  end if;
  if to_regprocedure('public.admin_list_feedback()') is not null then
    execute 'revoke all on function public.admin_list_feedback() from public, anon, authenticated';
  end if;
  if to_regprocedure('public.admin_list_broker_accounts()') is not null then
    execute 'revoke all on function public.admin_list_broker_accounts() from public, anon, authenticated';
  end if;
  if to_regprocedure('public.admin_get_audit_log(integer)') is not null then
    execute 'revoke all on function public.admin_get_audit_log(integer) from public, anon, authenticated';
  end if;
  if to_regprocedure('public.admin_recent_scans(integer)') is not null then
    execute 'revoke all on function public.admin_recent_scans(integer) from public, anon, authenticated';
  end if;
  if to_regprocedure('public.admin_list_pending_orders()') is not null then
    execute 'revoke all on function public.admin_list_pending_orders() from public, anon, authenticated';
  end if;
  if to_regprocedure('public.admin_paid_summary()') is not null then
    execute 'revoke all on function public.admin_paid_summary() from public, anon, authenticated';
  end if;

  -- The server no longer calls maintenance until a reviewed secure wrapper
  -- exists. Revoke every overload so a stolen admin JWT cannot toggle it.
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and p.proname in ('admin_set_maintenance', 'admin_user_scan_counts')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
  end loop;

  -- Exact-signature revokes miss a differently-shaped overload. Sweep every
  -- overload of the retired refund, admin-write, support and Q3 paths.
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and p.proname in (
        'refund_scan',
        'refund_credit',
        'admin_mark_order_paid',
        'admin_adjust_credits',
        'admin_set_user_banned',
        'admin_set_q3_insight',
        'admin_reply_support_message',
        'system_set_feedback_reply',
        'system_set_ai_reply'
      )
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
  end loop;
end $$;

commit;
