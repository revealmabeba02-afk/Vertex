# Vertex staging without a card — local backend + Cloudflare quick tunnel

## Why not Render
Render's new-service flow demands a card (Add Card dialog). Owner rule: **no card,
no paid services.** The `vertex-test` blueprint in `render.yaml` stays for a possible
future; staging testing does not depend on it.

## The free path (already installed: cloudflared 2026.10.7)
1. Owner creates `server/.env.staging.local` (gitignored) with **staging-only** values:
   staging Supabase URL/anon key, staging `CREDIT_FULFILL_SECRET` (the value generated
   for the test service — copy from Render env settings before discarding that form, or
   generate a fresh one locally: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`),
   fresh `ADMIN_PIN` / `ADMIN_ENTRY_KEY` / `COMMAND_PROXY_SECRET`, `ADMIN_EMAIL`.
   FXSynapse/Groq keys only if test scans may spend their free quota.
2. `powershell -File scripts/run-staging-local.ps1` — loads staging env into the process
   (production `.env` cannot override process env), refuses to start unless
   `SUPABASE_URL` is the staging project, serves on 127.0.0.1:8778.
3. Add `-Tunnel` for a free `https://*.trycloudflare.com` URL (no account, no card).
   PC must stay on; URL changes each run; fine for owner device testing.

## Initialising the empty staging database (approval-gated, in batches)
Staging (`wdiiuuopujutpexbwvjm`) is empty: no tables, one owner auth user.
Execute in the Supabase SQL Editor, **batch by batch**, verifying between batches
with `supabase/STAGING_VERIFICATION_QUERIES.sql` (read-only, safety-checked).
Stop-and-report points marked ⛔.

### Batch G1 — core credits (5 files)
`credits_setup.sql` → `agent_money.sql` ⛔ *replace `'PASTE_SECRET_HERE'` with the staging
`CREDIT_FULFILL_SECRET` value before running* → `user_bans.sql` → `low_credit_alert.sql` →
`free_scans.sql` → verify: tables `credit_balances/credit_orders/agent_config`, routines
`use_scan`, `spend_credit`, `my_credit_balance`.

### Batch G2 — support/feedback (4 files)
`feedback_setup.sql` → `q2_autopilot.sql` → `q3_insight.sql` (Q3 stays off) →
`support_setup.sql` → verify `support_messages` exists.

### Batch G3 — audit, history, admin reads (12 files)
`admin_audit_log.sql` → `scan_history.sql` → `admin_setup.sql` → `admin_buyers.sql` →
`admin_month_comparison.sql` → `admin_recent_scans.sql` → `admin_scan_analytics.sql` →
`broker_accounts.sql` → `content_posts.sql` → `link_clicks.sql` →
`purchase_day_pattern.sql` → `scan_failures.sql` → verify the 7 dashboard RPCs exist.

### Batch G4 — security chain (6 files, one transaction at a time)
`f18_q2_lockdown.sql` → `f19_security_corrections.sql` → `f19_billing_security.sql` →
`f20_final_security_corrections.sql` → `f21_final_blocker_corrections.sql` →
`f22_whop_removal.sql` → verify `_secure` wrappers + Whop function gone.

### Test credits (staging only)
Grant the staging owner test account free scans/credits **on staging only** (staging SQL
by owner). Production balances are never touched.

### Rollback (empty DB advantage)
Nothing exists to lose: re-running any file is idempotent. Full reset = delete the
staging project in Supabase dashboard and recreate it (loses only the test auth user,
which takes one minute to recreate). Partial undo = drop the specific function/table
created by the batch being undone.

## After G1–G4 + credits
Owner logs into the tunnel URL on their phone → uploads chart → H4 → Scan →
evidence: login held, no bounce, real result, credit deducted, error/refund path checked.
Only then: merge/deploy decisions. Production remains untouched throughout.
