-- Run this once in Supabase: Dashboard -> SQL Editor -> New query -> paste -> Run.
-- Requires the current supabase/credits_setup.sql (creates credit_orders and
-- the shared external_id/source fields) to have been run first.
--
-- Admin-only list of people who actually paid: every credit_orders row with
-- status 'paid', newest first, joined to the account email so the admin page
-- can show "who bought what". Covers every payment route because they all
-- write to the same table: manual bank/PayPal claims and admin-recorded sales.
-- Historical rows may still carry source 'whop' or 'binance'; they are kept
-- for reconciliation and are displayed as retired payment sources.
--
-- Guard is the same hardcoded admin-email check used by the other admin
-- functions in supabase/admin_setup.sql.

create or replace function public.admin_list_buyers(p_limit integer default 200)
returns table (
  email text,
  full_name text,
  bundle text,
  scans integer,
  amount_usd numeric,
  source text,
  paid_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if (auth.jwt() ->> 'email') is distinct from (select admin_email from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;

  return query
    select
      u.email::text,
      coalesce(u.raw_user_meta_data ->> 'full_name', '')::text,
      o.bundle,
      o.scans,
      o.amount_usd,
      coalesce(o.source, 'binance')::text,
      coalesce(o.paid_at, o.created_at)
    from public.credit_orders o
    join auth.users u on u.id = o.user_id
    where o.status = 'paid'
    order by coalesce(o.paid_at, o.created_at) desc
    limit greatest(1, least(coalesce(p_limit, 200), 1000));
end;
$$;

revoke all on function public.admin_list_buyers(integer) from public;
revoke all on function public.admin_list_buyers(integer) from public, anon, authenticated;
