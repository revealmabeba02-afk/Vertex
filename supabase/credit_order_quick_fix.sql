-- Run once in Supabase → SQL Editor if the $4.99 Taster bundle fails to start
-- an order ("Unknown bundle"). The original function only knew starter, trader
-- and pro, but the app sends "quick" for the 10-scan Taster pack.
--
-- Safe to run more than once. It replaces only this function.

create or replace function public.create_credit_order(p_bundle text)
returns public.credit_orders
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scans integer;
  v_amount numeric(10,2);
  v_order public.credit_orders;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  if p_bundle = 'quick' then
    v_scans := 10; v_amount := 4.99;
  elsif p_bundle = 'starter' then
    v_scans := 20; v_amount := 8.99;
  elsif p_bundle = 'trader' then
    v_scans := 60; v_amount := 12.99;
  elsif p_bundle = 'pro' then
    v_scans := 150; v_amount := 19.99;
  else
    raise exception 'Unknown bundle';
  end if;

  insert into public.credit_orders (user_id, bundle, scans, amount_usd, status)
  values (auth.uid(), p_bundle, v_scans, v_amount, 'pending')
  returning * into v_order;

  return v_order;
end;
$$;
revoke all on function public.create_credit_order(text) from public;
grant execute on function public.create_credit_order(text) to authenticated;
