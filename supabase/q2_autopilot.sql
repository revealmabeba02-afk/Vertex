-- Run this once in Supabase: Dashboard -> SQL Editor -> New query -> paste -> Run.
-- (Safe to run again — it replaces the table/functions in place.)
--
-- "Q2" is the admin-facing name for the support AI drafts.
--
-- F-18: this switch is LEGACY / STATUS-ONLY. The server hard-disables Q2
-- auto-send; it never writes a customer-visible reply. Every deterministic
-- or AI support result is stored as a private ai_suggestion and the owner
-- must review and send it from the admin page. Turning this flag on does
-- NOT enable automatic messaging.
--
-- The F-18 migration also forces this flag off. Do not treat it as an
-- approval to send customer messages.

create table if not exists public.app_config (
  id int primary key default 1,
  q2_autopilot boolean not null default false,
  updated_at timestamptz not null default now(),
  constraint app_config_single_row check (id = 1)
);

insert into public.app_config (id, q2_autopilot)
values (1, false)
on conflict (id) do nothing;

alter table public.app_config enable row level security;
-- No public policies: all access goes through the SECURITY DEFINER
-- functions below, same pattern as support_messages.

-- Read the legacy switch state for admin status only. F-18 does not use this
-- flag to authorize customer sends; the server hard-disables auto-send.
create or replace function public.get_q2_autopilot()
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select coalesce((select q2_autopilot from public.app_config where id = 1), false);
$$;
revoke all on function public.get_q2_autopilot() from public;
grant execute on function public.get_q2_autopilot() to anon, authenticated;

-- Legacy flag update. The admin UI disables it; the flag cannot authorize sends.
create or replace function public.admin_set_q2_autopilot(p_enabled boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if (auth.jwt() ->> 'email') is distinct from 'revealmabeba02@gmail.com' then
    raise exception 'Not authorized';
  end if;

  update public.app_config set q2_autopilot = p_enabled, updated_at = now() where id = 1;
  return p_enabled;
end;
$$;
revoke all on function public.admin_set_q2_autopilot(boolean) from public;
grant execute on function public.admin_set_q2_autopilot(boolean) to authenticated;
