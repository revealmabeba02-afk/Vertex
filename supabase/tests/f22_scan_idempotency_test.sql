-- ============================================================================
-- F-22 scan charge / replay / refund / recovery verification (staging only)
-- ============================================================================
-- Run after F-19 billing and F-20/F-21. Creates a disposable auth user and
-- rolls back. It never prints a secret or returns customer data.
-- ============================================================================

begin;

do $$
declare
  v_user uuid := gen_random_uuid();
  v_email text := 'f22-test-' || replace(v_user::text, '-', '') || '@example.invalid';
  v_secret text;
  v_charge uuid;
  v_charge2 uuid;
  v_charge3 uuid;
  v_charge4 uuid;
  v_result jsonb;
  v_state jsonb;
  v_balance integer;
  v_count integer;
  v_same boolean;
  v_order1 public.credit_orders;
  v_order2 public.credit_orders;
begin
  select money_secret into v_secret from public.agent_config where id = 1;
  if v_secret is null or length(v_secret) < 24 then
    raise exception 'agent_config secret is missing or too short';
  end if;

  insert into auth.users
    (id, email, encrypted_password, email_confirmed_at, created_at, updated_at)
  values
    (v_user, v_email, crypt('f22-test-password', gen_salt('bf')), now(), now(), now())
  on conflict (id) do nothing;

  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', v_user, 'email', v_email, 'role', 'authenticated')::text,
    true
  );

  -- Durable claim/order idempotency: same key returns the same pending order.
  v_order1 := public.create_credit_order_idempotent('quick', 'f22-claim-key');
  v_order2 := public.create_credit_order_idempotent('quick', 'f22-claim-key');
  if v_order1.id is distinct from v_order2.id then
    raise exception 'duplicate claim key created a second order';
  end if;

  -- First real charge.
  v_result := public.use_scan('f22-key-1', 'f22-test-owner');
  v_charge := (v_result ->> 'charge_id')::uuid;
  if v_charge is null then
    raise exception 'use_scan did not return a charge id';
  end if;
  if (v_result ->> 'replayed')::boolean is true then
    raise exception 'first use_scan was incorrectly marked replayed';
  end if;

  -- Same durable request while active: same charge, processing, no new charge.
  v_result := public.use_scan('f22-key-1', 'f22-test-owner');
  v_same := (v_result ->> 'charge_id')::uuid = v_charge;
  if not v_same or (v_result ->> 'status') <> 'processing' then
    raise exception 'active duplicate did not return the same processing charge';
  end if;

  -- Persist a result, then duplicate request returns completed with same id.
  v_result := public.save_scan_result(
    v_charge, '{"market_bias":"Bullish","confidence":71}'::jsonb, 'H4', v_secret
  );
  if (v_result ->> 'saved')::boolean is not true then
    raise exception 'save_scan_result did not save';
  end if;
  v_result := public.use_scan('f22-key-1', 'f22-test-owner');
  v_same := (v_result ->> 'charge_id')::uuid = v_charge;
  if not v_same or (v_result ->> 'status') <> 'completed' then
    raise exception 'completed duplicate did not return the same completed charge';
  end if;

  v_state := public.get_scan_state(v_charge);
  if (v_state ->> 'status') <> 'completed' or (v_state -> 'analysis') is null then
    raise exception 'get_scan_state did not return the stored result';
  end if;

  -- Completed charges cannot be refunded.
  v_result := public.refund_scan_secure(v_charge, v_user, v_secret);
  if (v_result ->> 'refunded')::boolean is true then
    raise exception 'completed charge was refunded';
  end if;

  -- Paid charge: refund twice, only one credit returned.
  insert into public.credit_balances (user_id, balance)
  values (v_user, 1)
  on conflict (user_id) do update set balance = 1;

  insert into public.scan_charge_log
    (user_id, source, charged_on, status, lease_until)
  values
    (v_user, 'paid', current_date, 'pending', now() - interval '1 minute')
  returning charge_id into v_charge2;

  v_result := public.refund_scan_secure(v_charge2, v_user, v_secret);
  if (v_result ->> 'refunded')::boolean is not true then
    raise exception 'first paid refund was refused';
  end if;
  v_result := public.refund_scan_secure(v_charge2, v_user, v_secret);
  if (v_result ->> 'refunded')::boolean is true then
    raise exception 'duplicate paid refund was allowed';
  end if;
  select balance into v_balance from public.credit_balances where user_id = v_user;
  if v_balance <> 2 then
    raise exception 'duplicate refund changed the balance to % (expected 2)', v_balance;
  end if;

  -- Completed charge: refund refused and balance unchanged.
  insert into public.scan_charge_log
    (user_id, source, charged_on, status, completed_at, lease_until)
  values
    (v_user, 'paid', current_date, 'completed', now(), null)
  returning charge_id into v_charge3;

  v_result := public.refund_scan_secure(v_charge3, v_user, v_secret);
  if (v_result ->> 'refunded')::boolean is true then
    raise exception 'completed paid charge was refunded';
  end if;
  select balance into v_balance from public.credit_balances where user_id = v_user;
  if v_balance <> 2 then
    raise exception 'completed-charge refund changed the balance to %', v_balance;
  end if;

  -- Expired pending charge: recovery refunds exactly once.
  insert into public.scan_charge_log
    (user_id, source, charged_on, status, lease_until)
  values
    (v_user, 'paid', current_date, 'pending', now() - interval '1 minute')
  returning charge_id into v_charge4;

  v_count := public.recover_orphaned_scan_charges(v_secret);
  if v_count < 1 then
    raise exception 'recovery did not refund the expired charge';
  end if;
  v_count := public.recover_orphaned_scan_charges(v_secret);
  if v_count <> 0 then
    raise exception 'second recovery refunded the same charge again';
  end if;
  select balance into v_balance from public.credit_balances where user_id = v_user;
  if v_balance <> 3 then
    raise exception 'recovery balance is % (expected 3)', v_balance;
  end if;

  -- Active lease must not be recovered.
  insert into public.scan_charge_log
    (user_id, source, charged_on, status, lease_until)
  values
    (v_user, 'paid', current_date, 'pending', now() + interval '10 minutes')
  returning charge_id into v_charge4;
  v_count := public.recover_orphaned_scan_charges(v_secret);
  if v_count <> 0 then
    raise exception 'active lease was recovered';
  end if;
  select balance into v_balance from public.credit_balances where user_id = v_user;
  if v_balance <> 3 then
    raise exception 'active lease changed the balance to %', v_balance;
  end if;
end $$;

rollback;
