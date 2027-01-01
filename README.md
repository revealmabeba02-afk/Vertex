# Vertex — AI Forex Chart Scanner

Customers upload a clean Forex/gold/indices chart screenshot, choose a timeframe,
and receive an AI-generated structure/bias read with entries, stop loss and take
profit. Authentication, credits, scan history, support and admin are backed by
Supabase; the Express server keeps all provider keys server-side.

**Payments are PayPal-only** (`PAYPAL_ONLY = true`): the buyer pays via a PayPal
branded link, clicks "I've paid", and the owner verifies the money in PayPal
before clicking **Mark as paid** in `/admin`. Nothing is credited on a claim
alone. Failed scans are refunded automatically.

## Current state (2027-01-01)

- **Production:** `https://vertex-9s4c.onrender.com` (Render free tier, Node 22,
  root dir `server/`), live commit `0f0f6e5`.
- **Docs of record:** [`docs/RUNBOOK.md`](docs/RUNBOOK.md) (ops + incidents),
  [`docs/LAUNCH_CHECKLIST.md`](docs/LAUNCH_CHECKLIST.md) (owner gates),
  [`supabase/FINAL_MIGRATION_ORDER.md`](supabase/FINAL_MIGRATION_ORDER.md)
  (SQL order and rollback).
- Evidence: `docs/MORNING_REPORT_2027-01-01.md`,
  `docs/PRODUCTION_AUTH_HOTFIX.md`, `docs/STAGING_SCAN_PROOF_2027-01-01.md`.
- Never cross-connect staging (`wdiiuuopujutpexbwvjm`) and production
  (`xeqxxyamqyocjjgbgjaj`). Never commit `.env` or print secret values.

## Layout

```
server/           Express app, vision pipeline, agents, admin/payment/support APIs
pages/            Live customer pages: landing, login, signup, app, support, terms, privacy, status
public/           Shared CSS/JS, PWA manifest, sitemap, icons
customer/         Partial Phase-2 rebuild; only customer/pages/pay.html is routed (/pay)
supabase/         SQL migrations + FINAL_MIGRATION_ORDER.md
scripts/          Offline check suites, auth-gate probe, school sentinel, backup scripts
docs/             Runbook, checklist, incident and proof reports
```

Before editing a customer page, check `server/server.js` for the route that is
actually live: `/`, `/login`, `/signup` and `/app` are served from `pages/`, not
`customer/pages/`.

## Run locally

Requires Node 18+ (production uses Node 22).

```powershell
cd server
npm install
# copy .env.example to .env and fill in Supabase + at least one vision key
npm start
```

Open `http://localhost:3000`. For an isolated staging run with local Ollama and
no card: `scripts/run-staging-local.ps1`.

## Checks (no production side effects)

```powershell
cd C:\Users\respo\Documents\Vertex-Reconcile
# All 32 offline suites; respects exit codes
$failed=@(); $passed=0
Get-ChildItem scripts\*-check.js | Sort-Object Name | ForEach-Object {
  & node $_.FullName *> $null
  if ($LASTEXITCODE -eq 0) { $passed++ } else { $failed += $_.Name }
}
"PASSED $passed/32"; $failed

# Safe production probes (dummy token only, no account or money action)
node scripts/verify-auth-gate.js https://vertex-9s4c.onrender.com
node scripts/school-readiness-check.js
# Read-only internal link/asset crawl (exits 1 on broken routes or blank PayPal links)
node scripts/site-crawl.js https://vertex-9s4c.onrender.com
# All three post-deploy checks in one go
node scripts/verify-deploy.js https://vertex-9s4c.onrender.com
```

Read-only school-hours automation installed on this PC:
- `Vertex-School-Readiness` — 07:15 and 15:30 daily; writes
  `C:\Users\respo\Vertex-Backups\readiness\latest.md`.
- `Vertex-Daily-File-Backup` — 18:30 daily, checksum-verified local file backup
  (`C:\Users\respo\Vertex-Backups`). File backups do **not** back up Supabase.

## Disclaimer

Technical, AI-generated analysis of chart screenshots; not financial advice.
