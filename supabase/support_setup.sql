-- Run this once in Supabase: Dashboard -> SQL Editor -> New query -> paste -> Run.
-- (If you already ran an earlier version of this file, running this one
-- again is safe — it replaces the table/functions in place.)
--
-- A support inbox with AI drafts. Users submit a message from the Help tab.
-- F-18: no AI-generated support message is sent automatically. The AI result
-- is stored as a private ai_suggestion; the owner reviews it in the admin page
-- and sends the final reply manually.
--
-- Requires agent_money.sql / agent_config for the admin identity.
-- Run f18_q2_lockdown.sql, then f19_security_corrections.sql, after this file
-- on a fresh database. The F-18 migration creates the support_config table,
-- support_secret_ok() and the suggestion-only system_set_ai_reply() used here.
-- It also restricts customer column access so ai_suggestion is never exposed.
-- Set SUPPORT_FULFILL_SECRET in Render to the generated support secret; do not
-- reuse the payment secret and never put a literal secret in this file.

create extension if not exists pgcrypto;

create table if not exists public.support_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  email text not null,
  message text not null,
  status text not null default 'open', -- 'open' | 'resolved'
  reply text,                           -- the final answer the user sees
  ai_suggestion text,                   -- private AI draft; never exposed to the customer
  replied_by text,                      -- 'ai' | 'admin'
  created_at timestamptz not null default now(),
  replied_at timestamptz
);

alter table public.support_messages enable row level security;

drop policy if exists "read own support messages" on public.support_messages;
create policy "read own support messages" on public.support_messages
  for select using (auth.uid() = user_id);

-- F-18: customers may read their own visible conversation, but never the
-- private AI draft. The admin RPC is SECURITY DEFINER and still sees it.
revoke select on public.support_messages from anon, authenticated;
grant select (id, user_id, message, status, reply, replied_by, created_at, replied_at)
  on public.support_messages to authenticated;

create index if not exists support_messages_status_idx on public.support_messages (status, created_at);

-- F-18/F-19: the dedicated support secret. It is created here as well so a
-- fresh support_setup.sql run can resolve support_secret_ok() in the functions
-- below. The F-18 migration repeats this idempotently and preserves an
-- existing secret. Never put a literal value in this file.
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

-- Admin identity store. credits_setup.sql / agent_money.sql create the same
-- table; this idempotent copy lets a fresh support-only setup resolve the
-- admin-email subquery. agent_money.sql seeds the row.
create table if not exists public.agent_config (
  id integer primary key check (id = 1),
  money_secret text not null,
  admin_email text not null
);
alter table public.agent_config enable row level security;
revoke all on public.agent_config from public, anon, authenticated;

-- Creates the message. No AI reply yet — the server adds one right after,
-- via system_set_ai_reply below, once it's heard back from Claude.
create or replace function public.create_support_message(p_message text)
returns public.support_messages
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.support_messages;
  v_email text;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if p_message is null or length(trim(p_message)) = 0 then
    raise exception 'Message cannot be empty';
  end if;
  if length(p_message) > 4000 then
    raise exception 'Message is too long';
  end if;

  v_email := coalesce(auth.jwt() ->> 'email', '');

  insert into public.support_messages (user_id, email, message)
  values (auth.uid(), v_email, trim(p_message))
  returning * into v_row;

  return v_row;
end;
$$;
revoke all on function public.create_support_message(text) from public;
grant execute on function public.create_support_message(text) to authenticated;

-- Called by the server after deterministic/AI support triage.
--
-- F-18: this function is SUGGESTION-ONLY. It never writes reply, status,
-- replied_by or replied_at. p_reply is accepted only for compatibility with
-- the old server path; it is stored as a draft, never sent. The owner sends
-- the final reply through admin_send_support_reply() after PIN approval.
create or replace function public.system_set_ai_reply(p_id uuid, p_reply text, p_suggestion text, p_secret text)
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

-- Admin-only read of every message, newest first.
create or replace function public.admin_list_support_messages()
returns setof public.support_messages
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if (auth.jwt() ->> 'email') is distinct from
     (select admin_email from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;

  return query
    select * from public.support_messages
    order by created_at desc
    limit 200;
end;
$$;
revoke all on function public.admin_list_support_messages() from public;
revoke all on function public.admin_list_support_messages() from public, anon, authenticated;

-- Lets you send (or overwrite) the final reply from the admin page — either
-- your own words, or the AI's draft, edited or not. The server route requires
-- the admin PIN and the server support secret; this function checks email + secret.
create or replace function public.admin_send_support_reply(p_id uuid, p_reply text, p_secret text)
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
    set reply = trim(p_reply), status = 'resolved', replied_by = 'admin', replied_at = now()
    where id = p_id
    returning * into v_row;

  if not found then
    raise exception 'Message not found';
  end if;

  return v_row;
end;
$$;
revoke all on function public.admin_send_support_reply(uuid, text, text) from public, anon, authenticated;
grant execute on function public.admin_send_support_reply(uuid, text, text) to authenticated;
