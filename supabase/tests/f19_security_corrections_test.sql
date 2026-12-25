-- ============================================================================
-- F-19 staging security verification
-- ============================================================================
-- Run only in a disposable staging Supabase project after:
--   supabase/support_setup.sql
--   supabase/q2_autopilot.sql
--   supabase/f18_q2_lockdown.sql
--   supabase/f19_security_corrections.sql
--
-- This test uses transaction-local JWT claims and dummy UUIDs. It does not
-- create, update or delete customer rows. It never prints a secret.
-- ============================================================================

begin;

do $$
declare
  v_secret text;
  v_denied boolean;
  r record;
begin
  -- -----------------------------------------------------------------------
  -- Catalog / trigger / rule / publication checks
  -- -----------------------------------------------------------------------
  if exists (
    select 1
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where not t.tgisinternal
      and n.nspname = 'public'
      and c.relname in ('support_messages', 'feedback_messages')
  ) then
    raise exception 'F-19: non-internal trigger still exists on reply tables';
  end if;

  if exists (
    select 1
    from pg_rewrite rw
    join pg_class c on c.oid = rw.ev_class
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname in ('support_messages', 'feedback_messages')
  ) then
    raise exception 'F-19: rule still exists on reply tables';
  end if;

  if exists (
    select 1
    from pg_publication_tables
    where schemaname = 'public'
      and tablename in ('support_messages', 'feedback_messages')
  ) then
    raise exception 'F-19: reply table still published through Realtime';
  end if;

  -- -----------------------------------------------------------------------
  -- Table / column privileges
  -- -----------------------------------------------------------------------
  if has_table_privilege('anon', 'public.support_messages', 'SELECT') then
    raise exception 'anon can select support_messages';
  end if;
  if has_table_privilege('authenticated', 'public.support_messages', 'INSERT') then
    raise exception 'authenticated can insert support_messages';
  end if;
  if has_table_privilege('authenticated', 'public.support_messages', 'UPDATE') then
    raise exception 'authenticated can update support_messages';
  end if;
  if has_table_privilege('authenticated', 'public.support_messages', 'DELETE') then
    raise exception 'authenticated can delete support_messages';
  end if;

  if has_column_privilege('anon', 'public.support_messages', 'ai_suggestion', 'SELECT') then
    raise exception 'anon can select support ai_suggestion';
  end if;
  if has_column_privilege('authenticated', 'public.support_messages', 'ai_suggestion', 'SELECT') then
    raise exception 'authenticated can select support ai_suggestion';
  end if;
  if not has_column_privilege('authenticated', 'public.support_messages', 'reply', 'SELECT') then
    raise exception 'authenticated lost support reply column';
  end if;
  if has_column_privilege('anon', 'public.support_messages', 'email', 'SELECT') then
    raise exception 'anon can select support email';
  end if;
  if has_column_privilege('authenticated', 'public.support_messages', 'email', 'SELECT') then
    raise exception 'authenticated can select support email unnecessarily';
  end if;
  if has_column_privilege('anon', 'public.feedback_messages', 'email', 'SELECT') then
    raise exception 'anon can select feedback email';
  end if;
  if has_column_privilege('authenticated', 'public.feedback_messages', 'email', 'SELECT') then
    raise exception 'authenticated can select feedback email unnecessarily';
  end if;

  -- Explicit PUBLIC grants are stored with grantee OID 0.
  if exists (
    select 1 from pg_class c, aclexplode(c.relacl) a
    where c.oid = 'public.support_messages'::regclass
      and a.grantee = 0 and a.privilege_type = 'SELECT'
  ) then
    raise exception 'PUBLIC can select support_messages';
  end if;
  if exists (
    select 1 from pg_class c, aclexplode(c.relacl) a
    where c.oid = 'public.feedback_messages'::regclass
      and a.grantee = 0 and a.privilege_type = 'SELECT'
  ) then
    raise exception 'PUBLIC can select feedback_messages';
  end if;
  if exists (
    select 1 from pg_class c, aclexplode(c.relacl) a
    where c.oid = 'public.support_config'::regclass
      and a.grantee = 0 and a.privilege_type = 'SELECT'
  ) then
    raise exception 'PUBLIC can select support_config';
  end if;
  if exists (
    select 1 from pg_class c, aclexplode(c.relacl) a
    where c.oid = 'public.support_security_audit'::regclass
      and a.grantee = 0 and a.privilege_type = 'SELECT'
  ) then
    raise exception 'PUBLIC can select support_security_audit';
  end if;

  if has_table_privilege('authenticated', 'public.feedback_messages', 'INSERT') then
    raise exception 'authenticated can insert feedback_messages';
  end if;
  if has_table_privilege('authenticated', 'public.feedback_messages', 'UPDATE') then
    raise exception 'authenticated can update feedback_messages';
  end if;
  if has_table_privilege('authenticated', 'public.feedback_messages', 'DELETE') then
    raise exception 'authenticated can delete feedback_messages';
  end if;
  if not has_column_privilege('authenticated', 'public.feedback_messages', 'reply', 'SELECT') then
    raise exception 'authenticated lost feedback reply column';
  end if;

  if has_table_privilege('authenticated', 'public.support_config', 'SELECT') then
    raise exception 'authenticated can read support_config';
  end if;
  if has_table_privilege('anon', 'public.support_config', 'SELECT') then
    raise exception 'anon can read support_config';
  end if;
  if has_table_privilege('authenticated', 'public.support_security_audit', 'SELECT') then
    raise exception 'authenticated can read support_security_audit';
  end if;
  if has_table_privilege('anon', 'public.support_security_audit', 'SELECT') then
    raise exception 'anon can read support_security_audit';
  end if;

  if not (select relrowsecurity from pg_class where oid = 'public.support_messages'::regclass) then
    raise exception 'RLS is disabled on support_messages';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.feedback_messages'::regclass) then
    raise exception 'RLS is disabled on feedback_messages';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.support_config'::regclass) then
    raise exception 'RLS is disabled on support_config';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.support_security_audit'::regclass) then
    raise exception 'RLS is disabled on support_security_audit';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'support_messages' and column_name = 'reply'
  ) then
    raise exception 'support history reply column was lost';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'feedback_messages' and column_name = 'reply'
  ) then
    raise exception 'feedback history reply column was lost';
  end if;
  if (select count(*) from public.support_config) <> 1 then
    raise exception 'support_config must contain exactly one row for rerun safety';
  end if;

  -- -----------------------------------------------------------------------
  -- Function privileges / definitions / ownership / search path
  -- -----------------------------------------------------------------------
  if has_function_privilege('anon', 'public.support_secret_ok(text)', 'EXECUTE') then
    raise exception 'anon can execute support_secret_ok';
  end if;
  if has_function_privilege('authenticated', 'public.support_secret_ok(text)', 'EXECUTE') then
    raise exception 'authenticated can execute support_secret_ok';
  end if;

  if has_function_privilege('anon', 'public.admin_send_support_reply(uuid, text, text)', 'EXECUTE') then
    raise exception 'anon can execute admin_send_support_reply';
  end if;
  if not has_function_privilege('authenticated', 'public.admin_send_support_reply(uuid, text, text)', 'EXECUTE') then
    raise exception 'authenticated cannot execute the server send function';
  end if;
  if exists (
    select 1 from pg_proc p, aclexplode(p.proacl) a
    where p.oid = 'public.admin_send_support_reply(uuid, text, text)'::regprocedure
      and a.grantee = 0 and a.privilege_type = 'EXECUTE'
  ) then
    raise exception 'PUBLIC can execute admin_send_support_reply';
  end if;

  -- Hardened state (F-21 dynamic revocation): system_set_ai_reply is only
  -- callable by service_role/postgres. The server must use the service role
  -- key for this RPC, not the anon key. Anon and authenticated must NOT
  -- be able to execute it directly.
  if has_function_privilege('anon', 'public.system_set_ai_reply(uuid, text, text, text)', 'EXECUTE') then
    raise exception 'anon can still execute system_set_ai_reply';
  end if;
  if has_function_privilege('authenticated', 'public.system_set_ai_reply(uuid, text, text, text)', 'EXECUTE') then
    raise exception 'authenticated can still execute system_set_ai_reply';
  end if;
  if has_function_privilege('anon', 'public.admin_list_support_messages()', 'EXECUTE') then
    raise exception 'anon can execute admin_list_support_messages';
  end if;

  -- Every overload of a legacy reply function must be non-callable by clients.
  for r in
    select p.oid::regprocedure::text as signature
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('admin_reply_support_message', 'system_set_feedback_reply')
  loop
    if has_function_privilege('anon', r.signature, 'EXECUTE') then
      raise exception 'anon can execute legacy reply overload %', r.signature;
    end if;
    if has_function_privilege('authenticated', r.signature, 'EXECUTE') then
      raise exception 'authenticated can execute legacy reply overload %', r.signature;
    end if;
  end loop;

  if to_regprocedure('public.admin_reply_support_message(uuid, text)') is not null then
    if has_function_privilege('anon', 'public.admin_reply_support_message(uuid, text)', 'EXECUTE') then
      raise exception 'anon can execute legacy admin_reply_support_message';
    end if;
    if has_function_privilege('authenticated', 'public.admin_reply_support_message(uuid, text)', 'EXECUTE') then
      raise exception 'authenticated can execute legacy admin_reply_support_message';
    end if;
  end if;

  if to_regprocedure('public.system_set_feedback_reply(uuid, text, text)') is not null then
    if has_function_privilege('anon', 'public.system_set_feedback_reply(uuid, text, text)', 'EXECUTE') then
      raise exception 'anon can execute legacy system_set_feedback_reply';
    end if;
    if has_function_privilege('authenticated', 'public.system_set_feedback_reply(uuid, text, text)', 'EXECUTE') then
      raise exception 'authenticated can execute legacy system_set_feedback_reply';
    end if;
  end if;

  if to_regprocedure('public.get_q2_autopilot()') is not null then
    raise exception 'legacy get_q2_autopilot still exists';
  end if;
  if to_regprocedure('public.admin_set_q2_autopilot(boolean)') is not null then
    raise exception 'legacy admin_set_q2_autopilot still exists';
  end if;

  if pg_get_functiondef('public.system_set_ai_reply(uuid, text, text, text)'::regprocedure)
       ~* 'set[[:space:]]+"?reply"?[[:space:]]*=' then
    raise exception 'system_set_ai_reply can write visible reply';
  end if;
  if pg_get_functiondef('public.system_set_ai_reply(uuid, text, text, text)'::regprocedure)
       ~* 'replied_by[[:space:]]*=[[:space:]]*''ai''' then
    raise exception 'system_set_ai_reply can mark ai-sent';
  end if;

  if pg_get_functiondef('public.admin_send_support_reply(uuid, text, text)'::regprocedure)
       !~* 'support_secret_ok' then
    raise exception 'admin_send_support_reply does not require support_secret_ok';
  end if;

  if not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'admin_send_support_reply'
      and array_to_string(p.proconfig, ',') ~* 'search_path=.*public'
  ) then
    raise exception 'admin_send_support_reply has no safe search_path';
  end if;

  if not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'admin_send_support_reply'
      and pg_get_userbyid(p.proowner) = (
        select pg_get_userbyid(c.relowner)
        from pg_class c
        where c.oid = 'public.support_messages'::regclass
      )
  ) then
    raise exception 'admin_send_support_reply owner differs from support_messages owner';
  end if;

  if not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'system_set_ai_reply'
      and array_to_string(p.proconfig, ',') ~* 'search_path=.*public'
      and pg_get_userbyid(p.proowner) = (
        select pg_get_userbyid(c.relowner)
        from pg_class c
        where c.oid = 'public.support_messages'::regclass
      )
  ) then
    raise exception 'system_set_ai_reply ownership/search_path is not safe';
  end if;

  if not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'support_secret_ok'
      and array_to_string(p.proconfig, ',') ~* 'search_path=.*public'
      and pg_get_userbyid(p.proowner) = (
        select pg_get_userbyid(c.relowner)
        from pg_class c
        where c.oid = 'public.support_messages'::regclass
      )
  ) then
    raise exception 'support_secret_ok ownership/search_path is not safe';
  end if;

  -- -----------------------------------------------------------------------
  -- Q2 / Q3 flags
  -- -----------------------------------------------------------------------
  if exists (select 1 from public.app_config where id = 1 and q2_autopilot = true) then
    raise exception 'Q2 legacy flag is on';
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'app_config' and column_name = 'q3_insight'
  ) then
    if exists (select 1 from public.app_config where id = 1 and q3_insight = true) then
      raise exception 'Q3 flag is on';
    end if;
  end if;

  -- -----------------------------------------------------------------------
  -- Direct RPC authorization checks
  -- -----------------------------------------------------------------------
  select support_secret into v_secret from public.support_config where id = 1;
  if v_secret is null or length(v_secret) < 32 then
    raise exception 'support secret is missing or too short';
  end if;

  -- Admin + wrong secret must fail.
  perform set_config('request.jwt.claims',
    '{"email":"revealmabeba02@gmail.com","role":"authenticated"}', true);
  v_denied := false;
  begin
    perform public.admin_send_support_reply(
      '00000000-0000-0000-0000-000000000000'::uuid, 'test', 'wrong-secret');
  exception when others then
    if sqlerrm ilike '%Not authorized%' then v_denied := true; else raise; end if;
  end;
  if not v_denied then
    raise exception 'admin_send_support_reply accepted a wrong secret';
  end if;

  -- Admin + correct secret must pass authorization and hit the missing row.
  v_denied := false;
  begin
    perform public.admin_send_support_reply(
      '00000000-0000-0000-0000-000000000000'::uuid, 'test', v_secret);
  exception when others then
    if sqlerrm ilike '%Message not found%' then v_denied := true; else raise; end if;
  end;
  if not v_denied then
    raise exception 'admin_send_support_reply did not reach the missing-row check';
  end if;

  -- Customer email + correct secret must still fail.
  perform set_config('request.jwt.claims',
    '{"email":"f19-customer@example.invalid","role":"authenticated"}', true);
  v_denied := false;
  begin
    perform public.admin_send_support_reply(
      '00000000-0000-0000-0000-000000000000'::uuid, 'test', v_secret);
  exception when others then
    if sqlerrm ilike '%Not authorized%' then v_denied := true; else raise; end if;
  end;
  if not v_denied then
    raise exception 'customer passed admin_send_support_reply authorization';
  end if;

  -- Anonymous caller + correct secret must still fail.
  perform set_config('request.jwt.claims', '{}', true);
  v_denied := false;
  begin
    perform public.admin_send_support_reply(
      '00000000-0000-0000-0000-000000000000'::uuid, 'test', v_secret);
  exception when others then
    if sqlerrm ilike '%Not authorized%' then v_denied := true; else raise; end if;
  end;
  if not v_denied then
    raise exception 'anonymous caller passed admin_send_support_reply authorization';
  end if;

  -- Direct suggestion RPC must be suggestion-only and fail on a missing row.
  perform set_config('request.jwt.claims',
    '{"email":"revealmabeba02@gmail.com","role":"authenticated"}', true);
  v_denied := false;
  begin
    perform public.system_set_ai_reply(
      '00000000-0000-0000-0000-000000000000'::uuid, null, 'draft', v_secret);
  exception when others then
    if sqlerrm ilike '%Message not found%' then v_denied := true; else raise; end if;
  end;
  if not v_denied then
    raise exception 'system_set_ai_reply did not reach the missing-row check';
  end if;
end $$;

rollback;
