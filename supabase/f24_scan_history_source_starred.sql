-- ============================================================================
-- Vertex F-24 — scan_history source + starred columns
-- ============================================================================
-- The scanner writes scan_history.source ('image'/'pair') and the History API
-- reads scan_history.starred. The original scan_history.sql only created the
-- core columns, and scan_history_starred.sql was not included in every staged
-- rollout. This idempotent patch brings existing databases to the code's
-- expected shape.
--
-- Staging applied 2027-01-01 after a real image scan proved the charge/result
-- path worked but the history insert failed on the missing source column.
-- Production: apply only with owner approval + normal migration safety.
-- ============================================================================

begin;

alter table public.scan_history
  add column if not exists source text;

alter table public.scan_history
  add column if not exists starred boolean not null default false;

-- Keep source values aligned with the two scanner doors without forcing old
-- rows to be rewritten. New server inserts always provide source.
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'scan_history_source_check'
  ) then
    alter table public.scan_history
      add constraint scan_history_source_check
      check (source is null or source in ('image', 'pair'));
  end if;
end $$;

-- Star/unstar uses UPDATE with the user's own token.
drop policy if exists scan_history_update_own on public.scan_history;
create policy scan_history_update_own
  on public.scan_history for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Helps admin usage queries and per-user history filters by source.
create index if not exists scan_history_source_created_idx
  on public.scan_history (source, created_at desc);

commit;

notify pgrst, 'reload schema';
