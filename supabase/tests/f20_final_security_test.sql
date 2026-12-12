-- ============================================================================
-- F-20 final admin / Q3 security verification (staging only)
-- ============================================================================
-- Run after supabase/f20_final_security_corrections.sql. Uses dummy UUIDs and
-- rolls back. It never prints a secret and never changes a real account.
-- ============================================================================

begin;

do $$
declare
  v_secret text;
  v_admin_email text;
  v_user uuid := gen_random_uuid();
  v_email text := 'f20-test-' || replace(gen_random_uuid()::text, '-', '') || '@example.invalid';
  v_order_id uuid;
  v_balance integer;
  v_audit integer;
  v_row record;
  denied boolean;
begin
  -- Old email-only financial paths must not be callable by clients.
  if to_regprocedure('public.admin_mark_order_paid(uuid)') is not null then
    if has_function_privilege('anon', 'public.admin_mark_order_paid(uuid)', 'EXECUTE') then
      raise exception 'anon can execute old admin_mark_order_paid';
    end if;
    if has_function_privilege('authenticated', 'public.admin_mark_order_paid(uuid)', 'EXECUTE') then
      raise exception 'authenticated can execute old admin_mark_order_paid';
    end if;
  end if;

  if to_regprocedure('public.admin_adjust_credits(text, int, text)') is not null then
    if has_function_privilege('authenticated', 'public.admin_adjust_credits(text, int, text)', 'EXECUTE') then
      raise exception 'authenticated can execute old admin_adjust_credits';
    end if;
  end if;

  if to_regprocedure('public.admin_set_user_banned(text, boolean, text)') is not null then
    if has_function_privilege('authenticated', 'public.admin_set_user_banned(text, boolean, text)', 'EXECUTE') then
      raise exception 'authenticated can execute old admin_set_user_banned';
    end if;
  end if;

  if has_function_privilege('authenticated', 'public.admin_mark_order_paid_secure(uuid, text)', 'EXECUTE') is not true then
    raise exception 'authenticated cannot execute mark-paid secure wrapper';
  end if;
  if has_function_privilege('authenticated', 'public.admin_adjust_credits_secure(text, int, text, text)', 'EXECUTE') is not true then
    raise exception 'authenticated cannot execute adjust-credits secure wrapper';
  end if;
  if has_function_privilege('authenticated', 'public.admin_set_user_banned_secure(text, boolean, text, text)', 'EXECUTE') is not true then
    raise exception 'authenticated cannot execute user-ban secure wrapper';
  end if;

  if pg_get_functiondef('public.admin_mark_order_paid_secure(uuid, text)'::regprocedure)
       !~* 'billing_secret_ok' then
    raise exception 'mark-paid secure wrapper does not check billing_secret_ok';
  end if;
  if pg_get_functiondef('public.admin_adjust_credits_secure(text, int, text, text)'::regprocedure)
       !~* 'billing_secret_ok' then
    raise exception 'adjust-credits secure wrapper does not check billing_secret_ok';
  end if;
  if pg_get_functiondef('public.admin_set_user_banned_secure(text, boolean, text, text)'::regprocedure)
       !~* 'billing_secret_ok' then
    raise exception 'user-ban secure wrapper does not check billing_secret_ok';
  end if;

  -- Q3 cannot be activated by a client.
  if to_regprocedure('public.admin_set_q3_insight(boolean)') is not null then
    if has_function_privilege('authenticated', 'public.admin_set_q3_insight(boolean)', 'EXECUTE') then
      raise exception 'authenticated can execute admin_set_q3_insight';
    end if;
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'app_config'
      and column_name = 'q3_insight'
  ) then
    if exists (select 1 from public.app_config where id = 1 and q3_insight = true) then
      raise exception 'Q3 flag is on';
    end if;
  end if;

  select money_secret into v_secret from public.agent_config where id = 1;
  if v_secret is null or length(v_secret) < 24 then
    raise exception 'agent_config secret is missing or too short';
  end if;
  select admin_email into v_admin_email from public.agent_config where id = 1;
  if v_admin_email is null or length(v_admin_email) < 3 then
    raise exception 'agent_config.admin_email is missing';
  end if;

  perform set_config('request.jwt.claims',
    json_build_object('email', v_admin_email, 'role', 'authenticated')::text, true);

  denied := false;
  begin
    perform public.admin_mark_order_paid_secure(
      '00000000-0000-0000-0000-000000000000'::uuid, 'wrong-secret');
  exception when others then
    if sqlerrm ilike '%Not authorized%' then denied := true; else raise; end if;
  end;
  if not denied then
    raise exception 'mark-paid secure wrapper accepted a wrong secret';
  end if;

  denied := false;
  begin
    perform public.admin_mark_order_paid_secure(
      '00000000-0000-0000-0000-000000000000'::uuid, v_secret);
  exception when others then
    if sqlerrm ilike '%Order not found%' then denied := true; else raise; end if;
  end;
  if not denied then
    raise exception 'mark-paid secure wrapper did not reach the missing-order check';
  end if;

  denied := false;
  begin
    perform public.admin_adjust_credits_secure(
      'f20-no-user@example.invalid', 1, null::text, v_secret);
  exception when others then
    if sqlerrm ilike '%No user with that email%' then denied := true; else raise; end if;
  end;
  if not denied then
    raise exception 'adjust-credits secure wrapper did not reach the missing-user check';
  end if;

  denied := false;
  begin
    perform public.admin_set_user_banned_secure(
      'f20-no-user@example.invalid', true, 'test', v_secret);
  exception when others then
    if sqlerrm ilike '%No user with that email%' then denied := true; else raise; end if;
  end;
  if not denied then
    raise exception 'user-ban secure wrapper did not reach the missing-user check';
  end if;

  -- Positive path: a disposable user and pending order go through the real
  -- secure wrappers, audit rows are written, and the second mark-paid is
  -- refused. Everything rolls back at the end.
  insert into auth.users
    (id, email, encrypted_password, email_confirmed_at, created_at, updated_at)
  values
    (v_user, v_email, crypt('f20-test-password', gen_salt('bf')), now(), now(), now());

  insert into public.credit_orders
    (user_id, bundle, scans, amount_usd, status)
  values
    (v_user, 'quick', 10, 4.99, 'pending')
  returning id into v_order_id;

  select * into v_row
  from public.admin_mark_order_paid_secure(v_order_id, v_secret);
  if v_row.status <> 'paid' or v_row.user_id is distinct from v_user then
    raise exception 'secure mark-paid did not pay the disposable order';
  end if;
  select balance into v_balance
  from public.credit_balances where user_id = v_user;
  if v_balance <> 10 then
    raise exception 'secure mark-paid credited % scans (expected 10)', v_balance;
  end if;

  denied := false;
  begin
    perform public.admin_mark_order_paid_secure(v_order_id, v_secret);
  exception when others then
    if sqlerrm ilike '%already processed%' then denied := true; else raise; end if;
  end;
  if not denied then
    raise exception 'same order was marked paid twice';
  end if;

  select * into v_row
  from public.admin_adjust_credits_secure(v_email, 5, 'f20 positive test', v_secret);
  if v_row.new_balance <> 15 then
    raise exception 'secure credit adjustment returned % (expected 15)', v_row.new_balance;
  end if;
  select * into v_row
  from public.admin_adjust_credits_secure(v_email, -3, 'f20 positive test', v_secret);
  if v_row.new_balance <> 12 then
    raise exception 'secure credit adjustment returned % (expected 12)', v_row.new_balance;
  end if;

  perform public.admin_set_user_banned_secure(v_email, true, 'f20 positive test', v_secret);
  if not exists (select 1 from public.user_bans where user_id = v_user) then
    raise exception 'secure user ban did not create a ban row';
  end if;
  perform public.admin_set_user_banned_secure(v_email, false, null, v_secret);
  if exists (select 1 from public.user_bans where user_id = v_user) then
    raise exception 'secure user unban did not remove the ban row';
  end if;

  select count(*) into v_audit
  from public.admin_audit_log
  where actor_email = v_admin_email and created_at >= now() - interval '5 minutes';
  if v_audit < 5 then
    raise exception 'secure admin actions wrote % audit rows (expected at least 5)', v_audit;
  end if;
end $$;

rollback;
