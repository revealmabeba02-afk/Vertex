-- ============================================================================
-- F-21 admin read gate verification (staging only)
-- ============================================================================
-- Run after supabase/f21_final_blocker_corrections.sql. Rolls back. Never
-- prints a secret and never returns PII to the caller; counts only.
-- ============================================================================

begin;

do $$
declare
  v_secret text;
  v_count bigint;
  denied boolean;
  r record;
begin
  -- Every high-PII inner read, plus every maintenance/scan-count overload,
  -- must be non-executable by a client role. Only the secure wrappers remain.
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and p.proname in (
        'admin_list_users',
        'admin_list_support_messages',
        'admin_list_buyers',
        'admin_get_audit_log',
        'admin_recent_scans',
        'admin_list_feedback',
        'admin_list_broker_accounts',
        'admin_list_pending_orders',
        'admin_paid_summary',
        'admin_set_maintenance',
        'admin_user_scan_counts'
      )
  loop
    if has_function_privilege('authenticated', r.sig, 'EXECUTE') then
      raise exception 'authenticated can call inner %', r.sig;
    end if;
  end loop;

  -- Retired refund, admin-write, support and Q3 paths: every overload must be
  -- closed to both client roles.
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
    if has_function_privilege('anon', r.sig, 'EXECUTE')
       or has_function_privilege('authenticated', r.sig, 'EXECUTE') then
      raise exception 'client role can call retired %', r.sig;
    end if;
  end loop;

  if has_function_privilege('authenticated', 'public.admin_list_users_secure(text)', 'EXECUTE') is not true then
    raise exception 'authenticated cannot call the secure users wrapper';
  end if;
  if has_function_privilege('authenticated', 'public.admin_list_support_messages_secure(text)', 'EXECUTE') is not true then
    raise exception 'authenticated cannot call the secure support wrapper';
  end if;
  if has_function_privilege('authenticated', 'public.admin_secure_ok(text)', 'EXECUTE') then
    raise exception 'authenticated can call admin_secure_ok';
  end if;
  if has_function_privilege('authenticated', 'public.create_credit_order_idempotent(text, text)', 'EXECUTE') is not true then
    raise exception 'authenticated cannot call the durable credit-order helper';
  end if;
  if has_function_privilege('authenticated', 'public.billing_secret_ok(text)', 'EXECUTE') then
    raise exception 'authenticated can call billing_secret_ok';
  end if;

  select money_secret into v_secret from public.agent_config where id = 1;
  if v_secret is null or length(v_secret) < 24 then
    raise exception 'agent_config secret is missing or too short';
  end if;

  -- Customer email, even with the correct server secret, is denied.
  perform set_config('request.jwt.claims',
    '{"email":"f21-customer@example.invalid","role":"authenticated"}', true);
  denied := false;
  begin
    perform count(*) from public.admin_list_users_secure(v_secret);
  exception when others then
    if sqlerrm ilike '%Not authorized%' then denied := true; else raise; end if;
  end;
  if not denied then
    raise exception 'customer passed the secure admin users wrapper';
  end if;

  -- Admin email + wrong secret is denied.
  perform set_config('request.jwt.claims',
    json_build_object(
      'email', (select admin_email from public.agent_config where id = 1),
      'role', 'authenticated'
    )::text, true);
  denied := false;
  begin
    perform count(*) from public.admin_list_users_secure('wrong-secret');
  exception when others then
    if sqlerrm ilike '%Not authorized%' then denied := true; else raise; end if;
  end;
  if not denied then
    raise exception 'secure admin users wrapper accepted a wrong secret';
  end if;

  -- Admin email + correct secret reaches the inner function; count only.
  select count(*) into v_count from public.admin_list_users_secure(v_secret);
  if v_count is null then
    raise exception 'secure admin users wrapper returned no count';
  end if;

  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'admin_list_users_secure'
      and p.proconfig::text ~* 'search_path=.*pg_temp'
  ) then
    raise exception 'admin_list_users_secure has no safe search_path';
  end if;
end $$;

rollback;
