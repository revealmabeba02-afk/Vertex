-- Run once in Supabase: Dashboard -> SQL Editor -> paste -> Run.
--
-- One-time follow-up emails ("you used your free scans, here are the packs").
-- The primary key makes each kind of nudge claimable exactly once per account,
-- so a restart or a second scan can never send the same mail twice.

create table if not exists public.nudge_log (
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, kind)
);
alter table public.nudge_log enable row level security;
-- No policies: the table is only touched through claim_nudge() below.

-- Returns true only for the caller that actually inserts the row. Uses
-- auth.uid(), so the server calls it with the user's own access token.
create or replace function public.claim_nudge(p_kind text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then return false; end if;
  insert into public.nudge_log (user_id, kind)
  values (auth.uid(), p_kind)
  on conflict (user_id, kind) do nothing;
  return found;
end;
$$;
revoke all on function public.claim_nudge(text) from public;
grant execute on function public.claim_nudge(text) to authenticated;
