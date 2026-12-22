# Vertex Sandbox Setup Guide

Purpose: a complete, isolated environment for the customer journey and billing tests. Never point this at production.

---

## 0. Prerequisites

- Node.js 22 LTS, Git (installed on this machine).
- The working copy: `C:\Users\respo\Documents\Vertex-UI-Phase1`.
- A fresh Supabase project (free tier is enough).
- Optional: Peach sandbox account, a vision provider test key, a Resend test key.
- A public HTTPS tunnel for Peach webhooks (Cloudflare Tunnel or ngrok).

## 1. Create the Supabase sandbox

1. supabase.com → New project, name `vertex-sandbox-<date>`, separate from production.
2. Generate a new database password and store it in a password manager.
3. Auth settings: for testing, disable "Confirm email" initially; re-enable it for the email tests.
4. Auth → URL Configuration: Site URL = your tunnel or `http://localhost:3000`, and add `http://localhost:3000/**` to redirects.
5. Project Settings → API: copy the Project URL and the anon/publishable key into `server/.env`.

Never paste production keys into the sandbox.

## 2. Apply the SQL

Use the sandbox SQL editor (or psql with the sandbox connection string). Run top to bottom, one file at a time, and stop on any error.

### Group A — core order from `supabase/FINAL_MIGRATION_ORDER.md`
1. `credits_setup.sql`
2. `agent_money.sql`
3. `user_bans.sql`
4. `low_credit_alert.sql`
5. `free_scans.sql`
6. `feedback_setup.sql`
7. `q2_autopilot.sql`
8. `q3_insight.sql`
9. `support_setup.sql`
10. `admin_audit_log.sql`
11. `admin_setup.sql`
12. `admin_buyers.sql`, `admin_month_comparison.sql`, `admin_recent_scans.sql`, `admin_scan_analytics.sql`, `broker_accounts.sql`, `content_posts.sql`, `link_clicks.sql`, `purchase_day_pattern.sql`, `scan_failures.sql`
13. `f18_q2_lockdown.sql`
14. `f19_security_corrections.sql`
15. `f19_billing_security.sql`
16. `f20_final_security_corrections.sql`
17. `f21_final_blocker_corrections.sql`
18. `f22_whop_removal.sql`

Optional payment wrappers (apply after F-22): `manual_sale_setup.sql`, `peach_setup.sql`.

### Group B — feature SQL that the runbook does NOT list
The runbook is a security order, not a full bootstrap. Without these, history, preferences, referrals, news, nudges, journal, source tracking and account deletion fail at runtime. Apply after Group A in this order:

1. `user_prefs.sql`
2. `scan_history.sql`
3. `scan_history_starred.sql`
4. `trade_journal.sql`
5. `referrals.sql`
6. `social_source_setup.sql`
7. `news_signals.sql`
8. `nudge_log.sql`
9. `weekly_recap.sql`
10. `self_delete_account.sql`
11. `credit_order_quick_fix.sql`
12. `admin_user_enrichment.sql`
13. `keepalive_cron.sql` (optional, production keepalive only)

Do **not** apply `PASTE-1-admin-users.sql` or `PASTE-2-billing-hardening.sql`: they are manual repackagings that duplicate the numbered migrations (PASTE-2 contains the same `use_scan` as `f19_billing_security.sql`). `f19_catalog_audit.sql` is a read-only audit, not a migration.

## 3. Configure secrets

In the sandbox SQL editor (never in chat):
- `agent_money.sql` seeds `public.agent_config.money_secret` and `admin_email`. Read `money_secret` once and put it in `server/.env` as `CREDIT_FULFILL_SECRET` (≥ 24 chars).
- Set `agent_config.admin_email` to your sandbox `ADMIN_EMAIL`.
- Read `support_config.support_secret` into `SUPPORT_FULFILL_SECRET` (see `F19_SECRET_ROTATION.md`).
- Generate `SCAN_TOKEN_SECRET`, `AGENT_MONEY_SECRET`, `ADMIN_PIN`, `ADMIN_PIN_BACKUP`, `ADMIN_ENTRY_KEY` locally.

Clear the SQL editor history after copying secrets.

## 4. Server environment

Copy `docs/sandbox.env.example` over `server/.env` (keep the sandbox values only) and fill it in. Minimum:
`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `CREDIT_FULFILL_SECRET`, `FXSYNAPSE_API_KEY`, one vision key, `ADMIN_EMAIL`, `ADMIN_PIN`, `ADMIN_ENTRY_KEY`, `PUBLIC_BASE_URL`.

Then:
```powershell
cd server
npm ci
npm start
```
Open http://localhost:3000 and check `/api/health` shows `"accounts": true`.

## 5. Peach sandbox (optional, for card flow)

- Peach sandbox dashboard → API credentials (client id/secret, merchant id, entity id) and webhook secret.
- `PEACH_ENV=sandbox`, `PUBLIC_BASE_URL=<https tunnel>` so Peach can reach `/api/webhooks/peach`.
- Set `PEACH_ZAR_*` equal to the bundle prices, or the webhook intentionally refuses to auto-credit.
- Use Peach test cards only. No real money.

## 6. Test accounts

Create in the sandbox Auth (example.invalid addresses only):
- owner/admin (`ADMIN_EMAIL`),
- fresh user with no credits,
- credited user,
- banned user,
- a second user for concurrency.

## 7. Verify and test

1. Run the six SQL tests after Group A: `f19_security_corrections_test.sql`, `f19_billing_security_test.sql`, `f20_final_security_test.sql`, `f21_admin_read_test.sql`, `f22_scan_idempotency_test.sql`, `f23_whop_removal_test.sql`. All are transactional and roll back.
2. Run the manual scenarios in `vertex-sandbox-integration-plan-2026-12-22.md` (credits, refunds, duplicate payment, auth/email, admin, restart, concurrency).
3. Keep a record of each result; never paste keys or customer data.

## 8. Exact next actions needed to connect the sandbox

1. Owner creates the Supabase sandbox project and provides the URL + anon key (and DB/SQL access).
2. Owner approves (or supplies) a vision provider test key and a test FXSynapse key.
3. Owner decides whether to test Peach now; if yes, provide sandbox credentials + a tunnel.
4. Owner provides an email sender for confirmation/reset tests.
5. Then I apply the SQL in the order above, start the server, run the six SQL tests and the manual matrix, and report real results.

## 9. Cleanup

Revoke/rotate sandbox keys, delete test users, and delete the sandbox project when finished. Never copy sandbox data back into production.
