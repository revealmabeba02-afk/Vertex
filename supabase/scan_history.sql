-- Run this once in Supabase: Dashboard → SQL Editor → New query → paste → Run.
-- Creates the table that /api/history and the "Scan another chart" flow write
-- to, with row-level security so each user can only ever see their own scans.

create table if not exists public.scan_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  pair text,
  timeframe text,
  bias text,
  signal text,
  -- 'image' for uploaded-chart scans, 'pair' for the legacy symbol path.
  source text check (source is null or source in ('image', 'pair')),
  starred boolean not null default false,
  created_at timestamptz not null default now()
);

-- Idempotent upgrades for databases created before these columns were in the
-- base table definition. f24_scan_history_source_starred.sql is the same patch
-- for the numbered migration order.
alter table public.scan_history add column if not exists source text;
alter table public.scan_history add column if not exists starred boolean not null default false;

create index if not exists scan_history_user_id_created_at_idx
  on public.scan_history (user_id, created_at desc);

alter table public.scan_history enable row level security;

create policy "Users can view their own scan history"
  on public.scan_history for select
  using (auth.uid() = user_id);

create policy "Users can insert their own scan history"
  on public.scan_history for insert
  with check (auth.uid() = user_id);

drop policy if exists scan_history_update_own on public.scan_history;
create policy scan_history_update_own
  on public.scan_history for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Added later so users can clear individual scans from their own history
-- (the History tab's delete button). Safe to run again.
drop policy if exists scan_history_delete_own on public.scan_history;
create policy scan_history_delete_own
  on public.scan_history for delete
  using (auth.uid() = user_id);
