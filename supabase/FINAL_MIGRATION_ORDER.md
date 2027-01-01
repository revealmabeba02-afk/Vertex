# Vertex final security migration order

This is a review-only runbook. Do not run any of it in production without a
verified database backup/PITR, an approved maintenance window and a tested
rollback.

## Prerequisites

- `credits_setup.sql` — credit balances/orders, shared `external_id`/`source`
  fields, `credit_order_by_email()` and the legacy helpers.
- `free_scans.sql` — daily free scans, `scan_charge_log` and the charge-returning
  `use_scan(text, text)`.
- `agent_money.sql` — seeds `agent_config` (the shared server secret). It must
  not overwrite an existing `money_secret` on rerun.
- `user_bans.sql` — `use_scan(text, text)` reads `user_bans`.
- `low_credit_alert.sql` — adds `credit_balances.low_alert_sent`.
- `feedback_setup.sql` — creates `feedback_messages` and the feedback RPCs.
- `q2_autopilot.sql` — creates `app_config`.
- `q3_insight.sql` — creates the Q3 flag/getter; Q3 stays off.
- `support_setup.sql` — support table/config/functions.
- `admin_audit_log.sql` and `admin_setup.sql` — admin audit/read functions.
- `manual_sale_setup.sql` and `peach_setup.sql` — optional source labels only.
  They call the neutral `credit_order_by_email()` created by
  `credits_setup.sql` (fresh install) or F-22 (existing install). Neither
  enables automatic provider crediting. On an existing install, apply F-22
  before re-running these optional wrappers.

## Required order

Fresh install:

1. `credits_setup.sql` (credit tables and the `agent_config` table)
2. `agent_money.sql` (seeds `agent_config.money_secret`/admin email; preserves
   an existing secret on rerun)
3. `admin_setup.sql` **before** `user_bans.sql` — CORRECTION (verified live on
   staging 2026-12-31): `user_bans.sql` replaces `admin_list_users()` with a
   wider return shape (adds `banned`), and Postgres forbids changing a
   function's return type with CREATE OR REPLACE (42P13). Correct sequence:
   run `admin_setup.sql` first, then `drop function if exists
   public.admin_list_users();`, then `user_bans.sql`. (On an existing install
   where `admin_list_users()` already returns the banned shape, skip the drop.)
4. `low_credit_alert.sql`
5. `free_scans.sql` (depends on `user_bans` and `low_alert_sent`)
6. `feedback_setup.sql`
7. `q2_autopilot.sql`
8. `q3_insight.sql` (Q3 remains off)
9. `support_setup.sql`
10. `admin_audit_log.sql` (also satisfies `admin_adjust_credits`' audit insert)
11. `scan_history.sql` — REQUIRED before `admin_recent_scans.sql` and
    `admin_scan_analytics.sql` below (both query `scan_history`). This file
    was missing from the original list; added after the staging audit.
12. `admin_buyers.sql`, `admin_month_comparison.sql`, `admin_recent_scans.sql`,
    `admin_scan_analytics.sql`, `broker_accounts.sql`, `content_posts.sql`,
    `link_clicks.sql`, `purchase_day_pattern.sql`, `scan_failures.sql`
    (these admin read helpers resolve `agent_config.admin_email`)
13. `f18_q2_lockdown.sql`
14. `f19_security_corrections.sql`
15. `f19_billing_security.sql`
16. `f20_final_security_corrections.sql`
17. `f21_final_blocker_corrections.sql`
18. `f22_whop_removal.sql` (creates the neutral fulfilment function, recreates
    the optional manual/Peach wrappers and drops the retired Whop function)
19. `f23_support_suggestion_restore.sql` (re-grants EXECUTE on the secret-gated
    AI support-suggestion writer that the F-21 sweep accidentally removed;
    applied to staging and production on 2027-01-01, production grant verified)
20. `f24_scan_history_source_starred.sql` (adds the `scan_history.source` and
    `starred` columns the current History API and admin usage RPC expect;
    applied to staging 2027-01-01 after a real scan exposed the missing source
    column. Production was read-only verified to already have both columns, so
    this is for staging/older installs and fresh migration completeness.)
21. Optional P1 agent persistence: `agent_persistence.sql` (agent memory, task
    and audit tables/RPCs). Applied to staging 2027-01-01 and activated only
    with `AGENT_PERSISTENCE=db`; leave the env flag off unless this migration
    has been applied. Production still requires separate owner approval.
22. Run the staging SQL tests and the read-only catalog audit.

Existing-install upgrade: take the verified backup/PITR first, then apply
F-19 security, F-19 billing, F-20, F-21, F-22, F-23 and F-24 in one reviewed
window with the matching code deploy. Apply `agent_persistence.sql` only when
enabling `AGENT_PERSISTENCE=db`; the code remains memory-only when that flag is
absent.
Do not re-run an old setup file unless it has been audited; several historical
files are not the current source of truth. The retired `whop_setup.sql` file is
intentionally absent from this branch; do not restore or re-run it.

## Code and SQL sequencing

The old `c6843de` server calls `refund_scan` and `admin_reply_support_message`.
F-19 revokes both. The new server calls `refund_scan_secure`,
`mark_scan_charge_completed`, `admin_send_support_reply`,
`admin_mark_order_paid_secure`, `admin_adjust_credits_secure` and the neutral
`credit_order_by_email`. The retired `whop_credit_by_email` function is dropped
by F-22 and must not be called by the new code.

Use a **single combined maintenance window**: apply the SQL and deploy the new
code together, with old manual support/refunds/scan calls expected to fail
closed only for the brief cutover, then verify immediately. Do not leave a long
migration-first or code-first gap.

A phased create-then-revoke release would require the migrations to be split
into separate create and revoke files; this branch does not provide that split,
so do not improvise it in production.

Do not deploy the new code without `f19_billing_security.sql`,
`f20_final_security_corrections.sql` and `f22_whop_removal.sql`, and do not
apply those migrations without a code deploy ready.

## Rollback

- Roll back code only to a version that still calls the hardened functions, or
  keep the SQL and accept that old manual support/refunds fail closed.
- Never restore `admin_reply_support_message`, `system_set_feedback_reply` or
  the old `refund_scan`/`refund_credit` grants.
- Never restore the old `system_set_ai_reply` body.
- Never restore the retired Whop webhook, checkout links or
  `whop_credit_by_email` function. Historical `credit_orders` rows with source
  'whop' are records, not an active integration.
- If a migration must be replaced, replace it with another suggestion-only,
  per-charge, secret-gated version.

## Verification

- Apply the current SQL tests in a disposable staging project:
  `f19_security_corrections_test.sql`, `f19_billing_security_test.sql`,
  `f20_final_security_test.sql`, `f21_admin_read_test.sql`,
  `f22_scan_idempotency_test.sql` and `f23_whop_removal_test.sql`.
- The older `f18_q2_lockdown_test.sql` exercises the pre-F-19 email-only sender
  and is historical; do not use it as the current security proof.
- Confirm direct authenticated calls to old financial/refund/support RPCs fail.
- Confirm `refund_scan_secure` rejects a second refund for the same charge.
- Confirm `recover_orphaned_scan_charges` refunds only pending charges whose
  lease has expired, and never an active lease or completed result.
- Confirm `whop_credit_by_email` is absent and `/api/webhooks/whop` is not an
  active route; historical `credit_orders.source='whop'` rows remain readable.
- Confirm bank-transfer and PayPal.Me claim flows still create pending orders
  and still require manual owner confirmation.
- Confirm Q3 `admin_set_q3_insight` is not executable by clients and the flag is
  false.
- Confirm `feedback_messages` exists before F-19.
- Confirm `CREDIT_FULFILL_SECRET` matches `agent_config.money_secret` without
  printing either value.
- Confirm `agent_config.admin_email` matches Render `ADMIN_EMAIL`; the database
  and server admin identity must be the same.
- Confirm `ADMIN_PIN` and `ADMIN_ENTRY_KEY` are set before using `/admin`.
