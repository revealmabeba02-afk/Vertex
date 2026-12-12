-- ============================================================================
-- Vertex F-18 — Q2 customer-messaging lockdown
-- ============================================================================
-- REVIEW ONLY. Do not run in production until the F-18 code and rollback plan
-- are approved and a verified backup exists. Apply f19_security_corrections.sql
-- immediately afterward for the F-19 catalog/privilege/admin-send hardening.
--
-- Prerequisites:
--   * supabase/support_setup.sql has been run (support_messages exists).
--   * supabase/q2_autopilot.sql has been run (app_config exists).
--   * pgcrypto is available (Supabase provides it).
--
-- What this migration does:
--   1. Creates a dedicated support secret store, separate from payments.
--   2. Replaces system_set_ai_reply with a suggestion-only function.
--   3. Revokes client access to any feedback reply function if it exists.
--   4. Restricts customer column access so ai_suggestion is never readable.
--   5. Forces the legacy Q2 flag off.
--
-- After running, copy the value printed at the end into Render as
-- SUPPORT_FULFILL_SECRET. Never put that value in this file or in Git.
-- ============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Dedicated support secret
-- ---------------------------------------------------------------------------

create table if not exists public.support_config (
  id integer primary key check (id = 1),
  support_secret text not null
);

alter table public.support_config enable row level security;
revoke all on public.support_config from public, anon, authenticated;

insert into public.support_config (id, support_secret)
select 1, encode(gen_random_bytes(32), 'hex')
where not exists (select 1 from public.support_config where id = 1);

create or replace function public.support_secret_ok(p_secret text)
returns boolean
language sql
security definer
set search_path = public, pg_temp
stable
as $$
  select p_secret is not null
     and length(p_secret) >= 32
     and p_secret = (select support_secret from public.support_config where id = 1);
$$;

revoke all on function public.support_secret_ok(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Suggestion-only write path
-- ---------------------------------------------------------------------------
-- p_reply is accepted only so an old server build cannot crash mid-rollout.
-- It is stored as ai_suggestion, never copied to reply, and never marked sent.
-- The owner send path is replaced by F-19 admin_send_support_reply(), which
-- requires both owner email and the server-only support secret. F-19 also
-- revokes the legacy email-only admin_reply_support_message().

create or replace function public.system_set_ai_reply(
  p_id uuid,
  p_reply text,
  p_suggestion text,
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
  if public.support_secret_ok(p_secret) is not true then
    raise exception 'Not authorized';
  end if;

  update public.support_messages
    set ai_suggestion = nullif(trim(coalesce(p_suggestion, p_reply)), '')
    where id = p_id
    returning * into v_row;

  if not found then
    raise exception 'Message not found';
  end if;

  return v_row;
end;
$$;

revoke all on function public.system_set_ai_reply(uuid, text, text, text) from public;
grant execute on function public.system_set_ai_reply(uuid, text, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Disable the old feedback auto-reply RPC if it exists
-- ---------------------------------------------------------------------------
-- F-18 removes the server call. Revoking execute here also blocks a direct
-- customer call and leaves historical feedback rows untouched.

do $$
begin
  if to_regprocedure('public.system_set_feedback_reply(uuid, text, text)') is not null then
    execute 'revoke all on function public.system_set_feedback_reply(uuid, text, text) from public, anon, authenticated';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Customer column access: visible conversation only
-- ---------------------------------------------------------------------------
-- ai_suggestion stays readable by SECURITY DEFINER admin functions, but not
-- by a customer querying the table directly with the public anon key.

revoke select on public.support_messages from anon, authenticated;
grant select (id, user_id, message, status, reply, replied_by, created_at, replied_at)
  on public.support_messages to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Force the legacy Q2 flag off
-- ---------------------------------------------------------------------------

update public.app_config
  set q2_autopilot = false,
      updated_at = now()
  where id = 1;

-- ---------------------------------------------------------------------------
-- 6. Print the new support secret for Render (copy once, do not commit)
-- ---------------------------------------------------------------------------

select support_secret as support_fulfill_secret
from public.support_config
where id = 1;
