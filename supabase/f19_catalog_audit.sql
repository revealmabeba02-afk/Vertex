-- ============================================================================
-- Vertex F-19 — read-only catalog audit (staging/owner review)
-- ============================================================================
-- This script does not create, alter, drop, insert or update anything.
-- Run it in a staging Supabase project (or an owner-approved read-only
-- production session) BEFORE applying f19_security_corrections.sql.
--
-- It does not print function bodies or secrets. It reports names, signatures,
-- owners, ACLs, configuration, privilege booleans, trigger/rule names,
-- publication names and audit findings.
-- ============================================================================

-- 1. Public functions that match visible-reply write/wrapper patterns.
select
  n.nspname as schema_name,
  p.proname as function_name,
  p.oid::regprocedure::text as signature,
  pg_get_userbyid(p.proowner) as owner,
  p.proacl::text as acl,
  p.proconfig::text as proconfig,
  (pg_get_functiondef(p.oid) ~* '(support_messages|feedback_messages)') as touches_reply_tables,
  (
    pg_get_functiondef(p.oid) ~* '(set[[:space:]]+"?reply"?[[:space:]]*=|replied_by[[:space:]]*=[[:space:]]*''ai''|system_set_feedback_reply|admin_reply_support_message|admin_send_support_reply)'
    or (
      pg_get_functiondef(p.oid) ~* 'insert[[:space:]]+into[[:space:]]+public\.(support_messages|feedback_messages)'
      and pg_get_functiondef(p.oid) ~* '\breply\b'
    )
  ) as matches_reply_write_pattern
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname not in ('pg_catalog', 'information_schema')
  and p.prokind = 'f'
order by n.nspname, p.proname, p.oid::regprocedure::text;

-- 2. Explicit ACLs for the known reply-related functions.
select
  p.oid::regprocedure::text as signature,
  pg_get_userbyid(p.proowner) as owner,
  p.proacl::text as acl,
  p.proconfig::text as proconfig,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_can_execute,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_can_execute
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'system_set_ai_reply',
    'admin_send_support_reply',
    'admin_reply_support_message',
    'system_set_feedback_reply',
    'admin_list_support_messages',
    'admin_list_feedback',
    'create_support_message',
    'create_feedback_message',
    'admin_mark_order_paid',
    'admin_mark_order_paid_secure',
    'admin_adjust_credits',
    'admin_adjust_credits_secure',
    'admin_set_user_banned',
    'admin_set_user_banned_secure',
    'admin_set_q3_insight',
    'billing_secret_ok',
    'refund_scan',
    'refund_credit',
    'refund_scan_secure',
    'mark_scan_charge_completed',
    'recover_orphaned_scan_charges',
    'save_scan_result',
    'get_scan_state',
    'admin_secure_ok',
    'admin_list_users_secure',
    'admin_list_buyers_secure',
    'admin_list_support_messages_secure',
    'admin_list_feedback_secure',
    'admin_list_broker_accounts_secure',
    'admin_get_audit_log_secure',
    'admin_recent_scans_secure',
    'admin_list_pending_orders_secure',
    'admin_paid_summary_secure',
    'admin_set_maintenance',
    'admin_user_scan_counts',
    'create_credit_order_idempotent'
  )
order by p.proname, p.oid::regprocedure::text;

-- 3. Non-internal triggers on the customer reply tables.
select
  n.nspname as schema_name,
  c.relname as table_name,
  t.tgname as trigger_name
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
where not t.tgisinternal
  and n.nspname = 'public'
  and c.relname in ('support_messages', 'feedback_messages')
order by c.relname, t.tgname;

-- 4. Rules on the customer reply tables.
select
  n.nspname as schema_name,
  c.relname as table_name,
  rw.rulename as rule_name
from pg_rewrite rw
join pg_class c on c.oid = rw.ev_class
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('support_messages', 'feedback_messages')
order by c.relname, rw.rulename;

-- 5. Realtime publications that include the customer reply tables.
select pubname, schemaname, tablename
from pg_publication_tables
where schemaname = 'public'
  and tablename in ('support_messages', 'feedback_messages')
order by pubname, tablename;

-- 6. Table-level privileges for anon/authenticated.
select
  c.relname as table_name,
  has_table_privilege('anon', c.oid, 'SELECT') as anon_select,
  has_table_privilege('anon', c.oid, 'INSERT') as anon_insert,
  has_table_privilege('anon', c.oid, 'UPDATE') as anon_update,
  has_table_privilege('anon', c.oid, 'DELETE') as anon_delete,
  has_table_privilege('authenticated', c.oid, 'SELECT') as authenticated_select,
  has_table_privilege('authenticated', c.oid, 'INSERT') as authenticated_insert,
  has_table_privilege('authenticated', c.oid, 'UPDATE') as authenticated_update,
  has_table_privilege('authenticated', c.oid, 'DELETE') as authenticated_delete
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('support_messages', 'feedback_messages', 'support_config', 'support_security_audit', 'scan_charge_log', 'scan_recovery_log')
order by c.relname;

-- 7. Column privileges for the private suggestion column.
select
  c.relname as table_name,
  a.attname as column_name,
  has_column_privilege('anon', c.oid, a.attnum, 'SELECT') as anon_select,
  has_column_privilege('authenticated', c.oid, a.attnum, 'SELECT') as authenticated_select
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
where n.nspname = 'public'
  and c.relname in ('support_messages', 'feedback_messages')
  and a.attname in ('reply', 'ai_suggestion', 'status', 'replied_by', 'created_at', 'replied_at')
order by c.relname, a.attname;

-- 8. RLS policies on the customer reply tables.
select schemaname, tablename, policyname, permissive, roles::text, cmd, qual, with_check
from pg_policies
where schemaname = 'public'
  and tablename in ('support_messages', 'feedback_messages', 'support_config', 'support_security_audit')
order by tablename, policyname;

-- 9. Support config strength without printing the secret.
select
  exists (select 1 from public.support_config where id = 1) as config_exists,
  (select length(support_secret) >= 32 from public.support_config where id = 1) as secret_is_strong
from (select 1) x;

-- The F-19 migration creates support_security_audit and records its own
-- findings. Query that table after the migration, not before it.
