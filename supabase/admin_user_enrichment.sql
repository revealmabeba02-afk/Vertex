-- Vertex admin enrichment: per-user scan counts + live credit balance.
-- Run once in Supabase: Dashboard → SQL Editor → paste → Run.
-- Idempotent (create or replace). Safe to re-run.
--
-- Adds ONE secure read RPC used by GET /api/admin/users. It follows the same
-- security pattern as every other admin_*_secure function: SECURITY DEFINER,
-- and it re-checks BOTH the caller's admin email and the server-only billing
-- secret via public.admin_secure_ok(p_secret). A stolen admin JWT alone cannot
-- read another user's counts or balance.
--
-- Dependencies (must already exist):
--   public.admin_secure_ok(text)          -> f21_final_blocker_corrections.sql
--   public.scan_history.source text       -> credits_setup.sql / f22_whop_removal.sql
--   public.credit_balances.balance int    -> credits_setup.sql
--   public.user_bans                       -> user_bans.sql (banned flag lives there)

create or replace function public.admin_user_usage_secure(p_secret text)
returns table (
  user_id uuid,
  pair_scans bigint,
  image_scans bigint,
  balance integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if public.admin_secure_ok(p_secret) is not true then
    raise exception 'Not authorized';
  end if;

  return query
    select
      a.id as user_id,
      coalesce(count(*) filter (where s.source = 'pair'), 0)::bigint as pair_scans,
      coalesce(count(*) filter (where s.source = 'image'), 0)::bigint as image_scans,
      coalesce(cb.balance, 0) as balance
    from auth.users a
    left join public.scan_history s on s.user_id = a.id
    left join public.credit_balances cb on cb.user_id = a.id
    group by a.id, cb.balance
    order by a.created_at desc
    limit 200;
end;
$$;

revoke all on function public.admin_user_usage_secure(text)
  from public, anon, authenticated;
grant execute on function public.admin_user_usage_secure(text)
  to authenticated;
