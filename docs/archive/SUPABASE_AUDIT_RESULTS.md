# Supabase read-only audit — actual results

Date: 2026-12-24
Method: Supabase dashboard SQL Editor, `SELECT` only (`READONLY_CATALOG_CHECK.sql`). **Zero writes.**

## Projects in org `kuxwdmsaiiocphrfksdt`

| Project | Ref | Status | Auth users | Required functions | Required tables |
|---|---|---|---|---|---|
| **Vertex** | `xeqxxyamqyocjjgbgjaj` | Unhealthy, 35.3% success rate (17 req/60m), **No backups**, last migration `self_delete_broker_access` | **12** | **41 / 51** | **24 / 26** |
| **vertex-staging** | `wdiiuuopujutpexbwvjm` | Healthy, 0 requests/24h | **0** | **0 / 51** | none (`agent_config` absent) |
| Shadow FX | — | paused (banner) | not audited | — | — |
| Zeus AL | — | paused (banner) | not audited | — | — |

## Vertex — exact gaps

**Missing 10 functions:**
`admin_send_support_reply`, `create_credit_order_idempotent`, `credit_order_by_email`, `get_scan_state`, `manual_credit_by_email`, `mark_scan_charge_completed`, `peach_credit_by_email`, `recover_orphaned_scan_charges`, `save_scan_result`, `spend_credits_for_news_unlock`

**Missing 2 tables:** `support_config`, `support_security_audit`

**Config:** `agent_config` exists (1 row, `money_secret` ≥24 chars, `admin_email` set); `support_config` missing.

Notably **`has_broker_access` and `public.broker_access` DO exist** in Vertex — so the two "defects" found by static analysis came from earlier production migrations that are not in the current repo. No speculation needed.

The 10 missing functions + 2 missing tables are exactly the F-19/F-20/F-21/F-22 hardened billing/support layer and `news_signals.sql`. That means **the current live server code and the Vertex database are out of sync** — the new server calls hardened RPCs that the DB doesn't have yet. This is the central finding.

## vertex-staging — exact state

Empty database, 0 auth users, no `agent_config`, no public functions. It is a genuine existing staging project ready for a clean bootstrap of Group A + Group B.

## Recommendation

Even though you chose "use existing project", **you already have an existing staging project**: `vertex-staging`. It has zero users and zero data, so:

1. **Bootstrap `vertex-staging`** with Group A + Group B SQL (some 32 files), then run the 6 transactional SQL tests + full customer/admin matrix. No risk to the 12 real users on `Vertex`.
2. Only after those pass, **upgrade `Vertex`** in one reviewed window: verified backup/PITR first, then the missing hardened SQL (F-18 → F-22 + `news_signals.sql` + support tables) and matching code deploy together.

`Vertex` has **no backups** — enabling PITR/backups there is a prerequisite before any migration on it.

## Ready to proceed

Say **"bootstrap staging"** and I will apply the SQL to `vertex-staging` via its SQL Editor, write its URL + anon key into `server/.env` locally (never printed in chat), verify `/api/health`, and run the SQL tests.
