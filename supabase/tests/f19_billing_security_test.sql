-- ============================================================================
-- F-19 billing security verification (staging only)
-- ============================================================================
-- Run after supabase/f19_billing_security.sql. Uses a dummy UUID and rolls
-- back. It never prints a secret and never creates a real balance.
-- ============================================================================

begin;

do $$
declare
  v_secret text;
  denied boolean;
begin
  if to_regprocedure('public.refund_scan(text)') is not null then
    if has_function_privilege('anon', 'public.refund_scan(text)', 'EXECUTE') then
      raise exception 'anon can execute refund_scan';
    end if;
    if has_function_privilege('authenticated', 'public.refund_scan(text)', 'EXECUTE') then
      raise exception 'authenticated can execute refund_scan';
    end if;
  end if;

  if to_regprocedure('public.refund_credit()') is not null then
    if has_function_privilege('anon', 'public.refund_credit()', 'EXECUTE') then
      raise exception 'anon can execute refund_credit';
    end if;
    if has_function_privilege('authenticated', 'public.refund_credit()', 'EXECUTE') then
      raise exception 'authenticated can execute refund_credit';
    end if;
  end if;

  if has_function_privilege('anon', 'public.refund_scan_secure(uuid, text, text)', 'EXECUTE') is not true then
    raise exception 'server role cannot execute refund_scan_secure';
  end if;

  if pg_get_functiondef('public.refund_scan_secure(uuid, text, text)'::regprocedure)
       !~* 'money_secret' then
    raise exception 'refund_scan_secure does not check agent_config';
  end if;

  select money_secret into v_secret from public.agent_config where id = 1;
  if v_secret is null or length(v_secret) < 24 then
    raise exception 'agent_config secret is missing or too short';
  end if;

  denied := false;
  begin
    perform public.refund_scan_secure(
      '00000000-0000-0000-0000-000000000000'::uuid,
      'paid',
      'wrong-secret'
    );
  exception when others then
    if sqlerrm ilike '%Not authorized%' then denied := true; else raise; end if;
  end;
  if not denied then
    raise exception 'refund_scan_secure accepted a wrong secret';
  end if;
end $$;

rollback;
