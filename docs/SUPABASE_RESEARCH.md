# Supabase connection — research findings and exact plan

Date: 2026-12-24
Branch: `reconcile/phase1` (`C:\Users\respo\Documents\Vertex-Reconcile`)
Status: research + read-only tooling done. **No project connected, no migration applied, no secrets handled, no deploy.**
Owner decision: **use the existing Supabase project**. Next action is the read-only audit (section 5); no writes until that result is reviewed and a backup/PITR is confirmed.

---

## 1. What we found on this machine

| Item | Finding |
|---|---|
| `Vertex-UI-Phase1/server/.env` | Contains **dummy placeholders only** (`https://dummy.supabase.co`, `dummy-anon-key`, `dummy-local-...`). There is no real Supabase project configured locally. |
| `Vertex-Reconcile/server/.env` | Absent (deliberately). |
| Supabase CLI / `psql` / Docker | **Not installed.** |
| `cloudflared` | **Installed** (`C:\Program Files (x86)\cloudflared\cloudflared.exe`) — usable later for a public HTTPS tunnel if webhooks are tested. |
| SQL migrations in repo | 44 `.sql` files, 81 function definitions, 26 tables. |
| Server code requirements | 51 RPC names + 8 direct REST table paths. |
| **Real defect found #1** | `has_broker_access` is called in `server/server.js` (lines 3647, 3678 of the reconcile copy) but **does not exist in any SQL migration** in either branch. One call catches errors; the other (`await supabaseRpc("has_broker_access", ...)`) does not, so `/app` broker gating can throw once Supabase is live. |
| **Real defect found #2** | `self_delete_account.sql` line 25 deletes from `public.broker_access`, a table that **does not exist in any SQL migration** here — self-delete would error on a DB built purely from these files. |
| **Runbook gap** | `spend_credits_for_news_unlock` exists in `news_signals.sql` (not in `FINAL_MIGRATION_ORDER.md`), so the runbook alone is not a complete bootstrap. |

These may already exist in your existing project (from earlier production history). The read-only catalog check below answers that without guessing or writing anything.

Conclusion: **we cannot connect or test "the one you have" until you supply its URL + anon/publishable key, or create a fresh sandbox.** Nothing about your existing project is visible from this machine.

---

## 2. Safety boundary: what is safe vs not safe

**Safe (no approval needed beyond connecting):**
- Giving us `SUPABASE_URL` + `SUPABASE_ANON_KEY` (the anon/publishable key is designed to be public).
- Running `scripts/supabase-probe.js` — read-only HTTP `GET` on `/rest/v1/` and `/auth/v1/settings` only.
- Running `supabase/READONLY_CATALOG_CHECK.sql` in the SQL editor — `SELECT` only, no secrets printed.

**Never paste in chat:** database password, `service_role` key, `money_secret`, `support_secret`, `ADMIN_PIN`, provider API keys. Put those directly in `server/.env` on this machine yourself (or generate them here locally). The server deliberately uses **only the anon key**; DB admin via SQL editor is separate.

**Requires your explicit separate approval:** running any migration on your existing Supabase project (production or otherwise), real payments, paid provider scans, customer messages, deploy.

---

## 3. Two ways forward — pick one

### Path A (recommended): audit "the one you have" first, then use a separate free sandbox
1. You give us the existing project's **Project URL + anon key** (or paste the catalog check result).
2. We run the read-only probe and catalog check to see exactly what is installed there. **No writes.**
3. You create a **new free project** (`vertex-sandbox-2026-12-24`) in Supabase (separate from production):
   - Dashboard → **New project** → name it → choose region → generate a **new** DB password (store it, never reuse production).
   - **Authentication → Providers → Email**: turn off "Confirm email" for fast test users; re-enable later for email tests.
   - **Authentication → URL Configuration**: Site URL = `http://localhost:3000`, Redirect URLs add `http://localhost:3000/**`.
   - **Project Settings → API**: copy **Project URL** and **anon / publishable key** into `Vertex-Reconcile/server/.env`.
4. We apply the SQL (section 4), configure local secrets, start the server, verify `/api/health` → `"accounts": true`, run the 6 transactional SQL tests and the customer/admin matrix.
5. When finished: delete the sandbox project. Production is never touched.

### Path B: use the existing project itself for testing
Only if it is **not a live production database with real customers**, or you explicitly accept the risk. Even then:
1. First run the read-only catalog check (section 5) so we know what is already applied.
2. Take a **verified backup / PITR** in Supabase before any migration.
3. Apply SQL + deploy the matching code in **one window** (`FINAL_MIGRATION_ORDER.md` explicitly warns against a migration-first or code-first gap: F-19 revokes old RPCs that the old code still calls).
4. Create only `example.invalid` test users, never import or read real customer data.
5. Never point the live production project at test payments or test scans.

**My advice:** Path A. "The one I have" stays read-only as a reference; all tests happen in a disposable project.

---

## 4. Exact SQL order (fresh sandbox)

**Group A — security order from `FINAL_MIGRATION_ORDER.md` (19 steps):**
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
19. Staging SQL tests + read-only catalog audit

**Group B — feature migrations the runbook omits (13 files, in this order):**
`user_prefs.sql` → `scan_history.sql` → `scan_history_starred.sql` → `trade_journal.sql` → `referrals.sql` → `social_source_setup.sql` → `news_signals.sql` → `nudge_log.sql` → `weekly_recap.sql` → `self_delete_account.sql` → `credit_order_quick_fix.sql` → `admin_user_enrichment.sql` → optional `manual_sale_setup.sql`, `peach_setup.sql`, `keepalive_cron.sql`.

Do **not** run `PASTE-1-admin-users.sql` or `PASTE-2-billing-hardening.sql` — duplicates of the numbered migrations.

**Six transactional SQL tests (all `begin`/`rollback`, no destructive DDL):**
`f19_security_corrections_test.sql`, `f19_billing_security_test.sql`, `f20_final_security_test.sql`, `f21_admin_read_test.sql`, `f22_scan_idempotency_test.sql`, `f23_whop_removal_test.sql`.

---

## 5. How to inspect "the one you have" right now (2 options)

**Option 1 — automatic probe (needs URL + anon key in `server/.env`):**
Create `C:\Users\respo\Documents\Vertex-Reconcile\server\.env` with:
```
SUPABASE_URL=https://<your-project-ref>.supabase.co
SUPABASE_ANON_KEY=<your anon/publishable key>
```
Then run:
```powershell
node scripts/supabase-probe.js
```
It reports: reachability, auth settings (email confirm, redirect URLs), which required RPCs/tables are visible to `anon`, and which RPCs are missing from our SQL. It refuses dummy values and never prints keys.

**Option 2 — definitive catalog check (no keys in chat, no credentials on disk):**
Open Supabase Dashboard → your project → **SQL Editor** → New query → paste `supabase/READONLY_CATALOG_CHECK.sql` → **Run**. Paste back the 4 result rows (section, required, present, missing, missing_names). It returns only counts and names — no secrets, no user data, no writes.

---

## 6. Once connected, what we test

- `/api/health` → `"accounts": true`
- SQL: 6 transactional tests
- Credits: 2 free scans then 402 `no_credits`; credit deduction; failed scan refund; 20-minute replay idempotency; duplicate order idempotency; double refund blocked
- Auth: signup, confirmation, login, forgot password, expired link
- Admin: `/admin` 404 without entry cookie, PIN rate limit, non-admin 403, order paid/adjust/ban audit rows
- Recovery/concurrency: interrupted scan lease + refund; second simultaneous scan gets 429 `scanner_busy`
- WhatsApp support alert: code path verified locally; live delivery only with Meta Cloud API credentials

Provider keys needed for live scans: `FXSYNAPSE_API_KEY` + one vision key (`GROQ_API_KEY` / `GEMINI_API_KEY` / `ANTHROPIC_API_KEY`). Peach sandbox + `cloudflared` tunnel only if we test card payments.

---

## 7. What I need from you to move next

1. **Which path: A (new sandbox) or B (existing project)?**
2. **For the read-only audit:** either put URL + anon key in `Vertex-Reconcile/server/.env` and say "probe it", or run `READONLY_CATALOG_CHECK.sql` in your project's SQL editor and paste the result here.
3. If Path A: create the new free project, put its URL + anon key in `server/.env`, and tell me to apply Group A + Group B.

Nothing has been pushed or deployed; `origin/main`, the original project and the backup remain untouched.
