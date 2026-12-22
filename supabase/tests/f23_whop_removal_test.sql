-- ============================================================================
-- F-23 Whop removal verification (staging only)
-- ============================================================================
-- Run after supabase/f22_whop_removal.sql. Rolls back. Never prints a secret
-- and never returns customer data; it uses a disposable auth user.
-- ============================================================================

begin;

do $$
declare
  v_user uuid := gen_random_uuid();
  v_email text := 'f23-test-' || replace(v_user::text, '-', '') || '@example.invalid';
  v_secret text;
  v_result jsonb;
  v_balance integer;
  v_source text;
  v_count integer;
begin
  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'whop_credit_by_email'
  ) then
    raise exception 'whop_credit_by_email still exists after F-22';
  end if;
  if to_regprocedure('public.credit_order_by_email(text, text, integer, numeric, text, text)') is null then
    raise exception 'neutral credit_order_by_email is missing';
  end if;
  if to_regprocedure('public.manual_credit_by_email(text, text, integer, numeric, text, text)') is null then
    raise exception 'manual credit wrapper is missing';
  end if;
  if pg_get_functiondef('public.manual_credit_by_email(text, text, integer, numeric, text, text)'::regprocedure)
       ~* 'whop_credit_by_email' then
    raise exception 'manual wrapper still calls the retired Whop function';
  end if;
  if pg_get_functiondef('public.peach_credit_by_email(text, text, integer, numeric, text, text)'::regprocedure)
       ~* 'whop_credit_by_email' then
    raise exception 'peach wrapper still calls the retired Whop function';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'credit_orders'
      and column_name = 'external_id'
  ) then
    raise exception 'credit_orders.external_id is missing';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'credit_orders'
      and column_name = 'source'
  ) then
    raise exception 'credit_orders.source is missing';
  end if;

  select money_secret into v_secret from public.agent_config where id = 1;
  if v_secret is null or length(v_secret) < 24 then
    raise exception 'agent_config secret is missing or too short';
  end if;

  insert into auth.users
    (id, email, encrypted_password, email_confirmed_at, created_at, updated_at)
  values
    (v_user, v_email, crypt('f23-test-password', gen_salt('bf')), now(), now(), now());

  -- Historical rows are records, not an active integration: create one and
  -- verify the neutral fulfilment path never deletes or rewrites it.
  insert into public.credit_orders
    (user_id, bundle, scans, amount_usd, status, paid_at, external_id, source)
  values
    (v_user, 'quick', 10, 4.99, 'paid', now(), 'f23-historical-whop', 'whop');

  v_result := public.credit_order_by_email(
    v_email, 'quick', 10, 4.99, 'f23-external-1', v_secret
  );
  if (v_result ->> 'already_processed')::boolean is true then
    raise exception 'first neutral credit was incorrectly marked duplicate';
  end if;
  select balance into v_balance from public.credit_balances where user_id = v_user;
  if v_balance <> 10 then
    raise exception 'neutral credit gave % scans (expected 10)', v_balance;
  end if;

  -- Same external payment id cannot credit twice.
  v_result := public.credit_order_by_email(
    v_email, 'quick', 10, 4.99, 'f23-external-1', v_secret
  );
  if (v_result ->> 'already_processed')::boolean is not true then
    raise exception 'duplicate external id was credited twice';
  end if;
  select balance into v_balance from public.credit_balances where user_id = v_user;
  if v_balance <> 10 then
    raise exception 'duplicate neutral credit changed balance to %', v_balance;
  end if;

  -- The manual label wrapper still works and labels the order correctly.
  v_result := public.manual_credit_by_email(
    v_email, 'quick', 10, 4.99, 'f23-external-2', v_secret
  );
  select source into v_source
  from public.credit_orders
  where external_id = 'f23-external-2';
  if v_source <> 'manual' then
    raise exception 'manual wrapper labelled the order %', v_source;
  end if;

  select count(*) into v_count
  from public.credit_orders
  where user_id = v_user and external_id = 'f23-historical-whop' and source = 'whop';
  if v_count <> 1 then
    raise exception 'historical whop-labelled order was removed or rewritten';
  end if;
end $$;

rollback;
