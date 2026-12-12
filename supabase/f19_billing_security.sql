-- ============================================================================
-- Vertex F-19 — billing refund hardening
-- ============================================================================
-- REVIEW ONLY. Apply after credits_setup.sql / free_scans.sql and after the
-- owner has verified CREDIT_FULFILL_SECRET matches public.agent_config.
--
-- Why this exists:
--   refund_scan(text) and refund_credit() were executable by every signed-in
--   user. A customer could call them directly and mint paid credits or refill
--   free scans without a scan ever failing. This migration revokes those
--   client paths and replaces the server path with a secret-gated function.
--
-- Prerequisites:
--   * public.credit_balances and public.free_scan_log exist;
--   * public.agent_config(id = 1, money_secret) exists and holds the same
--     secret as Render CREDIT_FULFILL_SECRET.
--
-- If agent_config is missing or the secret does not match, refunds fail closed.
-- They never fall back to auth.uid() or a client-supplied user id without the
-- secret. A failed refund must be reconciled by the owner, not silently
-- converted into free credits.
-- ============================================================================

begin;

-- Remove the public mint paths. Conditional so this file is rerun-safe on a
-- database that never had the legacy refund_credit().
do $$
begin
  if to_regprocedure('public.refund_scan(text)') is not null then
    execute 'revoke all on function public.refund_scan(text) from public, anon, authenticated';
  end if;
  if to_regprocedure('public.refund_credit()') is not null then
    execute 'revoke all on function public.refund_credit() from public, anon, authenticated';
  end if;
end $$;

create or replace function public.refund_scan_secure(
  p_user_id uuid,
  p_source text,
  p_secret text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_secret text;
begin
  if p_user_id is null then
    raise exception 'User is required';
  end if;
  if p_source not in ('free', 'paid') then
    raise exception 'Unknown scan source';
  end if;

  if to_regclass('public.agent_config') is null then
    raise exception 'Billing refunds are not configured';
  end if;

  select money_secret into v_secret
  from public.agent_config
  where id = 1;

  if v_secret is null
     or length(v_secret) < 24
     or p_secret is distinct from v_secret then
    raise exception 'Not authorized';
  end if;

  if p_source = 'free' then
    update public.free_scan_log
      set count = greatest(count - 1, 0)
      where user_id = p_user_id and scan_date = current_date;
  else
    insert into public.credit_balances (user_id, balance)
    values (p_user_id, 0)
    on conflict (user_id) do nothing;

    update public.credit_balances
      set balance = balance + 1, updated_at = now()
      where user_id = p_user_id;
  end if;
end;
$$;

revoke all on function public.refund_scan_secure(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.refund_scan_secure(uuid, text, text)
  to anon, authenticated;

commit;
