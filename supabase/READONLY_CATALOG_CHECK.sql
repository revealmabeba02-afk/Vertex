-- ============================================================================
-- Vertex — read-only "does this Supabase project match this build?" check
-- ============================================================================
-- Run in the Supabase SQL editor of the project you want to inspect.
-- READ ONLY: no create/alter/drop/insert/update, no function calls, no secrets
-- printed. Paste the text result back (names/missing lists only).
--
-- This works on an existing project (e.g. "the one I have") BEFORE any
-- migration is applied, so we can see exactly what is present and what is not.
-- ============================================================================

with required_fn(name) as (values
  ('admin_add_content_post'), ('admin_adjust_credits_secure'), ('admin_credit_order'),
  ('admin_delete_content_post'), ('admin_link_click_summary'), ('admin_list_content_posts'),
  ('admin_log_action'), ('admin_mark_order_paid_secure'), ('admin_month_comparison'),
  ('admin_paying_users_count'), ('admin_purchase_day_pattern'), ('admin_scan_analytics'),
  ('admin_scan_failure_summary'), ('admin_send_support_reply'), ('admin_set_content_post_status'),
  ('admin_set_feedback_status'), ('admin_set_user_banned_secure'), ('admin_source_visit_summary'),
  ('admin_user_count'), ('admin_user_sources'), ('can_unlock_news_signal'), ('claim_nudge'),
  ('claim_referral_code'), ('create_credit_order'), ('create_credit_order_idempotent'),
  ('create_feedback_message'), ('create_support_message'), ('credit_order_by_email'),
  ('free_scans_remaining'), ('get_scan_state'), ('has_broker_access'), ('list_pending_orders'),
  ('log_source_visit'), ('manual_credit_by_email'), ('mark_scan_charge_completed'),
  ('my_credit_balance'), ('my_referral_code'), ('my_referral_stats'), ('news_signals_remaining'),
  ('peach_credit_by_email'), ('recover_orphaned_scan_charges'), ('refund_scan_secure'),
  ('reward_referral_on_purchase'), ('save_scan_result'), ('self_delete_account'),
  ('set_my_source'), ('spend_credits_for_news_unlock'), ('system_set_ai_reply'), ('use_scan'),
  ('weekly_recap_claim_if_due'), ('weekly_recap_data')
), present_fn as (
  select distinct p.proname as name
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
)
select 'FUNCTIONS' as section,
  (select count(*) from required_fn) as required,
  (select count(*) from required_fn r where exists (select 1 from present_fn p where p.name = r.name)) as present,
  (select count(*) from required_fn r where not exists (select 1 from present_fn p where p.name = r.name)) as missing,
  (select coalesce(string_agg(r.name, ', ' order by r.name), 'none')
     from required_fn r where not exists (select 1 from present_fn p where p.name = r.name)) as missing_names;

with required_tbl(name) as (values
  ('admin_audit_log'), ('agent_config'), ('app_config'), ('broker_accounts'), ('content_posts'),
  ('credit_balances'), ('credit_orders'), ('feedback_messages'), ('free_scan_log'), ('link_clicks'),
  ('news_signal_unlocks'), ('nudge_log'), ('referral_codes'), ('referrals'), ('scan_charge_log'),
  ('scan_failures'), ('scan_history'), ('scan_recovery_log'), ('source_visits'), ('support_config'),
  ('support_messages'), ('support_security_audit'), ('trade_journal'), ('user_bans'), ('user_prefs'),
  ('user_sources')
), present_tbl as (
  select tablename as name from pg_tables where schemaname = 'public'
)
select 'TABLES' as section,
  (select count(*) from required_tbl) as required,
  (select count(*) from required_tbl r where exists (select 1 from present_tbl p where p.name = r.name)) as present,
  (select count(*) from required_tbl r where not exists (select 1 from present_tbl p where p.name = r.name)) as missing,
  (select coalesce(string_agg(r.name, ', ' order by r.name), 'none')
     from required_tbl r where not exists (select 1 from present_tbl p where p.name = r.name)) as missing_names;

-- Config sanity WITHOUT printing any secret value.
-- to_regclass guards keep this query runnable even if a config table is absent.
select 'CONFIG' as section,
  (to_regclass('public.agent_config') is not null) as agent_config_exists,
  (to_regclass('public.support_config') is not null) as support_config_exists,
  case when to_regclass('public.agent_config') is not null
       then (select count(*) from public.agent_config) else 0 end as agent_config_rows,
  case when to_regclass('public.agent_config') is not null
       then (select coalesce(min(length(money_secret)), 0) >= 24 from public.agent_config) else false end as money_secret_long_enough,
  case when to_regclass('public.agent_config') is not null
       then (select coalesce(bool_or(admin_email is not null and admin_email <> ''), false) from public.agent_config) else false end as admin_email_set,
  case when to_regclass('public.support_config') is not null
       then (select coalesce(min(length(support_secret)), 0) >= 24 from public.support_config) else false end as support_secret_long_enough;

-- Auth user count only (no emails, no IDs, no personal data).
select 'AUTH' as section, (select count(*) from auth.users) as user_count;
