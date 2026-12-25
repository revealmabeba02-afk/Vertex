-- ============================================================================
-- F-18 staging verification — pre-F-19 only
-- ============================================================================
-- HISTORICAL ONLY. This test exercises the pre-F-19 email-only sender and is
-- not runnable against the current support_setup.sql (which no longer creates
-- it). Do not use it as current security proof. Use
-- f19_security_corrections_test.sql, f19_billing_security_test.sql and
-- f20_final_security_test.sql instead.
-- This file is a read-only assertion suite except for temporary JWT claim
-- settings inside a transaction. It does not delete or edit customer data.
--
-- Run after:
--   supabase/support_setup.sql
--   supabase/q2_autopilot.sql
--   supabase/f18_q2_lockdown.sql
--
-- It verifies:
--   * support private suggestion column exists
--   * customers cannot select ai_suggestion
--   * customers can still select the visible reply columns
--   * system_set_ai_reply is suggestion-only
--   * support_secret_ok is not client-executable
--   * feedback reply RPC is not client-executable if present
--   * a non-admin cannot call the owner reply function
--   * Q2 is off
--   * Q3 is off when its column exists
-- ============================================================================

begin;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'support_messages'
      and column_name = 'ai_suggestion'
  ) then
    raise exception 'support_messages.ai_suggestion is missing';
  end if;

  if has_column_privilege('authenticated', 'public.support_messages', 'ai_suggestion', 'SELECT') then
    raise exception 'authenticated can still select ai_suggestion';
  end if;

  if not has_column_privilege('authenticated', 'public.support_messages', 'reply', 'SELECT') then
    raise exception 'authenticated lost access to reply';
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'support_messages'
      and policyname = 'read own support messages'
  ) then
    raise exception 'support_messages RLS policy is missing';
  end if;

  -- Hardened state (F-19/F-21): system_set_ai_reply is only callable by
  -- service_role/postgres. Anon and authenticated must NOT execute it.
  -- (This test is HISTORICAL ONLY; see f19_security_corrections_test.sql.)
  if has_function_privilege('anon', 'public.system_set_ai_reply(uuid, text, text, text)', 'EXECUTE') then
    raise exception 'anon can still execute system_set_ai_reply (should be revoked)';
  end if;

  if pg_get_functiondef('public.system_set_ai_reply(uuid, text, text, text)'::regprocedure)
       ~* 'set[[:space:]]+reply[[:space:]]*=' then
    raise exception 'system_set_ai_reply can still write the visible reply';
  end if;

  if pg_get_functiondef('public.system_set_ai_reply(uuid, text, text, text)'::regprocedure)
       ~* 'replied_by[[:space:]]*=[[:space:]]*''ai''' then
    raise exception 'system_set_ai_reply can still mark an AI reply sent';
  end if;

  if has_function_privilege('anon', 'public.support_secret_ok(text)', 'EXECUTE') then
    raise exception 'anon can execute support_secret_ok';
  end if;

  if has_function_privilege('authenticated', 'public.support_secret_ok(text)', 'EXECUTE') then
    raise exception 'authenticated can execute support_secret_ok';
  end if;

  if to_regprocedure('public.system_set_feedback_reply(uuid, text, text)') is not null then
    if has_function_privilege('anon', 'public.system_set_feedback_reply(uuid, text, text)', 'EXECUTE') then
      raise exception 'anon can execute system_set_feedback_reply';
    end if;
    if has_function_privilege('authenticated', 'public.system_set_feedback_reply(uuid, text, text)', 'EXECUTE') then
      raise exception 'authenticated can execute system_set_feedback_reply';
    end if;
  end if;

  if not exists (
    select 1 from public.support_config
    where id = 1 and length(support_secret) >= 32
  ) then
    raise exception 'support_config has no strong secret';
  end if;

  if has_table_privilege('anon', 'public.support_config', 'SELECT') then
    raise exception 'anon can read support_config';
  end if;

  if has_table_privilege('authenticated', 'public.support_config', 'SELECT') then
    raise exception 'authenticated can read support_config';
  end if;

  if exists (
    select 1 from public.app_config
    where id = 1 and q2_autopilot = true
  ) then
    raise exception 'Q2 autopilot flag is still on';
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'app_config'
      and column_name = 'q3_insight'
  ) then
    if exists (
      select 1 from public.app_config
      where id = 1 and q3_insight = true
    ) then
      raise exception 'Q3 insight flag is still on';
    end if;
  end if;
end $$;

-- A non-admin authenticated caller must be rejected before any update.
do $$
declare
  denied boolean := false;
begin
  perform set_config(
    'request.jwt.claims',
    '{"email":"f18-not-owner@example.invalid","role":"authenticated"}',
    true
  );

  begin
    perform public.admin_reply_support_message(
      '00000000-0000-0000-0000-000000000000'::uuid,
      'f18 denial test'
    );
  exception when others then
    if sqlerrm ilike '%Not authorized%' then
      denied := true;
    else
      raise;
    end if;
  end;

  if not denied then
    raise exception 'non-admin was not denied by admin_reply_support_message';
  end if;
end $$;

-- The owner path must pass authorization; a missing test id should then fail
-- with "Message not found", not "Not authorized".
do $$
declare
  passed_auth boolean := false;
begin
  perform set_config(
    'request.jwt.claims',
    '{"email":"revealmabeba02@gmail.com","role":"authenticated"}',
    true
  );

  begin
    perform public.admin_reply_support_message(
      '00000000-0000-0000-0000-000000000000'::uuid,
      'f18 owner authorization test'
    );
  exception when others then
    if sqlerrm ilike '%Message not found%' then
      passed_auth := true;
    else
      raise;
    end if;
  end;

  if not passed_auth then
    raise exception 'owner did not pass authorization on admin_reply_support_message';
  end if;
end $$;

rollback;
