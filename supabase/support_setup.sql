-- Run this once in Supabase: Dashboard -> SQL Editor -> New query -> paste -> Run.
-- (If you already ran an earlier version of this file, running this one
-- again is safe — it replaces the table/functions in place.)
--
-- A support inbox with AI drafts. Users submit a message from the Help tab.
-- F-18: no AI-generated support message is sent automatically. The AI result
-- is stored as a private ai_suggestion; the owner reviews it in the admin page
-- and sends the final reply manually.
--
-- Run f18_q2_lockdown.sql after this file on a fresh database.
-- The F-18 migration creates the support_config table,
-- support_secret_ok() and the suggestion-only system_set_ai_reply() used here.
-- It also restricts customer column access so ai_suggestion is never exposed.
-- Set SUPPORT_FULFILL_SECRET in Render to the generated support secret; do not
-- reuse the payment secret and never put a literal secret in this file.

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

-- Creates the message. No AI reply yet — the server adds one right after,
-- via system_set_ai_reply below, once it's heard back from Claude.
create or replace function public.create_support_message(p_message text)
returns public.support_messages
language plpgsql
security definer
set search_path = public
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
-- the final reply through admin_reply_support_message() after PIN approval.
create or replace function public.system_set_ai_reply(p_id uuid, p_reply text, p_suggestion text, p_secret text)
returns public.support_messages
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.support_messages;
begin
  if not public.support_secret_ok(p_secret) then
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
set search_path = public
as $$
begin
  if (auth.jwt() ->> 'email') is distinct from 'revealmabeba02@gmail.com' then
    raise exception 'Not authorized';
  end if;

  return query
    select * from public.support_messages
    order by created_at desc
    limit 200;
end;
$$;
revoke all on function public.admin_list_support_messages() from public;
grant execute on function public.admin_list_support_messages() to authenticated;

-- Lets you send (or overwrite) the final reply from the admin page — either
-- your own words, or the AI's draft, edited or not. The server route requires
-- the admin PIN; this function independently checks the owner email.
create or replace function public.admin_reply_support_message(p_id uuid, p_reply text)
returns public.support_messages
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.support_messages;
begin
  if (auth.jwt() ->> 'email') is distinct from 'revealmabeba02@gmail.com' then
    raise exception 'Not authorized';
  end if;
  if p_reply is null or length(trim(p_reply)) = 0 then
    raise exception 'Reply cannot be empty';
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
revoke all on function public.admin_reply_support_message(uuid, text) from public;
grant execute on function public.admin_reply_support_message(uuid, text) to authenticated;
