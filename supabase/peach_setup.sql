-- Run this once in Supabase if you want Peach orders labelled "peach" in the
-- admin Buyers list. It is optional: the Peach webhook falls back to the
-- existing whop_credit_by_email() function if this wrapper is not installed,
-- but the order would then show "whop" as the source.
--
-- Requires supabase/whop_setup.sql to have been run first (it creates the
-- credit_orders.source / external_id columns and whop_credit_by_email()).
--
-- Safe to run more than once.

create or replace function public.peach_credit_by_email(
  p_email text,
  p_bundle text,
  p_scans integer,
  p_amount_usd numeric,
  p_external_id text,
  p_secret text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_result jsonb;
begin
  -- The inner function performs the shared-secret check and refuses an
  -- unknown caller. The wrapper does not relax that check.
  v_result := public.whop_credit_by_email(
    p_email, p_bundle, p_scans, p_amount_usd, p_external_id, p_secret
  );

  update public.credit_orders
     set source = 'peach'
   where external_id = p_external_id;

  return v_result;
end;
$$;

revoke all on function public.peach_credit_by_email(text, text, integer, numeric, text, text) from public;
grant execute on function public.peach_credit_by_email(text, text, integer, numeric, text, text) to anon, authenticated;
