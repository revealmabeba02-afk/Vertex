-- Optional: run this once in Supabase so manual EFT/cash sales show "manual"
-- as the source in Admin -> Buyers instead of "whop".
--
-- Requires supabase/whop_setup.sql to have been run first (it creates the
-- credit_orders.source / external_id columns and whop_credit_by_email()).
-- The server falls back to whop_credit_by_email() if this wrapper is absent,
-- so manual sales still credit without it.
--
-- Safe to run more than once.

create or replace function public.manual_credit_by_email(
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
  v_result := public.whop_credit_by_email(
    p_email, p_bundle, p_scans, p_amount_usd, p_external_id, p_secret
  );

  update public.credit_orders
     set source = 'manual'
   where external_id = p_external_id;

  return v_result;
end;
$$;

revoke all on function public.manual_credit_by_email(text, text, integer, numeric, text, text) from public;
grant execute on function public.manual_credit_by_email(text, text, integer, numeric, text, text) to anon, authenticated;
