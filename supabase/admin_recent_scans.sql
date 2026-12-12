-- Run this once in Supabase: Dashboard → SQL Editor → New query → paste → Run.
--
-- Why this exists: scan_history is protected by row-level security, so even the
-- admin's own token can only read the admin's own rows. This SECURITY DEFINER
-- function checks the caller's email and returns the whole record with emails.
-- It is the only door to "who scanned what".

create or replace function public.admin_recent_scans(p_limit integer default 100)
returns json
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_rows json;
begin
  if (auth.jwt() ->> 'email') is distinct from (select admin_email from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;

  select coalesce(json_agg(row_to_json(t)), '[]'::json) into v_rows
  from (
    select
      sh.id,
      sh.created_at,
      u.email,
      sh.pair,
      sh.timeframe,
      sh.bias,
      sh.signal
    from public.scan_history sh
    left join auth.users u on u.id = sh.user_id
    order by sh.created_at desc
    limit greatest(1, least(coalesce(p_limit, 100), 500))
  ) t;

  return v_rows;
end;
$function$;

revoke all on function public.admin_recent_scans(integer) from public;
revoke all on function public.admin_recent_scans(integer) from public, anon, authenticated;
