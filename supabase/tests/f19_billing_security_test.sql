-- ============================================================================
-- F-19 billing / refund verification (staging only)
-- ============================================================================
-- Run after supabase/f19_billing_security.sql. Uses dummy UUIDs and rolls back.
-- It never prints a secret and never creates a real balance.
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

  if not (select relrowsecurity from pg_class where oid = 'public.scan_charge_log'::regclass) then
    raise exception 'scan_charge_log RLS is disabled';
  end if;
  if has_table_privilege('authenticated', 'public.scan_charge_log', 'SELECT') then
    raise exception 'authenticated can read scan_charge_log';
  end if;
  if has_table_privilege('anon', 'public.scan_charge_log', 'SELECT') then
    raise exception 'anon can read scan_charge_log';
  end if;

  if pg_get_functiondef('public.use_scan(text, text)'::regprocedure) !~* 'scan_charge_log' then
    raise exception 'use_scan does not write scan_charge_log';
  end if;
  if pg_get_functiondef('public.use_scan(text, text)'::regprocedure) !~* 'charge_id' then
    raise exception 'use_scan does not return charge_id';
  end if;
  if pg_get_functiondef('public.use_scan(text, text)'::regprocedure) !~* 'request_key' then
    raise exception 'use_scan has no durable request-key idempotency';
  end if;
  if pg_get_functiondef('public.use_scan(text, text)'::regprocedure) !~* 'lease_until' then
    raise exception 'use_scan has no lease';
  end if;
  if pg_get_functiondef('public.use_scan(text, text)'::regprocedure) !~* 'pg_advisory_xact_lock' then
    raise exception 'use_scan has no concurrent-retry lock';
  end if;

  if to_regprocedure('public.use_scan()') is not null then
    raise exception 'legacy no-argument use_scan still exists';
  end if;
  if to_regprocedure('public.use_scan(text)') is not null then
    raise exception 'legacy one-argument use_scan still exists';
  end if;

  if has_function_privilege('authenticated', 'public.save_scan_result(uuid, jsonb, text, text)', 'EXECUTE') is not true then
    raise exception 'server role cannot execute save_scan_result';
  end if;
  if has_function_privilege('authenticated', 'public.get_scan_state(uuid)', 'EXECUTE') is not true then
    raise exception 'authenticated cannot read their own scan state';
  end if;
  if has_table_privilege('authenticated', 'public.scan_recovery_log', 'SELECT') then
    raise exception 'authenticated can read scan_recovery_log';
  end if;

  if has_function_privilege('authenticated', 'public.refund_scan_secure(uuid, uuid, text)', 'EXECUTE') is not true then
    raise exception 'authenticated cannot execute refund_scan_secure';
  end if;
  if pg_get_functiondef('public.refund_scan_secure(uuid, uuid, text)'::regprocedure) !~* 'refunded_at' then
    raise exception 'refund_scan_secure does not mark refunded_at';
  end if;
  if pg_get_functiondef('public.refund_scan_secure(uuid, uuid, text)'::regprocedure) !~* 'for update' then
    raise exception 'refund_scan_secure does not lock the charge';
  end if;

  if has_function_privilege('anon', 'public.mark_scan_charge_completed(uuid, text)', 'EXECUTE') is not true then
    raise exception 'server role cannot execute mark_scan_charge_completed';
  end if;
  if has_function_privilege('anon', 'public.recover_orphaned_scan_charges(text)', 'EXECUTE') is not true then
    raise exception 'server role cannot execute recover_orphaned_scan_charges';
  end if;
  if has_function_privilege('authenticated', 'public.billing_secret_ok(text)', 'EXECUTE') then
    raise exception 'authenticated can execute billing_secret_ok';
  end if;

  select money_secret into v_secret from public.agent_config where id = 1;
  if v_secret is null or length(v_secret) < 24 then
    raise exception 'agent_config secret is missing or too short';
  end if;

  denied := false;
  begin
    perform public.refund_scan_secure(
      '00000000-0000-0000-0000-000000000000'::uuid,
      '00000000-0000-0000-0000-000000000000'::uuid,
      'wrong-secret'
    );
  exception when others then
    if sqlerrm ilike '%Not authorized%' then denied := true; else raise; end if;
  end;
  if not denied then
    raise exception 'refund_scan_secure accepted a wrong secret';
  end if;

  -- A correct secret must pass authorization and then fail on the missing
  -- charge, proving the secret path without touching a real balance.
  denied := false;
  begin
    perform public.refund_scan_secure(
      '00000000-0000-0000-0000-000000000000'::uuid,
      '00000000-0000-0000-0000-000000000000'::uuid,
      v_secret
    );
  exception when others then
    if sqlerrm ilike '%Charge not found%' then denied := true; else raise; end if;
  end;
  if not denied then
    raise exception 'refund_scan_secure did not reach the missing-charge check';
  end if;
end $$;

rollback;
