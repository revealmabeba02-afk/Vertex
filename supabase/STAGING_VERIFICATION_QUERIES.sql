-- ============================================================================
-- Vertex staging — POST-MIGRATION VERIFICATION (read-only)
-- ============================================================================
-- DRAFT prepared for owner review. Do NOT run until the 27-file chain has
-- been applied to the STAGING project (wdiiuuopujutpexbwvjm) with explicit
-- owner approval. Every query below is SELECT-only; nothing here writes.
-- The *_test.sql files referenced by FINAL_MIGRATION_ORDER.md do not exist
-- in the repo, so verification is done with these hand-written checks.
-- ============================================================================

-- 1. All seven dashboard RPCs exist
SELECT routine_name
FROM information_schema.routines
WHERE routine_schema = 'public'
  AND routine_name IN (
    'admin_user_count', 'admin_paying_users_count', 'admin_scan_analytics',
    'admin_paid_summary_secure', 'admin_list_users_secure',
    'admin_list_pending_orders_secure', 'admin_recent_scans_secure'
  )
ORDER BY routine_name;
-- Expected: 7 rows

-- 2. Credit system exists (use_scan is the deduction entry point)
SELECT routine_name
FROM information_schema.routines
WHERE routine_schema = 'public'
  AND routine_name IN ('use_scan', 'refund_scan_secure', 'my_credit_balance', 'spend_credit', 'credit_order_by_email')
ORDER BY routine_name;
-- Expected: 5 rows

-- 3. agent_config seeded (never prints the secret, only sanity flags)
SELECT id,
       admin_email,
       (money_secret IS NOT NULL AND length(money_secret) >= 24) AS secret_shape_ok
FROM public.agent_config
WHERE id = 1;
-- Expected: 1 row, admin_email = revealmabeba02@gmail.com, secret_shape_ok = true

-- 4. Core tables exist
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('credit_balances', 'credit_orders', 'scan_history', 'support_messages', 'link_clicks', 'admin_audit_log', 'agent_config')
ORDER BY table_name;
-- Expected: 7 rows

-- 5. RLS enabled on the sensitive tables
SELECT tablename, rowsecurity
FROM pg_tables
WHERE schemaname = 'public'
  AND tablename IN ('credit_balances', 'credit_orders', 'agent_config', 'scan_history', 'support_messages')
ORDER BY tablename;
-- Expected: rowsecurity = true for every row

-- 6. Retired Whop function is gone (F22)
SELECT count(*) AS whop_functions_remaining
FROM information_schema.routines
WHERE routine_schema = 'public' AND routine_name = 'whop_credit_by_email';
-- Expected: 0

-- 7. Staging test account exists (owner login for the scanner proof)
SELECT count(*) AS staging_users FROM auth.users;
-- Expected: >= 1 (the owner test account created in the dashboard)
