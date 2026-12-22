-- ============================================================================
-- Vertex F-19 — F-18 security corrections
-- ============================================================================
-- REVIEW ONLY. Do not run in production until:
--   * F-18 migration has been reviewed/applied;
--   * this file and the F-19 staging tests pass;
--   * a verified database backup exists;
--   * the owner has approved the maintenance window.
--
-- F-18 must be applied first (support_config, support_secret_ok and the
-- suggestion-only system_set_ai_reply already exist).
--
-- This migration:
--   1. Creates a private audit table and scans the public function catalog.
--   2. Revokes every legacy visible-reply sender/all overloads it finds.
--   3. Replaces the email-only owner send with an owner+server-secret function.
--   4. Fails closed if a trigger, rule or Realtime publication can expose or
--      write support/feedback customer replies.
--   5. Revokes PUBLIC/anon/authenticated table privileges and grants only the
--      visible customer columns.
--   6. Drops/revokes the legacy Q2 autopilot read/write RPCs.
-- ============================================================================

begin;

create extension if not exists pgcrypto;

create table if not exists public.support_security_audit (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null,
  object_kind text not null,
  object_name text not null,
  finding text not null,
  action text not null,
  created_at timestamptz not null default now()
);

alter table public.support_security_audit enable row level security;
revoke all on public.support_security_audit from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1. Server-secret-only owner send
-- ---------------------------------------------------------------------------
-- The server route checks the admin PIN. This function additionally requires
-- both owner email and the server-only support secret. A stolen admin JWT
-- without the secret cannot send.

create or replace function public.admin_send_support_reply(
  p_id uuid,
  p_reply text,
  p_secret text
)
returns public.support_messages
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.support_messages;
begin
  if (auth.jwt() ->> 'email') is distinct from
     (select admin_email from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;
  if public.support_secret_ok(p_secret) is not true then
    raise exception 'Not authorized';
  end if;
  if p_reply is null or length(trim(p_reply)) = 0 then
    raise exception 'Reply cannot be empty';
  end if;
  if length(p_reply) > 8000 then
    raise exception 'Reply is too long';
  end if;

  update public.support_messages
    set reply = trim(p_reply),
        status = 'resolved',
        replied_by = 'admin',
        replied_at = now()
    where id = p_id
    returning * into v_row;

  if not found then
    raise exception 'Message not found';
  end if;

  return v_row;
end;
$$;

revoke all on function public.admin_send_support_reply(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.admin_send_support_reply(uuid, text, text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Catalog-driven remediation
-- ---------------------------------------------------------------------------
-- Known unsafe names: revoke every overload, not just one signature.
-- Then scan every public function body for visible-reply writes/wrappers.

do $$
declare
  v_run uuid := gen_random_uuid();
  r record;
  v_def text;
begin
  for r in
    select p.oid,
           p.oid::regprocedure as signature,
           p.proname
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and p.proname in (
        'system_set_feedback_reply',
        'admin_reply_support_message',
        'admin_set_q2_autopilot',
        'get_q2_autopilot'
      )
  loop
    insert into public.support_security_audit
      (run_id, object_kind, object_name, finding, action)
    values
      (v_run, 'function', r.signature::text,
       'legacy visible-reply sender or retired Q2 RPC',
       'revoked execute from public, anon, authenticated');

    execute format(
      'revoke all on function %s from public, anon, authenticated',
      r.signature
    );
  end loop;

  for r in
    select p.oid,
           p.oid::regprocedure as signature,
           p.proname,
           pg_get_functiondef(p.oid) as def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
  loop
    v_def := coalesce(r.def, '');

    if r.oid <> 'public.admin_send_support_reply(uuid, text, text)'::regprocedure
       and v_def ~* '(support_messages|feedback_messages)'
       and (
         v_def ~* '(set[[:space:]]+"?reply"?[[:space:]]*=|replied_by[[:space:]]*=[[:space:]]*''ai''|system_set_feedback_reply|admin_reply_support_message|admin_send_support_reply)'
         or (
           v_def ~* 'insert[[:space:]]+into[[:space:]]+public\.(support_messages|feedback_messages)'
           and v_def ~* '\breply\b'
         )
       )
    then
      insert into public.support_security_audit
        (run_id, object_kind, object_name, finding, action)
      values
        (v_run, 'function', r.signature::text,
         'writes or wraps a customer-visible reply path',
         'revoked execute from public, anon, authenticated');

      execute format(
        'revoke all on function %s from public, anon, authenticated',
        r.signature
      );
    end if;
  end loop;

  -- A function outside public can still write these tables. Do not revoke
  -- extension functions automatically; fail closed until the owner reviews.
  for r in
    select p.oid,
           p.oid::regprocedure as signature,
           pg_get_functiondef(p.oid) as def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname not in ('pg_catalog', 'information_schema')
      and n.nspname <> 'public'
      and p.prokind = 'f'
      and pg_get_functiondef(p.oid) ~* '(support_messages|feedback_messages)'
      and (
        pg_get_functiondef(p.oid) ~* '(set[[:space:]]+"?reply"?[[:space:]]*=|replied_by[[:space:]]*=[[:space:]]*''ai'')'
        or (
          pg_get_functiondef(p.oid) ~* 'insert[[:space:]]+into[[:space:]]+(public\.)?(support_messages|feedback_messages)'
          and pg_get_functiondef(p.oid) ~* '\breply\b'
        )
      )
  loop
    insert into public.support_security_audit
      (run_id, object_kind, object_name, finding, action)
    values
      (v_run, 'function', r.signature::text,
       'non-public function touches customer-visible reply path',
       'migration blocked; manual review required');

    raise exception
      'F-19: function % can write customer-visible replies; review/remove before migration',
      r.signature;
  end loop;

  -- Non-internal triggers can write replies without going through any RPC.
  -- Fail closed until the owner has reviewed/removed them.
  for r in
    select n.nspname, c.relname, t.tgname
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where not t.tgisinternal
      and n.nspname = 'public'
      and c.relname in ('support_messages', 'feedback_messages')
  loop
    insert into public.support_security_audit
      (run_id, object_kind, object_name, finding, action)
    values
      (v_run, 'trigger', format('%I.%I', r.nspname, r.tgname),
       'non-internal trigger on customer reply table',
       'migration blocked; manual review required');

    raise exception
      'F-19: trigger %.% on %.% must be reviewed/removed before migration',
      r.nspname, r.tgname, r.nspname, r.relname;
  end loop;

  -- Rules can rewrite customer-visible reply writes.
  for r in
    select n.nspname, c.relname, rw.rulename
    from pg_rewrite rw
    join pg_class c on c.oid = rw.ev_class
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname in ('support_messages', 'feedback_messages')
  loop
    insert into public.support_security_audit
      (run_id, object_kind, object_name, finding, action)
    values
      (v_run, 'rule', format('%I.%I', r.nspname, r.rulename),
       'non-internal rule on customer reply table',
       'migration blocked; manual review required');

    raise exception
      'F-19: rule %.% on %.% must be reviewed/removed before migration',
      r.nspname, r.rulename, r.nspname, r.relname;
  end loop;

  -- Realtime publications can deliver full rows despite column grants.
  for r in
    select pubname, schemaname, tablename
    from pg_publication_tables
    where schemaname = 'public'
      and tablename in ('support_messages', 'feedback_messages')
  loop
    insert into public.support_security_audit
      (run_id, object_kind, object_name, finding, action)
    values
      (v_run, 'publication', format('%I.%I', r.pubname, r.tablename),
       'customer reply table is published through Realtime',
       'migration blocked; remove from publication or use a sanitized view');

    raise exception
      'F-19: remove public.% from publication % before migration',
      r.tablename, r.pubname;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Explicit privilege hardening
-- ---------------------------------------------------------------------------

revoke all on public.support_config from public, anon, authenticated;
revoke select (support_secret) on public.support_config from public, anon, authenticated;
revoke all on public.support_security_audit from public, anon, authenticated;

revoke all on function public.support_secret_ok(text)
  from public, anon, authenticated;

revoke all on function public.system_set_ai_reply(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.system_set_ai_reply(uuid, text, text, text)
  to anon, authenticated;

revoke all on public.support_messages from public, anon, authenticated;
-- Table-level REVOKE does not remove old column grants. Clear the private and
-- unnecessary columns explicitly before granting the visible set.
revoke select (ai_suggestion, email) on public.support_messages
  from public, anon, authenticated;
revoke insert, update, delete on public.support_messages
  from public, anon, authenticated;
grant select (id, user_id, message, status, reply, replied_by, created_at, replied_at)
  on public.support_messages to authenticated;

-- Keep historical feedback replies reproducible on a fresh setup. Production
-- already has this column; this is idempotent.
alter table public.feedback_messages
  add column if not exists reply text;

revoke all on public.feedback_messages from public, anon, authenticated;
revoke select (email) on public.feedback_messages
  from public, anon, authenticated;
revoke insert, update, delete on public.feedback_messages
  from public, anon, authenticated;
grant select (id, user_id, message, status, reply, created_at)
  on public.feedback_messages to authenticated;

-- The new send function is the only client-callable visible-reply writer.
revoke all on function public.admin_send_support_reply(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.admin_send_support_reply(uuid, text, text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Retire the Q2 autopilot RPC surface
-- ---------------------------------------------------------------------------
-- The app no longer reads or writes the legacy flag. The function names are
-- revoked above; drop them if they still exist so no stale grant survives.

drop function if exists public.admin_set_q2_autopilot(boolean);
drop function if exists public.get_q2_autopilot();

-- Keep the app_config row forced off for old builds during the migration window.
update public.app_config
  set q2_autopilot = false,
      updated_at = now()
  where id = 1;

commit;

-- Evidence from this run (no secret values).
select object_kind, object_name, finding, action, created_at
from public.support_security_audit
order by created_at desc
limit 100;
