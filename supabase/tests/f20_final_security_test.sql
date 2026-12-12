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

  perform set_config('request.jwt.claims',
    '{"email":"revealmabeba02@gmail.com","role":"authenticated"}', true);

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
end $$;

rollback;
