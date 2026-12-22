-- Run this once in Supabase: Dashboard -> SQL Editor -> New query -> paste -> Run.
-- (Safe to run again — it replaces the table in place.)
--
-- "Q2" is retired as an auto-send control. F-19 removed the read/write
-- autopilot RPCs; Q2 support replies are private drafts reviewed by the owner.
--
-- This file keeps only the shared app_config table used by the Q2/Q3 flags.
-- It intentionally creates no Q2 toggle function. If an old deployment still
-- has get_q2_autopilot()/admin_set_q2_autopilot(), the F-19 migration drops
-- them and revokes their client privileges.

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
-- No public policies: all access goes through narrow SECURITY DEFINER
-- functions owned by the database owner. Q2 auto-send is not one of them.
